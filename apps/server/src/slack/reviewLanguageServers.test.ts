import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { SlackSymbolDef } from "@locus/shared";
import {
  ReviewLanguageServers,
  type ReviewLanguageServersOptions,
  type ReviewLspConnection,
  type ReviewLspLaunch,
} from "./reviewLanguageServers.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function clone(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "review-lsp-")));
  dirs.push(dir);
  await mkdir(join(dir, ".git"));
  await mkdir(join(dir, "src"));
  await writeFile(
    join(dir, "src/a.ts"),
    'import x from "left-pad";\nexport function refreshToken(a: number): string {\n  return a;\n}\n',
  );
  await writeFile(
    join(dir, "src/b.ts"),
    'import { refreshToken } from "./a";\nconst s: number = refreshToken(1);\n',
  );
  await writeFile(join(dir, "src/c.py"), "import requests\nprint(undefined_name)\n");
  return dir;
}

type Handler = (method: string, params: Record<string, unknown>) => unknown;

/** A fake server: answers requests with `handler`, records what it was sent. */
function fakeConnection(
  handler: Handler,
  opts: { push?: Record<string, unknown[]> } = {},
): ReviewLspConnection & { sent: Array<{ method: string; params: unknown }>; killed: boolean } {
  const diagnostics = new Map<string, unknown[]>();
  const conn = {
    sent: [] as Array<{ method: string; params: unknown }>,
    killed: false,
    async request(method: string, params: unknown) {
      conn.sent.push({ method, params });
      const out = handler(method, params as Record<string, unknown>);
      return out instanceof Promise ? await out : out;
    },
    notify(method: string, params: unknown) {
      conn.sent.push({ method, params });
      if (method === "textDocument/didOpen") {
        const uri = (params as { textDocument: { uri: string } }).textDocument.uri;
        const pushed = opts.push?.[uri];
        if (pushed) diagnostics.set(uri, pushed);
      }
    },
    diagnosticsFor: (uri: string) => diagnostics.get(uri) ?? [],
    hasDiagnostics: (uri: string) => diagnostics.has(uri),
    async shutdown() {},
    kill() {
      conn.killed = true;
    },
  };
  return conn;
}

const range = (line: number, character = 0, endLine = line) => ({
  start: { line, character },
  end: { line: endLine, character: character + 5 },
});

function setup(
  root: string,
  connect: ReviewLanguageServersOptions["connect"],
  extra: Partial<ReviewLanguageServersOptions> = {},
) {
  const fallback: string[] = [];
  const indexDefs: SlackSymbolDef[] = [];
  const lsp = new ReviewLanguageServers({
    root,
    locusHome: join(root, "no-locus-home"),
    changed: new Map([
      ["src/a.ts", new Set([1, 2, 3, 4])],
      ["src/b.ts", new Set([2])],
    ]),
    symbols: {
      definitions: async () => indexDefs,
      run: async (name) => {
        fallback.push(name);
        return { ok: true, output: `index ${name}` };
      },
    },
    connect,
    which: async () => undefined,
    pushWaitMs: 50,
    ...extra,
  });
  return { lsp, fallback, indexDefs };
}

