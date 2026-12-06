import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  runReviewAnalyzers,
  type AnalyzerCommand,
  type ReviewAnalyzerInput,
} from "./reviewAnalyzers.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A clone with two changed files, a repo-owned Semgrep config, and operator rules elsewhere. */
async function setup() {
  const clone = await temp("review-analyze-clone-");
  execFileSync("git", ["init", "-q"], { cwd: clone });
  await mkdir(join(clone, "src"));
  await writeFile(join(clone, "src/a.ts"), "eval(input);\n");
  await writeFile(join(clone, "src/b.ts"), "console.log(1);\n");
  await writeFile(join(clone, ".semgrep.yml"), "rules: [] # the PR's own config, never used\n");
  const operator = await temp("review-analyze-rules-");
  await writeFile(join(operator, "semgrep.yml"), "rules: []\n");
  await mkdir(join(operator, "sg"));
  await writeFile(join(operator, "sg", "no-console.yml"), "id: no-console\n");
  const locusHome = await temp("review-analyze-home-");
  return { clone, operator, locusHome };
}

const SEMGREP_OUT = JSON.stringify({
  results: [
    {
      check_id: "no-eval",
      path: "./src/a.ts",
      start: { line: 1 },
      end: { line: 1 },
      extra: { message: "eval", severity: "ERROR" },
    },
    // Not a file the PR changed: dropped.
    { check_id: "x", path: "lib/other.ts", start: { line: 1 }, end: { line: 1 }, extra: {} },
  ],
});

function fakes(outputs: Record<string, { code: number; stdout: string; stderr?: string }>) {
  const calls: AnalyzerCommand[] = [];
  const seen: Array<{ config?: string; rules?: string[] }> = [];
  const exec: ReviewAnalyzerInput["exec"] = async (cmd) => {
    calls.push(cmd);
    const joined = [cmd.command, ...cmd.args].join(" ");
    // What the analyzer would read: the copied rules, not the operator's own folder.
    const config = cmd.args[cmd.args.indexOf("--config") + 1];
    if (config && existsSync(config)) seen.push({ config: await readFile(config, "utf8") });
    const key = Object.keys(outputs).find((name) => joined.includes(name));
    const out = key ? outputs[key]! : { code: 0, stdout: "" };
    return { code: out.code, stdout: out.stdout, stderr: out.stderr ?? "" };
  };
  return { calls, seen, exec };
}

const which =
  (found: Record<string, string>) =>
  async (name: string): Promise<string | undefined> =>
    found[name];

