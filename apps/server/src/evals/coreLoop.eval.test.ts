/**
 * Core loop eval: the Locus loop end to end, with no model key.
 *
 * Three parallel Host attempts on the bundled sample repo (one failing test), each in its own
 * git worktree and each driven by a scripted engine: one fixes the bug, one makes a wrong fix,
 * one does nothing. Then the operator path: board → verify → rank → merge the best → discard
 * the rest. Real git, real file edits, real `node --test`.
 *
 * It measures Locus, not a model: a failure here is a Locus regression. The model benchmark
 * (`benchmark.yml`) is the other half. Set `LOCUS_CORE_LOOP_REPORT=<file>` to write the stage
 * timings and outcomes as JSON (the harness-smoke workflow uploads it nightly).
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { MockHypervisor } from "@locus/hypervisor";
import { SAMPLE_TASK_PROMPT, type AgentSession } from "@locus/shared";
import type { ChatEvent, CompleteRequest } from "@locus/providers";
import { Hub } from "../core/hub.js";
import { JsonStore } from "../core/store.js";
import { SessionService } from "../session/sessions.js";
import { ensureSampleRepo } from "../session/sampleTask.js";

const exec = promisify(execFile);

/** Generous ceilings: they catch hangs and order-of-magnitude regressions, not jitter. */
const BUDGET_MS = {
  fanout: 30_000,
  turns: 60_000,
  verify: 30_000,
  merge: 15_000,
} as const;

type Script = "fix" | "wrong" | "idle";

const PATCHES: Record<Exclude<Script, "idle">, string> = {
  fix: [
    "--- a/index.html",
    "+++ b/index.html",
    "@@ -49,5 +49,5 @@",
    "       function cartTotal(items) {",
    "         let total = 0;",
    "-        for (let i = 0; i < items.length - 1; i++) {",
    "+        for (let i = 0; i < items.length; i++) {",
    "           total += lineTotal(items[i]);",
    "         }",
    "",
  ].join("\n"),
  wrong: [
    "--- a/index.html",
    "+++ b/index.html",
    "@@ -49,5 +49,5 @@",
    "       function cartTotal(items) {",
    "         let total = 0;",
    "-        for (let i = 0; i < items.length - 1; i++) {",
    "+        for (let i = 1; i < items.length; i++) {",
    "           total += lineTotal(items[i]);",
    "         }",
    "",
  ].join("\n"),
};

/** Rounds per script, keyed by how many tool results the transcript already holds. */
function scriptedEngine(rounds: Map<string, number>) {
  return async function* engine(req: CompleteRequest): AsyncGenerator<ChatEvent> {
    const script = req.model.replace(/^eval-/, "") as Script;
    // Ranking and other one-shot calls have no tools: answer nothing so evidence decides.
    if (req.allowedTools && req.allowedTools.length === 0) return;
    const key = `${script}:${req.messages.find((m) => m.role === "user")?.id ?? ""}`;
    const round = (rounds.get(key) ?? 0) + 1;
    rounds.set(key, round);
    if (script === "idle" || round > 3) {
      yield { type: "text", text: script === "idle" ? "Nothing to change." : "Done." };
      return;
    }
    if (round === 1) {
      yield {
        type: "tool_call",
        id: `${script}-r1`,
        name: "file_read",
        arguments: { path: "/workspace/index.html" },
      };
      return;
    }
    if (round === 2) {
      yield {
        type: "tool_call",
        id: `${script}-p1`,
        name: "apply_patch",
        arguments: { patch: PATCHES[script] },
      };
      return;
    }
    yield {
      type: "tool_call",
      id: `${script}-t1`,
      name: "exec",
      arguments: { command: "npm test" },
    };
  };
}

async function waitIdle(
  sessions: SessionService,
  ids: string[],
  ms: number,
): Promise<AgentSession[]> {
  const deadline = Date.now() + ms;
  let rows: Array<AgentSession | undefined> = [];
  while (Date.now() < deadline) {
    rows = await Promise.all(ids.map((id) => sessions.get(id)));
    // Every attempt finished at least one round: an assistant message after the prompt.
    if (
      rows.every(
        (row) =>
          row && row.status !== "running" && row.messages.some((m) => m.role === "assistant"),
      )
    ) {
      return rows as AgentSession[];
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(
    `Attempts did not finish in ${ms}ms: ${rows.map((row) => `${row?.model}=${row?.status}`).join(", ")}`,
  );
}

async function timed<T>(
  stages: Record<string, number>,
  name: string,
  fn: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  try {
    return await fn();
  } finally {
    stages[name] = Math.round(performance.now() - started);
  }
}

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(
    cleanup
      .splice(0)
      .map((dir) =>
        rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined),
      ),
  );
});