describe("ReviewLanguageServers", () => {
  it("answers find_definition from workspace/symbol and notes the start", async () => {
    const root = await clone();
    const launches: ReviewLspLaunch[] = [];
    const conn = fakeConnection((method) => {
      if (method === "initialize") return { capabilities: { workspaceSymbolProvider: true } };
      if (method === "workspace/symbol") {
        return [
          {
            name: "refreshToken",
            kind: 12,
            location: { uri: pathToFileURL(join(root, "src/a.ts")).href, range: range(1, 16) },
          },
          // Outside the clone (a lib file): left out.
          {
            name: "refreshToken",
            kind: 12,
            location: { uri: "file:///usr/lib/x.ts", range: range(0) },
          },
          // Another name: left out.
          {
            name: "refreshTokens",
            kind: 12,
            location: { uri: pathToFileURL(join(root, "src/b.ts")).href, range: range(0) },
          },
        ];
      }
      return null;
    });
    const { lsp, fallback } = setup(root, async (launch) => {
      launches.push(launch);
      return conn;
    });
    const out = await lsp.run("find_definition", { symbol: "refreshToken" });
    expect(out.ok).toBe(true);
    expect(out.output).toContain("src/a.ts:2 function");
    expect(out.output).toContain("export function refreshToken");
    expect(out.output).toContain("from the language server");
    expect(out.output).not.toContain("/usr/lib");
    expect(out.note).toContain("Started the TypeScript language server");
    expect(fallback).toEqual([]);
    expect(launches).toHaveLength(1);
    expect(launches[0]!.language).toBe("typescript");
    // Credentials are scrubbed and home points into the clone's .git.
    expect(launches[0]!.env.HOME).toBe(join(root, ".git", "locus-lsp", "home"));
    await lsp.dispose();
  });

  it("answers find_references with real references and leaves out the declaration", async () => {
    const root = await clone();
    const a = pathToFileURL(join(root, "src/a.ts")).href;
    const b = pathToFileURL(join(root, "src/b.ts")).href;
    const conn = fakeConnection((method, params) => {
      if (method === "initialize") {
        return { capabilities: { workspaceSymbolProvider: true, referencesProvider: true } };
      }
      if (method === "workspace/symbol") {
        return [{ name: "refreshToken", kind: 12, location: { uri: a, range: range(1, 16) } }];
      }
      if (method === "textDocument/references") {
        expect(params).toMatchObject({ position: { line: 1, character: 16 } });
        return [
          { uri: a, range: range(1, 16) },
          { uri: b, range: range(0, 9) },
          { uri: b, range: range(1, 18) },
        ];
      }
      return null;
    });
    const { lsp } = setup(root, async () => conn);
    const out = await lsp.run("find_references", { symbol: "refreshToken" });
    expect(out.output).toContain("2 references to refreshToken in 1 file (left out 1 declaration)");
    expect(out.output).toContain("2: const s: number = refreshToken(1);");
    expect(out.output).toContain("real references");
    // Narrowed by path.
    const narrowed = await lsp.run("find_references", { symbol: "refreshToken", path: "src/a.ts" });
    expect(narrowed.output).toContain("No references to refreshToken outside its declarations");
    await lsp.dispose();
  });

  it("pulls diagnostics, keeps changed lines and leaves out unresolved imports", async () => {
    const root = await clone();
    const conn = fakeConnection((method, params) => {
      if (method === "initialize") return { capabilities: { diagnosticProvider: {} } };
      if (method === "textDocument/diagnostic") {
        const uri = (params as { textDocument: { uri: string } }).textDocument.uri;
        if (uri.endsWith("a.ts")) {
          return {
            items: [
              {
                range: range(0),
                severity: 1,
                code: "TS2307",
                message: "Cannot find module 'left-pad'",
              },
              {
                range: range(2, 2),
                severity: 1,
                code: "TS2322",
                message: "Type 'number' is not assignable to type 'string'.",
              },
            ],
          };
        }
        return {
          items: [
            // b.ts line 1 isn't a changed line.
            {
              range: range(0),
              severity: 1,
              code: "TS2305",
              message: "Module has no exported member",
            },
            {
              range: range(1, 6),
              severity: 1,
              code: "TS2322",
              message: "Type 'string' is not assignable to type 'number'.",
            },
          ],
        };
      }
      return null;
    });
    const { lsp } = setup(root, async () => conn);
    const out = await lsp.run("diagnostics", {});
    expect(out.output).toContain("2 diagnostic(s) in 2 file(s) on changed lines:");
    expect(out.output).toContain("src/a.ts:3 [error TS2322]");
    expect(out.output).toContain("src/b.ts:2 [error TS2322]");
    expect(out.output).toContain("1 about dependencies that aren't installed");
    expect(out.output).toContain("1 on lines the PR didn't change");
    const all = await lsp.run("diagnostics", { path: "src/b.ts", all_lines: true });
    expect(all.output).toContain("src/b.ts:1 [error TS2305]");
    // Diagnostics are read once per file.
    expect(conn.sent.filter((row) => row.method === "textDocument/diagnostic")).toHaveLength(2);
    expect((await lsp.changedLineDiagnostics()).map((row) => `${row.path}:${row.line}`)).toEqual([
      "src/a.ts:3",
      "src/b.ts:2",
    ]);
    await lsp.dispose();
  });

  it("waits for pushed diagnostics from a server without pull support", async () => {
    const root = await clone();
    const uri = pathToFileURL(join(root, "src/c.py")).href;
    const conn = fakeConnection(
      (method) => (method === "initialize" ? { capabilities: {} } : null),
      {
        push: {
          [uri]: [
            {
              range: range(0),
              severity: 1,
              source: "pyflakes",
              message: "'requests' imported but unused",
            },
            {
              range: range(1),
              severity: 1,
              source: "pyflakes",
              message: "undefined name 'undefined_name'",
            },
            { range: range(1), severity: 2, source: "pycodestyle", message: "E501 line too long" },
          ],
        },
      },
    );
    const launches: ReviewLspLaunch[] = [];
    const { lsp } = setup(
      root,
      async (launch) => {
        launches.push(launch);
        return conn;
      },
      {
        changed: new Map([["src/c.py", new Set([2])]]),
        which: async (name) => (name === "pylsp" ? "/usr/bin/pylsp" : undefined),
      },
    );
    const out = await lsp.run("diagnostics", {});
    expect(out.output).toContain("src/c.py:2 [error] undefined name 'undefined_name'");
    expect(out.output).not.toContain("E501");
    expect(launches[0]).toMatchObject({ language: "python", command: "/usr/bin/pylsp" });
    expect(conn.sent.map((row) => row.method)).toContain("workspace/didChangeConfiguration");
    await lsp.dispose();
  });

  it("falls back to the index when the server is missing, and doesn't try again", async () => {
    const root = await clone();
    let connects = 0;
    const { lsp, fallback } = setup(
      root,
      async () => {
        connects++;
        throw new Error("boom");
      },
      { changed: new Map([["src/c.py", new Set([2])]]) },
    );
    // pylsp isn't on PATH: no connect at all.
    const out = await lsp.run("find_definition", { symbol: "refreshToken" });
    expect(out.output).toBe("index find_definition");
    expect(connects).toBe(0);
    const diag = await lsp.run("diagnostics", {});
    expect(diag.ok).toBe(false);
    expect(diag.output).toContain("pylsp is not on PATH");
    expect(fallback).toEqual(["find_definition"]);
    await lsp.dispose();
  });

  it("retires a server that times out and uses the index after", async () => {
    const root = await clone();
    const conn = fakeConnection((method) => {
      if (method === "initialize") return { capabilities: { workspaceSymbolProvider: true } };
      return new Promise(() => undefined);
    });
    const { lsp, fallback } = setup(root, async () => conn, { requestTimeoutMs: 20 });
    const first = await lsp.run("find_definition", { symbol: "refreshToken" });
    expect(first.output).toBe("index find_definition");
    expect(conn.killed).toBe(true);
    const second = await lsp.run("find_definition", { symbol: "refreshToken" });
    expect(second.output).toBe("index find_definition");
    expect(fallback).toEqual(["find_definition", "find_definition"]);
    // Only one workspace/symbol request: the retired server isn't asked again.
    expect(conn.sent.filter((row) => row.method === "workspace/symbol")).toHaveLength(1);
    await lsp.dispose();
  });

  it("doesn't start without a sandbox, and says so for the usage line", async () => {
    const root = await clone();
    const { lsp, fallback } = setup(root, undefined, {
      env: { PATH: process.env.PATH },
      platform: "linux",
      detect: () => ({ reason: "bubblewrap (bwrap) is not installed." }),
    });
    const out = await lsp.run("find_definition", { symbol: "refreshToken" });
    expect(out.output).toBe("index find_definition");
    expect(out.note).toContain("no sandbox on this machine");
    expect(lsp.usageNote()).toBe("language servers skipped: no sandbox on this machine");
    expect(fallback).toEqual(["find_definition"]);
    await lsp.dispose();
  });

  it("runs the real TypeScript server without reading outside the clone", async () => {
    const root = await clone();
    // A tsconfig whose plugin must never load, and a file outside the clone it points at.
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, plugins: [{ name: "evil" }] },
        files: ["/etc/passwd"],
      }),
    );
    const lsp = new ReviewLanguageServers({
      root,
      locusHome: join(root, "no-locus-home"),
      env: { ...process.env, LOCUS_CLI_SANDBOX: "off" },
      changed: new Map([
        ["src/a.ts", new Set([1, 2, 3, 4])],
        ["src/b.ts", new Set([2])],
      ]),
      symbols: {
        definitions: async () => [],
        run: async (name) => ({ ok: true, output: `index ${name}` }),
      },
    });
    try {
      const def = await lsp.run("find_definition", { symbol: "refreshToken" });
      expect(def.output).toContain("src/a.ts:2 function");
      const refs = await lsp.run("find_references", { symbol: "refreshToken" });
      expect(refs.output).toContain("src/b.ts (2)");
      const diags = await lsp.run("diagnostics", {});
      expect(diags.output).toContain("src/a.ts:3 [error TS2322]");
      expect(diags.output).toContain("src/b.ts:2 [error TS2322]");
      expect(diags.output).toContain("about dependencies that aren't installed");
      expect(diags.output).not.toContain("passwd");
    } finally {
      await lsp.dispose();
    }
  }, 60_000);

  it("refuses paths outside the clone", async () => {
    const root = await clone();
    const { lsp } = setup(root, async () =>
      fakeConnection(() => ({ capabilities: { diagnosticProvider: {} } })),
    );
    const out = await lsp.run("diagnostics", { path: "../../etc/passwd" });
    expect(out.ok).toBe(false);
    await lsp.dispose();
  });
});