describe("runReviewAnalyzers", () => {
  it("runs Semgrep on the changed files with copied operator rules, sandboxed", async () => {
    const { clone, operator, locusHome } = await setup();
    const { calls, seen, exec } = fakes({ "/usr/bin/semgrep": { code: 1, stdout: SEMGREP_OUT } });
    const out = await runReviewAnalyzers({
      analyzers: { semgrep: { configs: [join(operator, "semgrep.yml")] } },
      dir: clone,
      files: ["src/a.ts", "src/b.ts", "src/deleted.ts", "../../etc/passwd"],
      locusHome,
      env: { PATH: "/usr/bin" },
      platform: "linux",
      home: "/home/op",
      detect: () => ({ backend: "bwrap" }),
      which: which({ semgrep: "/usr/bin/semgrep" }),
      exec,
    });
    expect(out.hits).toEqual([
      {
        tool: "semgrep",
        rule: "no-eval",
        path: "src/a.ts",
        line: 1,
        severity: "error",
        message: "eval",
      },
    ]);
    expect(out.skipped).toBeUndefined();
    expect(out.notes).toEqual([
      expect.stringMatching(
        /^Semgrep: 1 hit\(s\) in 1 file\(s\) over 2 changed file\(s\) \([\d.]+s, sandboxed\)$/,
      ),
    ]);
    // bubblewrap inside pasta: no home, no Locus data, no host loopback.
    expect(calls[0]!.command).toBe("pasta");
    expect(calls[0]!.args).toContain("bwrap");
    const args = calls[0]!.args;
    const at = args.indexOf("/usr/bin/semgrep");
    expect(args.slice(at, at + 6)).toEqual([
      "/usr/bin/semgrep",
      "scan",
      "--json",
      "--quiet",
      "--metrics=off",
      "--disable-version-check",
    ]);
    // The operator's rules, copied into .git; never the repo's .semgrep.yml.
    const config = args[args.indexOf("--config") + 1]!;
    expect(config).toBe(join(clone, ".git", "locus-analyzers", "semgrep-0.yml"));
    expect(seen[0]!.config).toBe("rules: []\n");
    expect(args.join(" ")).not.toContain(".semgrep.yml");
    expect(args.slice(-2)).toEqual(["./src/a.ts", "./src/b.ts"]);
    expect(calls[0]!.env.SEMGREP_SEND_METRICS).toBe("off");
    // The copy is gone afterwards.
    expect(existsSync(join(clone, ".git", "locus-analyzers"))).toBe(false);
  });

  it("passes registry ids through, with credentials out of the environment", async () => {
    const { clone, locusHome } = await setup();
    const { calls, exec } = fakes({ semgrep: { code: 0, stdout: '{"results":[]}' } });
    const out = await runReviewAnalyzers({
      analyzers: { semgrep: { configs: ["p/default"] } },
      dir: clone,
      files: ["src/a.ts"],
      locusHome,
      env: { PATH: "/usr/bin", GITHUB_TOKEN: "ghp_secret", SEMGREP_APP_TOKEN: "x" },
      platform: "linux",
      home: "/home/op",
      detect: () => ({ backend: "bwrap" }),
      which: which({ semgrep: "/usr/bin/semgrep" }),
      exec,
    });
    expect(calls[0]!.command).toBe("pasta");
    expect(calls[0]!.env.GITHUB_TOKEN).toBeUndefined();
    expect(calls[0]!.env.SEMGREP_APP_TOKEN).toBeUndefined();
    expect(calls[0]!.env.PATH).toBe("/usr/bin");
    expect(calls[0]!.args).toEqual(expect.arrayContaining(["--config", "p/default"]));
    expect(out.notes[0]).toMatch(/^Semgrep: 0 hit\(s\) over 1 changed file\(s\)/);
  });

  it("skips with a note when this machine has no sandbox, unless the sandbox is off", async () => {
    const { clone, operator, locusHome } = await setup();
    const { calls, exec } = fakes({ semgrep: { code: 0, stdout: SEMGREP_OUT } });
    const input: ReviewAnalyzerInput = {
      analyzers: { semgrep: { configs: [join(operator, "semgrep.yml")] } },
      dir: clone,
      files: ["src/a.ts"],
      locusHome,
      env: { PATH: "/usr/bin" },
      platform: "linux",
      home: "/home/op",
      detect: () => ({ reason: "bubblewrap (bwrap) is not installed." }),
      which: which({ semgrep: "/usr/bin/semgrep" }),
      exec,
    };
    const none = await runReviewAnalyzers(input);
    expect(none).toMatchObject({
      hits: [],
      skipped: "analyzers skipped: no sandbox on this machine",
    });
    expect(none.notes[0]).toContain("bubblewrap (bwrap) is not installed.");
    expect(calls).toHaveLength(0);

    const off = await runReviewAnalyzers({
      ...input,
      env: { ...input.env, LOCUS_CLI_SANDBOX: "off" },
    });
    expect(off.hits).toHaveLength(1);
    expect(off.notes[0]).toContain("unsandboxed");
    expect(calls[0]!.command).toBe("/usr/bin/semgrep");
  });

  it("runs ast-grep with its own config, and won't take Linux's sg for it", async () => {
    const { clone, operator, locusHome } = await setup();
    const astOut = JSON.stringify([
      {
        ruleId: "no-console",
        file: "src/b.ts",
        message: "No console",
        range: { start: { line: 0 }, end: { line: 0 } },
      },
    ]);
    const base = {
      analyzers: { astGrep: { rulesDir: join(operator, "sg") } },
      dir: clone,
      files: ["src/b.ts"],
      locusHome,
      env: { PATH: "/usr/bin", LOCUS_CLI_SANDBOX: "off" },
      platform: "linux" as const,
      home: "/home/op",
    };
    const shadow = fakes({ "--version": { code: 0, stdout: "sg from shadow-utils 4.13" } });
    const notAst = await runReviewAnalyzers({
      ...base,
      which: which({ sg: "/usr/bin/sg" }),
      exec: shadow.exec,
    });
    expect(notAst.notes).toContain("ast-grep is not on PATH: skipped");
    expect(shadow.calls.map((row) => row.args.join(" "))).toEqual(["--version"]);

    const real = fakes({
      "--version": { code: 0, stdout: "ast-grep 0.30.0" },
      scan: { code: 0, stdout: astOut },
    });
    const out = await runReviewAnalyzers({
      ...base,
      which: which({ sg: "/usr/local/bin/sg" }),
      exec: real.exec,
    });
    expect(out.hits).toEqual([
      { tool: "ast-grep", rule: "no-console", path: "src/b.ts", line: 1, message: "No console" },
    ]);
    const scan = real.calls[1]!;
    expect(scan.args).toEqual([
      "scan",
      "--config",
      join(clone, ".git", "locus-analyzers", "sgconfig.yml"),
      "--json=compact",
      "./src/b.ts",
    ]);
    expect(real.seen[0]!.config).toBe("ruleDirs:\n  - ast-grep-rules\n");
  });

  it("notes a missing binary, a failed run and unreadable rules without throwing", async () => {
    const { clone, locusHome } = await setup();
    const base = {
      dir: clone,
      files: ["src/a.ts"],
      locusHome,
      env: { PATH: "/usr/bin", LOCUS_CLI_SANDBOX: "off" },
      platform: "linux" as const,
      home: "/home/op",
    };
    const missing = await runReviewAnalyzers({
      ...base,
      analyzers: { semgrep: { configs: ["p/default"] } },
      which: which({}),
      exec: fakes({}).exec,
    });
    expect(missing.notes).toContain("Semgrep is not on PATH: skipped");

    const failed = await runReviewAnalyzers({
      ...base,
      analyzers: { semgrep: { configs: ["p/default"] } },
      which: which({ semgrep: "/usr/bin/semgrep" }),
      exec: fakes({ semgrep: { code: 2, stdout: "", stderr: "boom\ninvalid rule" } }).exec,
    });
    expect(failed.notes).toContain("Semgrep failed (exit 2): invalid rule");

    const garbled = await runReviewAnalyzers({
      ...base,
      analyzers: { semgrep: { configs: ["p/default"] } },
      which: which({ semgrep: "/usr/bin/semgrep" }),
      exec: fakes({ semgrep: { code: 0, stdout: "not json" } }).exec,
    });
    expect(garbled.notes[1]).toMatch(/^Semgrep failed: /);

    const noRules = await runReviewAnalyzers({
      ...base,
      analyzers: { astGrep: { rulesDir: "/no/such/rules" } },
      which: which({ "ast-grep": "/usr/bin/ast-grep" }),
      exec: fakes({}).exec,
    });
    expect(noRules.notes[1]).toMatch(/^ast-grep skipped: couldn't read its rules/);

    const nothing = await runReviewAnalyzers({ ...base, analyzers: {} });
    expect(nothing).toEqual({ hits: [], notes: [] });
  });
});
