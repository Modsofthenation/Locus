import { describe, expect, it } from "vitest";
import { fetchReportedContextWindow } from "./reportedWindow.js";

function fakeFetch(routes: Record<string, unknown>, seen: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push(`${init?.method ?? "GET"} ${url}`);
    const body = routes[url];
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
}

const ollama = {
  kind: "openai-compatible" as const,
  name: "Ollama",
  baseUrl: "http://127.0.0.1:11434/v1",
  extraHeaders: {},
};

describe("provider-reported context windows", () => {
  it("prefers the context a loaded Ollama model runs with", async () => {
    const fetchFn = fakeFetch({
      "http://127.0.0.1:11434/api/ps": {
        models: [
          { name: "qwen3-coder:latest", model: "qwen3-coder:latest", context_length: 32_768 },
        ],
      },
    });
    expect(await fetchReportedContextWindow(ollama, "qwen3-coder", fetchFn)).toBe(32_768);
  });

  it("falls back to num_ctx in the Modelfile, never the model's maximum", async () => {
    const seen: string[] = [];
    const fetchFn = fakeFetch(
      {
        "http://127.0.0.1:11434/api/ps": { models: [] },
        "http://127.0.0.1:11434/api/show": {
          parameters: 'stop "<|im_end|>"\nnum_ctx                        16384',
          model_info: { "qwen3.context_length": 262_144 },
        },
      },
      seen,
    );
    expect(await fetchReportedContextWindow(ollama, "qwen3-coder", fetchFn)).toBe(16_384);
    expect(seen).toContain("POST http://127.0.0.1:11434/api/show");
    const noParam = fakeFetch({
      "http://127.0.0.1:11434/api/ps": { models: [] },
      "http://127.0.0.1:11434/api/show": { model_info: { "qwen3.context_length": 262_144 } },
    });
    expect(await fetchReportedContextWindow(ollama, "qwen3-coder", noParam)).toBeUndefined();
  });

  it("reads OpenRouter's catalog and LM Studio's loaded context", async () => {
    const openrouter = {
      kind: "openrouter" as const,
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      extraHeaders: {},
    };
    const fetchFn = fakeFetch({
      "https://openrouter.ai/api/v1/models": {
        data: [
          { id: "moonshotai/kimi-k2", context_length: 131_072 },
          {
            id: "openai/gpt-5",
            context_length: 400_000,
            top_provider: { context_length: 272_000 },
          },
        ],
      },
      "http://localhost:1234/api/v0/models/local-llama": {
        max_context_length: 131_072,
        loaded_context_length: 8_192,
      },
    });
    expect(await fetchReportedContextWindow(openrouter, "openai/gpt-5", fetchFn)).toBe(272_000);
    expect(await fetchReportedContextWindow(openrouter, "moonshotai/kimi-k2", fetchFn)).toBe(
      131_072,
    );
    expect(
      await fetchReportedContextWindow(
        {
          kind: "openai-compatible",
          name: "LM Studio",
          baseUrl: "http://localhost:1234/v1",
          extraHeaders: {},
        },
        "local-llama",
        fetchFn,
      ),
    ).toBe(8_192);
  });

  it("answers undefined for hosted providers and unreachable servers", async () => {
    const boom = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    expect(await fetchReportedContextWindow(ollama, "llama3.2", boom)).toBeUndefined();
    expect(
      await fetchReportedContextWindow(
        {
          kind: "anthropic",
          name: "Anthropic",
          baseUrl: "https://api.anthropic.com",
          extraHeaders: {},
        },
        "claude-sonnet-5-5",
        boom,
      ),
    ).toBeUndefined();
  });
});
