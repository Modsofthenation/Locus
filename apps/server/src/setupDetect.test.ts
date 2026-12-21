import { describe, expect, it } from "vitest";
import type { AiProvider } from "@locus/shared";
import { detectSetupProviders } from "./setupDetect.js";

function provider(row: Partial<AiProvider> & Pick<AiProvider, "id" | "name" | "kind">): AiProvider {
  return {
    baseUrl: "",
    models: [],
    defaultModel: "",
    enabled: false,
    extraHeaders: {},
    ...row,
  } as AiProvider;
}

const ollama = provider({
  id: "ollama",
  name: "Ollama",
  kind: "openai-compatible",
  baseUrl: "http://127.0.0.1:11434/v1",
});
const lmStudio = provider({
  id: "lmstudio",
  name: "LM Studio",
  kind: "openai-compatible",
  baseUrl: "http://localhost:1234/v1/",
});
const groq = provider({
  id: "groq",
  name: "Groq",
  kind: "openai-compatible",
  baseUrl: "https://api.groq.com/openai/v1",
});
const claude = provider({ id: "claude-code", name: "Claude Code", kind: "claude-code" });
const codex = provider({ id: "codex-cli", name: "Codex CLI", kind: "codex-cli" });

const noFiles = () => false;

describe("detectSetupProviders", () => {
  it("finds a local model server that answers /models and never probes remote hosts", async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      if (url === "http://127.0.0.1:11434/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "phi4" }, { id: "qwen3" }] }));
      }
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const found = await detectSetupProviders([groq, ollama, lmStudio], {
      fetch: fetchFn,
      exists: noFiles,
    });
    expect(found).toEqual([
      { id: "ollama", name: "Ollama", source: "local-server", models: ["phi4", "qwen3"] },
    ]);
    expect(urls.sort()).toEqual([
      "http://127.0.0.1:11434/v1/models",
      "http://localhost:1234/v1/models",
    ]);
  });

  it("puts a server with models ahead of one that has none", async () => {
    const fetchFn = (async (url: string) =>
      new Response(
        JSON.stringify({ data: url.includes("1234") ? [{ id: "gemma" }] : [] }),
      )) as unknown as typeof fetch;
    const found = await detectSetupProviders([ollama, lmStudio], {
      fetch: fetchFn,
      exists: noFiles,
    });
    expect(found.map((row) => row.id)).toEqual(["lmstudio", "ollama"]);
  });

  it("gives up on a server that does not answer within the timeout", async () => {
    const fetchFn = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const started = Date.now();
    const found = await detectSetupProviders([ollama], {
      fetch: fetchFn,
      timeoutMs: 30,
      exists: noFiles,
    });
    expect(found).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("lists agent CLIs that are on PATH and signed in, after local servers", async () => {
    const files = new Set(["/bin/claude", "/home/me/.claude/.credentials.json", "/bin/codex"]);
    const fetchFn = (async () =>
      new Response(JSON.stringify({ data: [{ id: "phi4" }] }))) as unknown as typeof fetch;
    const found = await detectSetupProviders([claude, codex, ollama], {
      fetch: fetchFn,
      env: { PATH: "/bin" },
      home: "/home/me",
      platform: "linux",
      exists: (path) => files.has(path),
    });
    // Codex is installed but has no auth.json, so it is not offered as ready.
    expect(found.map((row) => [row.id, row.source])).toEqual([
      ["ollama", "local-server"],
      ["claude-code", "cli"],
    ]);
  });
});
