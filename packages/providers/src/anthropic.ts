import {
  anthropicToolDefs,
  appendVolatileConversationTail,
  cachedPromptBlocks,
  markLastPromptCacheBreakpoint,
  PROMPT_CACHE_CONTROL,
  chatMessageImages,
  type ChatMessage,
  type ExtraToolDef,
} from "@locus/shared";
import { DEFAULT_ANTHROPIC_MAX_TOKENS, readSseFrames, screenshotMediaType } from "./openai.js";
import {
  finalToolArguments,
  mergeTokenUsage,
  ProviderError,
  readTokenUsage,
  shouldEmitFileWriteDelta,
  type ChatEvent,
  type CompleteRequest,
  type FetchFn,
} from "./types.js";
import { fetchProvider } from "./retry.js";
import { closeUnansweredToolCalls } from "./toolMessages.js";

const CACHE_CONTROL = PROMPT_CACHE_CONTROL;

export async function* streamAnthropic(
  req: CompleteRequest,
  fetchFn: FetchFn = fetch,
): AsyncGenerator<ChatEvent> {
  const url = `${req.provider.baseUrl.replace(/\/+$/, "")}/v1/messages`;
  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS,
    stream: true,
    system: toAnthropicSystem(req),
    messages: toAnthropic(req.messages, req.volatilePrefix),
  };
  const tools = [
    ...(req.guestOs ? anthropicToolDefs(req.guestOs, req.allowedTools, req.runtime) : []),
    ...(req.extraTools ?? []).map(extraAnthropicTool),
  ];
  if (tools.length) {
    const last = tools[tools.length - 1]!;
    body.tools = [...tools.slice(0, -1), { ...last, cache_control: CACHE_CONTROL }];
  }

  const send = (maxTokens: unknown) =>
    fetchProvider(
      fetchFn,
      url,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": req.provider.apiKey ?? "",
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "prompt-caching-2024-07-31",
          ...req.provider.extraHeaders,
        },
        body: JSON.stringify({ ...body, max_tokens: maxTokens }),
        signal: req.signal,
      },
      undefined,
      { onRetry: req.onFetchRetry },
    );
  let res: Response;
  try {
    res = await send(body.max_tokens);
  } catch (err) {
    // Older models (Claude 3 Haiku) cap output at 4096; fall back once instead of failing the turn.
    if (!isOutputCapRejection(err, body.max_tokens)) throw err;
    body.max_tokens = ANTHROPIC_FALLBACK_MAX_TOKENS;
    res = await send(body.max_tokens);
  }

  const pending = new Map<number, { id: string; name: string; args: string }>();
  const deltaAt = new Map<number, number>();
  const deltaLen = new Map<number, number>();
  let usage: { inputTokens: number; outputTokens: number } | undefined;
  let stopReason: string | undefined;
  let stopped = false;
  let sawOutput = false;
  for await (const data of readSseFrames(res)) {
    yield { type: "activity" };
    const json = JSON.parse(data) as {
      type?: string;
      index?: number;
      content_block?: { type?: string; id?: string; name?: string };
      delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
      usage?: unknown;
      message?: { usage?: unknown };
      error?: { type?: string; message?: string };
    };
    if (json.type === "error") throw anthropicStreamError(json.error);
    usage = mergeTokenUsage(usage, readTokenUsage(json.usage));
    usage = mergeTokenUsage(usage, readTokenUsage(json.message?.usage));
    if (json.type === "message_delta" && json.delta?.stop_reason) {
      stopReason = json.delta.stop_reason;
    }
    if (json.type === "message_stop") stopped = true;
    if (json.type === "content_block_delta" && json.delta?.text) {
      sawOutput = true;
      yield { type: "text", text: json.delta.text };
    }
    if (json.type === "content_block_start" && json.content_block?.type === "tool_use") {
      sawOutput = true;
      pending.set(json.index ?? pending.size, {
        id: json.content_block.id ?? "",
        name: json.content_block.name ?? "",
        args: "",
      });
    }
    if (json.type === "content_block_delta" && json.delta?.partial_json != null) {
      const index = json.index ?? 0;
      const acc = pending.get(index);
      if (acc) {
        acc.args += json.delta.partial_json;
        if (
          shouldEmitFileWriteDelta(
            deltaLen.get(index) ?? 0,
            deltaAt.get(index) ?? 0,
            acc.name,
            acc.args,
          )
        ) {
          deltaAt.set(index, Date.now());
          deltaLen.set(index, acc.args.length);
          yield {
            type: "tool_call_delta",
            id: acc.id || acc.name,
            name: acc.name,
            argumentsRaw: acc.args,
          };
        }
      }
    }
  }
  // A stream that closes without message_stop was cut off (proxy reset, overload). With nothing
  // streamed yet runChatTurn retries it; a cut-off tool call must not run on partial arguments.
  if (!stopped && !sawOutput) {
    throw new ProviderError(
      "The model's stream ended before it replied. Retrying.",
      undefined,
      true,
    );
  }
  const hitOutputLimit = stopReason === "max_tokens" || (!stopped && pending.size > 0);
  for (const acc of pending.values()) {
    if (!acc.name) continue;
    yield {
      type: "tool_call",
      id: acc.id || acc.name,
      name: acc.name,
      arguments: finalToolArguments(
        acc.name,
        acc.args,
        hitOutputLimit,
        typeof body.max_tokens === "number" ? body.max_tokens : undefined,
      ),
    };
  }
  if (usage) yield { type: "usage", ...usage };
}

