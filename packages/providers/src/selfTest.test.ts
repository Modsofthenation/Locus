import { describe, expect, it } from "vitest";
import type { AiProvider } from "@locus/shared";
import type { CursorCliSpawner } from "./cursorCli.js";
import { selfTestReport } from "@locus/shared";
import { SELF_TEST_TOKEN, selfTestProvider } from "./selfTest.js";

const codex: AiProvider = {
  id: "codex-cli",
  name: "Codex CLI",
  kind: "codex-cli",
  baseUrl: "codex-cli://local",
  apiKey: "sk-secret-value",
  models: ["gpt-6-astra"],
  defaultModel: "gpt-6-astra",
  enabled: true,
  extraHeaders: {},
};

type Exec = { lines?: string[]; code?: number; stderr?: string; hang?: boolean };

/** A fake `codex`: answers the health probes, then plays `exec` as given. */
function fakeCodex(exec: Exec, opts: { loggedIn?: boolean } = {}): CursorCliSpawner {
  return (req) => {
    const args = req.args;
    if (args.includes("--version")) return done(["codex-cli 0.178.0"]);
    if (args.includes("login")) {
      return opts.loggedIn === false
        ? done(["Not logged in"], 1)
        : done(["Logged in using ChatGPT"]);
    }
    if (args.includes("app-server")) return { ...done([]), write: () => undefined };
    let killed = false;
    let wake: (() => void) | undefined;
    return {
      lines: (async function* () {
        for (const line of exec.lines ?? []) yield line;
        if (exec.hang) {
          await new Promise<void>((resolve) => {
            wake = resolve;
            if (killed) resolve();
          });
        }
      })(),
      wait: async () => {
        if (exec.hang) {
          await new Promise<void>((resolve) => {
            const tick = () => (killed ? resolve() : setTimeout(tick, 1));
            tick();
          });
          return { code: 143, stderr: exec.stderr ?? "" };
        }
        return { code: exec.code ?? 0, stderr: exec.stderr ?? "" };
      },
      kill: () => {
        killed = true;
        wake?.();
      },
    };
  };
}

function done(lines: string[], code = 0) {
  return {
    lines: (async function* () {
      for (const line of lines) yield line;
    })(),
    wait: async () => ({ code, stderr: "" }),
    kill: () => undefined,
  };
}

const reply = (text: string) => [
  '{"type":"thread.started","thread_id":"t1"}',
  '{"type":"turn.started"}',
  JSON.stringify({ type: "item.completed", item: { id: "i1", type: "agent_message", text } }),
  '{"type":"turn.completed","usage":{"input_tokens":5,"output_tokens":2}}',
];

