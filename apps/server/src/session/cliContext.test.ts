import { describe, expect, it } from "vitest";
import type { AgentSession, AiProvider } from "@locus/shared";
import { applyCursorCliUsage, recordCursorCliContext } from "./cursorTurns.js";
import { contextBudgetFor, recordPromptContext } from "./turnUsage.js";
import { reportedWindows } from "./reportedWindows.js";
import type { SessionInternals } from "./sessionInternals.js";

function fakeSvc(session: AgentSession, providers: AiProvider[]) {
  const promptStats = new Map();
  const svc = {
    promptStats,
    hub: { broadcast: () => undefined },
    recordSpend: () => undefined,
    require: async () => session,
    get: async () => session,
    store: {
      loadConfig: async () => ({ providers, advanced: {} }),
      mutateSession: async (_id: string, fn: (s: AgentSession) => void) => {
        fn(session);
        return session;
      },
    },
  } as unknown as SessionInternals;
  Object.assign(svc, {
    contextBudgetFor: (s: AgentSession, p: AiProvider, o?: { compactAt?: string }) =>
      contextBudgetFor(svc, s, p, o),
    recordPromptContext: (id: string, a: never, o: never) => recordPromptContext(svc, id, a, o),
  });
  return svc;
}

function cliProvider(id: string, kind: AiProvider["kind"]): AiProvider {
  return {
    id,
    name: id,
    kind,
    baseUrl: `${kind}://local`,
    models: [],
    defaultModel: "",
    enabled: true,
    extraHeaders: {},
  };
}

function session(providerId: string, model: string): AgentSession {
  return {
    id: `s-${providerId}`,
    providerId,
    model,
    messages: [
      { id: "u1", role: "user", content: "x".repeat(8_000), createdAt: "" },
      { id: "a1", role: "assistant", content: "", createdAt: "" },
    ],
  } as unknown as AgentSession;
}

describe("CLI turn context", () => {
  it("sizes a Claude Code turn for Claude Code, and shows its own prompt as CLI overhead", async () => {
    const s = session("claude", "opus");
    const svc = fakeSvc(s, [cliProvider("claude", "claude-code")]);
    await recordCursorCliContext(svc, s.id, "next prompt");
    expect(s.context).toMatchObject({
      window: 200_000,
      windowSource: "table",
      providerKind: "claude-code",
      cli: true,
      measured: false,
    });
    await applyCursorCliUsage(svc, s.id, "a1", {
      inputTokens: 90_000,
      outputTokens: 500,
      cachedInputTokens: 20_000,
      contextTokens: 30_000,
      window: 1_000_000,
    });
    expect(s.context?.window).toBe(1_000_000);
    expect(s.context?.windowSource).toBe("reported");
    expect(s.context?.used).toBe(30_000);
    expect(s.context?.measured).toBe(true);
    const overhead = s.context?.parts.find((part) => part.id === "overhead");
    const conversation = s.context?.parts.find((part) => part.id === "conversation");
    // Our estimate of the conversation stays small; the rest is the CLI's own prompt and tools.
    expect(conversation!.tokens).toBeLessThan(5_000);
    expect(overhead!.tokens + conversation!.tokens).toBe(30_000);
    // The reported window sticks for the next turn's estimate.
    expect(reportedWindows.get("claude", "opus")).toBe(1_000_000);
    await recordCursorCliContext(svc, s.id, "again");
    expect(s.context).toMatchObject({ window: 1_000_000, windowSource: "reported" });
  });

  it("does not take a Codex run total as context occupancy", async () => {
    const s = session("codex", "gpt-5.2-codex");
    const svc = fakeSvc(s, [cliProvider("codex", "codex-cli")]);
    await recordCursorCliContext(svc, s.id, "next prompt");
    expect(s.context).toMatchObject({ window: 400_000, providerKind: "codex-cli", cli: true });
    await applyCursorCliUsage(svc, s.id, "a1", {
      inputTokens: 900_000,
      outputTokens: 4_000,
      promptIsTotal: true,
    });
    // Still the estimate: no 100%-full meter from a summed total.
    expect(s.context?.measured).toBe(false);
    expect(s.context?.used).toBeLessThan(10_000);
    // Spend still counts the whole run.
    expect(s.usage?.inputTokens).toBe(900_000);
  });

  it("applies Settings overrides and compact-at to the fold budget", () => {
    const s = session("anthropic", "claude-sonnet-5-5");
    const provider = {
      ...cliProvider("anthropic", "anthropic"),
      contextWindows: { "claude-sonnet-5-5": 1_000_000 },
    };
    const svc = fakeSvc(s, [provider]);
    const plain = contextBudgetFor(svc, s, provider);
    expect(plain).toMatchObject({ window: 1_000_000, windowSource: "override" });
    expect(contextBudgetFor(svc, s, provider, { compactAt: "25%" }).budget).toBe(250_000);
    expect(contextBudgetFor(svc, s, provider, { compactAt: "nonsense" }).budget).toBe(plain.budget);
  });
});

describe("reported window cache", () => {
  it("asks a local server once per TTL, even when it has no answer", async () => {
    const { ReportedWindows } = await import("./reportedWindows.js");
    const cache = new ReportedWindows();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ models: [] }), { status: 200 });
    }) as typeof fetch;
    const ollama = {
      id: "ollama",
      kind: "openai-compatible" as const,
      name: "Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      extraHeaders: {},
    };
    await cache.refresh(ollama, "llama3.2", fetchFn, true);
    const first = calls;
    await cache.refresh(ollama, "llama3.2", fetchFn, true);
    expect(calls).toBe(first);
    expect(cache.get("ollama", "llama3.2")).toBeUndefined();
    cache.set("ollama", "llama3.2", 32_768);
    expect(cache.get("ollama", "llama3.2")).toBe(32_768);
  });
});