const ANTHROPIC_FALLBACK_MAX_TOKENS = 4096;

function isOutputCapRejection(err: unknown, maxTokens: unknown): boolean {
  return (
    err instanceof ProviderError &&
    err.status === 400 &&
    typeof maxTokens === "number" &&
    maxTokens > ANTHROPIC_FALLBACK_MAX_TOKENS &&
    /max_tokens/i.test(err.message)
  );
}

/** Anthropic sends overloads and rate limits mid-stream as an `error` event, not an HTTP status. */
export function anthropicStreamError(error?: { type?: string; message?: string }): ProviderError {
  const type = error?.type ?? "api_error";
  const message = error?.message || `Anthropic stream error (${type})`;
  if (type === "overloaded_error") return new ProviderError(message, 529, true);
  if (type === "rate_limit_error") return new ProviderError(message, 429, true);
  if (type === "api_error" || type === "timeout_error") {
    return new ProviderError(message, 500, true);
  }
  return new ProviderError(message);
}

export function toAnthropic(
  messages: ChatMessage[],
  volatilePrefix?: string,
): Array<Record<string, unknown>> {
  const closed = closeUnansweredToolCalls(messages);
  const out: Array<Record<string, unknown>> = [];
  let i = 0;
  while (i < closed.length) {
    const m = closed[i]!;
    if (m.role === "user") {
      const images = chatMessageImages(m).filter((img) => img.base64);
      if (images.length) {
        out.push({
          role: "user",
          content: [
            { type: "text", text: m.content || " " },
            ...images.map((img) => ({
              type: "image",
              source: {
                type: "base64",
                media_type: screenshotMediaType({ screenshotMime: img.mime }),
                data: img.base64,
              },
            })),
          ],
        });
      } else {
        out.push({ role: "user", content: m.content || " " });
      }
      i += 1;
      continue;
    }
    if (m.role === "assistant") {
      if (!m.content.trim() && !m.toolCalls?.length) {
        i += 1;
        continue;
      }
      const blocks: Array<Record<string, unknown>> = [];
      if (m.content.trim()) blocks.push({ type: "text", text: m.content });
      for (const t of m.toolCalls ?? []) {
        blocks.push({ type: "tool_use", id: t.id, name: t.name, input: t.arguments ?? {} });
      }
      out.push({
        role: "assistant",
        content: blocks.length ? blocks : [{ type: "text", text: " " }],
      });
      i += 1;
      continue;
    }
    if (m.role === "tool") {
      const results: Array<Record<string, unknown>> = [];
      while (i < closed.length && closed[i]?.role === "tool") {
        const tool = closed[i]!;
        results.push({
          type: "tool_result",
          tool_use_id: tool.toolCallId ?? tool.id,
          content: tool.screenshotBase64
            ? [
                { type: "text", text: tool.content || "ok" },
                {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: screenshotMediaType(tool),
                    data: tool.screenshotBase64,
                  },
                },
              ]
            : tool.content || "",
        });
        i += 1;
      }
      out.push({ role: "user", content: results });
      continue;
    }
    i += 1;
  }
  const merged = mergeAdjacentUsers(out);
  if (merged[0]?.role === "assistant") merged.unshift({ role: "user", content: "(start)" });
  return appendVolatileConversationTail(markLastPromptCacheBreakpoint(merged), volatilePrefix);
}

/** Anthropic alternates roles. A tool_result user followed by the next prompt must be one user turn. */
function mergeAdjacentUsers(
  messages: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const merged: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    const prev = merged[merged.length - 1];
    if (message.role === "user" && prev?.role === "user") {
      prev.content = [...anthropicBlocks(prev.content), ...anthropicBlocks(message.content)];
      continue;
    }
    merged.push({ ...message });
  }
  return merged;
}

function anthropicBlocks(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (Array.isArray(content)) return content as Array<Record<string, unknown>>;
  return [{ type: "text", text: " " }];
}

export function toAnthropicSystem(
  req: Pick<CompleteRequest, "system" | "cacheBlocks" | "volatilePrefix">,
): unknown {
  const blocks = cachedPromptBlocks({
    system: req.system,
    cacheBlocks: req.cacheBlocks ?? [],
  }).map((block) => ({
    type: "text" as const,
    text: block.text,
    cache_control: CACHE_CONTROL,
  }));
  if (blocks.length <= 1 && !req.cacheBlocks?.length) return req.system;
  return blocks;
}

function extraAnthropicTool(tool: ExtraToolDef) {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  };
}