describe("core loop (keyless)", () => {
  it(
    "parallel attempts → verify → rank → merge the fix → discard the rest",
    { timeout: 180_000 },
    async () => {
      const stages: Record<string, number> = {};
      const report: Record<string, unknown> = { stages, budgetsMs: BUDGET_MS };
      try {
        const dir = await mkdtemp(join(tmpdir(), "locus-core-loop-"));
        cleanup.push(dir);
        const store = new JsonStore(join(dir, "data"));
        await store.init();
        const config = await store.loadConfig();
        const provider = config.providers[0]!;
        provider.apiKey = "sk-test";
        await store.saveConfig(config);
        const { dir: source } = await ensureSampleRepo(dir); // dir/samples/receipt: outside the data dir, like a user checkout
        const before = await exec("node", ["--test"], { cwd: source }).then(
          () => true,
          () => false,
        );
        expect(before, "the sample repo should start with a failing test").toBe(false);

        const rounds = new Map<string, number>();
        const sessions = new SessionService(
          store,
          new MockHypervisor(dir),
          new Hub(),
          scriptedEngine(rounds),
        );
        const scripts: Script[] = ["fix", "wrong", "idle"];

        const { parent, workers } = await timed(stages, "fanout", () =>
          sessions.fanout({
            create: {
              os: "ubuntu",
              templateId: config.templates[0]!.id,
              runtime: "host",
              hostDir: source,
              providerId: provider.id,
              model: "eval-fix",
              autonomy: "autonomous",
              startVm: false,
              title: "Core loop eval",
            },
            agents: scripts.map((script) => ({ providerId: provider.id, model: `eval-${script}` })),
            prompt: SAMPLE_TASK_PROMPT,
          }),
        );
        expect(workers.map((w) => w.model)).toEqual(scripts.map((s) => `eval-${s}`));
        const paths = workers.map((w) => w.worktree?.path);
        expect(new Set(paths).size, "each attempt gets its own worktree").toBe(3);

        await timed(stages, "turns", () =>
          waitIdle(
            sessions,
            workers.map((w) => w.id),
            BUDGET_MS.turns,
          ),
        );
        const [fix, wrong, idle] = workers as [AgentSession, AgentSession, AgentSession];

        const board = await timed(stages, "board", () => sessions.workerBoard(parent.id));
        const row = (id: string) => board.find((r) => r.id === id)!;
        expect(row(fix.id).files).toEqual(["index.html"]);
        expect(row(wrong.id).files).toEqual(["index.html"]);
        expect(row(idle.id).stat.files).toBe(0);
        expect(row(fix.id).tests).toBe("pass");
        expect(row(wrong.id).tests).toBe("fail");

        const verified = await timed(stages, "verify", () => sessions.verifyWorkers(parent.id));
        report.verify = verified.map((v) => ({
          id: v.id,
          checks: v.checks.map((c) => `${c.step}:${c.status}`),
        }));
        // Locus re-runs each attempt's tests itself; it must reach the same verdicts.
        const testCheck = (id: string) =>
          verified.find((v) => v.id === id)?.checks.find((c) => c.step === "test")?.status;
        expect(testCheck(fix.id)).toBe("passed");
        expect(testCheck(wrong.id)).toBe("failed");

        const ranking = await timed(stages, "rank", () => sessions.rankWorkers(parent.id));
        report.rank = ranking;
        expect(ranking.source).toBe("heuristic");
        expect(ranking.entries[0]?.id, "the attempt whose tests pass ranks first").toBe(fix.id);

        await timed(stages, "merge", () => sessions.mergeWorker(parent.id, ranking.entries[0]!.id));
        expect(await readFile(join(source, "index.html"), "utf8")).toContain("i < items.length;");
        const after = await exec("node", ["--test"], { cwd: source }).then(
          () => true,
          () => false,
        );
        expect(after, "the base checkout passes its tests after the merge").toBe(true);

        await timed(stages, "discard", async () => {
          await sessions.discardWorker(wrong.id);
          await sessions.discardWorker(idle.id);
        });
        expect(existsSync(wrong.worktree!.path)).toBe(false);
        expect(existsSync(idle.worktree!.path)).toBe(false);
        const branches = (await exec("git", ["-C", source, "branch", "--format=%(refname:short)"]))
          .stdout;
        expect(branches).not.toContain(wrong.worktree!.branch);
        expect(branches).not.toContain(idle.worktree!.branch);

        for (const [stage, budget] of Object.entries(BUDGET_MS)) {
          expect(
            stages[stage],
            `${stage} took ${stages[stage]}ms (budget ${budget}ms)`,
          ).toBeLessThan(budget);
        }
        report.ok = true;
      } catch (err) {
        report.ok = false;
        report.error = err instanceof Error ? err.message : String(err);
        throw err;
      } finally {
        await writeReport(report);
      }
    },
  );
});

async function writeReport(report: Record<string, unknown>): Promise<void> {
  const out = process.env.LOCUS_CORE_LOOP_REPORT;
  if (out) {
    await writeFile(
      out,
      `${JSON.stringify({ at: new Date().toISOString(), sha: process.env.GITHUB_SHA, ...report }, null, 2)}\n`,
    );
  }
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const stages = report.stages as Record<string, number>;
    const budgets = BUDGET_MS as Record<string, number>;
    const rows = Object.entries(stages).map(
      ([stage, ms]) => `| ${stage} | ${ms} | ${budgets[stage] ?? "—"} |`,
    );
    await appendFile(
      summary,
      [
        `### Core loop eval: ${report.ok ? "passed" : "FAILED"}`,
        "",
        ...(report.error ? [`> ${String(report.error).split("\n")[0]}`, ""] : []),
        "| Stage | ms | Budget ms |",
        "| --- | ---: | ---: |",
        ...rows,
        "",
      ].join("\n"),
    );
  }
}