describe("provider self-test", () => {
  it("passes a CLI that installs, signs in and answers", async () => {
    const result = await selfTestProvider(codex, {
      spawnFn: fakeCodex({ lines: reply(SELF_TEST_TOKEN) }),
    });
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => [s.id, s.status])).toEqual([
      ["health", "pass"],
      ["turn", "pass"],
    ]);
    expect(result.version).toBe("0.178.0");
    expect(result.findings).toEqual([]);
    expect(result.transcript?.args).toContain("exec");
  });

  it("says to sign in when the CLI is logged out", async () => {
    const result = await selfTestProvider(
      { ...codex, apiKey: "" },
      {
        spawnFn: fakeCodex(
          { code: 1, stderr: "Error: Not logged in. Run `codex login` or set CODEX_API_KEY." },
          { loggedIn: false },
        ),
      },
    );
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toMatchObject({ area: "setup", severity: "error" });
    expect(result.findings[0]?.fix).toContain("codex login");
  });

  it("blames Locus' argv builder when the CLI rejects a flag", async () => {
    const result = await selfTestProvider(codex, {
      spawnFn: fakeCodex({
        code: 2,
        stderr:
          "error: unexpected argument '--skip-git-repo-check' found\n\nUsage: codex exec [OPTIONS]",
      }),
    });
    expect(result.ok).toBe(false);
    const finding = result.findings.find((f) => f.area === "locus");
    expect(finding?.problem).toMatch(/command line/);
    expect(finding?.fix).toContain("--skip-git-repo-check");
  });

  it("reports a CLI that never writes anything", async () => {
    const result = await selfTestProvider(codex, {
      spawnFn: fakeCodex({ hang: true, stderr: "Reading additional input from stdin." }),
      timeoutMs: 50,
    });
    expect(result.ok).toBe(false);
    expect(result.steps[1]).toMatchObject({ id: "turn", status: "fail" });
    expect(result.steps[1]?.detail).toMatch(/wrote nothing/);
    expect(result.findings[0]).toMatchObject({ area: "locus" });
    expect(result.findings[0]?.problem).toMatch(/timed out/);
  });

  it("flags a stream format Locus no longer understands", async () => {
    const result = await selfTestProvider(codex, {
      spawnFn: fakeCodex({
        lines: [
          '{"type":"session.begin","id":"t1"}',
          '{"type":"assistant.say","content":"LOCUS_SELF_TEST_OK"}',
          '{"type":"session.end"}',
        ],
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toMatchObject({ area: "locus" });
    expect(result.findings[0]?.problem).toMatch(/stream format/);
    const report = selfTestReport([result]);
    expect(report).toContain("assistant.say");
    expect(report).toContain("FAILING: Codex CLI");
  });

  it("flags an out-of-date health check when a real turn works", async () => {
    const result = await selfTestProvider(
      { ...codex, apiKey: "" },
      { spawnFn: fakeCodex({ lines: reply(SELF_TEST_TOKEN) }, { loggedIn: false }) },
    );
    expect(result.steps.map((s) => s.status)).toEqual(["fail", "pass"]);
    expect(result.findings).toEqual([
      expect.objectContaining({ severity: "warning", area: "locus" }),
    ]);
  });

  it("never puts the API key in the report", async () => {
    const result = await selfTestProvider(codex, {
      spawnFn: fakeCodex({ code: 1, stderr: "boom" }),
    });
    const report = selfTestReport([result], { app: "1.0.0", platform: "linux" });
    expect(report).not.toContain("sk-secret-value");
    expect(report).toContain("Command:");
    expect(report).toContain("boom");
  });

  it("ignores a CLI's own warnings on a turn that answered", async () => {
    const result = await selfTestProvider(codex, {
      spawnFn: fakeCodex({
        lines: [
          '{"type":"thread.started","thread_id":"t1"}',
          '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Model metadata for `gpt-6-astra` not found. Defaulting to fallback metadata.","severity":"warning"}}',
          ...reply(SELF_TEST_TOKEN).slice(1),
        ],
      }),
    });
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("explains a turn that starts but stalls", async () => {
    const result = await selfTestProvider(codex, {
      spawnFn: fakeCodex({ lines: reply(SELF_TEST_TOKEN).slice(0, 2), hang: true }),
      timeoutMs: 50,
    });
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toMatchObject({ area: "provider" });
    expect(result.findings[0]?.problem).toMatch(/did not finish it in time/);
  });

  it("recognises Codex's missing-key message as a sign-in problem", async () => {
    const result = await selfTestProvider(
      { ...codex, apiKey: "" },
      {
        spawnFn: fakeCodex(
          {
            lines: [
              '{"type":"turn.failed","error":{"message":"Missing environment variable: `CODEX_API_KEY`."}}',
            ],
            code: 1,
          },
          { loggedIn: false },
        ),
      },
    );
    expect(result.findings[0]).toMatchObject({ area: "setup" });
    expect(result.findings[0]?.fix).toContain("codex login");
  });

  it("redacts a key a CLI echoes back", async () => {
    const result = await selfTestProvider(codex, {
      spawnFn: fakeCodex({ code: 1, stderr: "bad key sk-secret-value" }),
    });
    expect(result.transcript?.stderr).toBe("bad key [redacted]");
    expect(JSON.stringify(result)).not.toContain("sk-secret-value");
    expect(selfTestReport([result])).not.toContain("sk-secret-value");
  });

  it("diagnoses an API provider whose key is refused", async () => {
    const api: AiProvider = {
      id: "openai",
      name: "OpenAI",
      kind: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-bad",
      models: ["gpt-x"],
      defaultModel: "gpt-x",
      enabled: true,
      extraHeaders: {},
    };
    const fetchFn = async () =>
      new Response(JSON.stringify({ error: { message: "Incorrect API key provided" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    const result = await selfTestProvider(api, { fetchFn: fetchFn as typeof fetch });
    expect(result.ok).toBe(false);
    expect(result.cli).toBe(false);
    expect(result.transcript).toBeUndefined();
    expect(result.findings[0]).toMatchObject({ area: "setup" });
    expect(result.findings[0]?.fix).toMatch(/API key/);
  });
});
