/**
 * `proveFindings`: try to reproduce serious bug findings with a test, in a Docker container that
 * has no network and no credentials.
 *
 * The PR head clone is copied to `review-prove-*` beside it (so the startup and 30-minute sweeps
 * clean up after a crash) and mounted at `/work` in a container started with `--network none`,
 * a read-only root, all capabilities dropped, CPU, memory and process limits, and only `HOME`,
 * `CI` and toolchain cache variables in its environment. Nothing from the server's environment,
 * home folder or Locus data goes in. The container also ends itself after its lifetime, so a
 * crash can't leave it running. With `installDependencies`, the lockfile's dependencies are
 * fetched first in a separate container that has network but runs no package scripts.
 *
 * The model (the review's own provider and model, through `runReviewModel`) gets the review's
 * read-only tools over the clone plus `write_test` (a new test file in the copy) and `run_test`
 * (a command in the container). Its claim is held to the runs the server saw
 * (`settleSlackProof`). Pure parts: `packages/shared/src/models/slackReviewProve.ts`.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, cp, mkdir, readdir, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  applySlackProofs,
  buildSlackProveExistingMessage,
  buildSlackProveMessage,
  estimateUsd,
  isSlackProveCwd,
  isSlackProveTestPath,
  parseSlackProveExistingResult,
  parseSlackProveResult,
  resolveUsageRates,
  reviewPlural,
  settleSlackProof,
  slackExistingTestFindings,
  slackFindingWhere,
  slackFindingsToProve,
  slackProveCommandRefusal,
  slackProveInstallCommands,
  SLACK_PROVE_EXISTING_SYSTEM,
  SLACK_PROVE_OUTPUT_MAX,
  SLACK_PROVE_OUTPUT_TOKENS,
  SLACK_PROVE_RUN_MAX_SEC,
  SLACK_PROVE_RUN_TOOL,
  SLACK_PROVE_SYSTEM,
  SLACK_PROVE_TEST_MAX,
  SLACK_PROVE_TOOL_ROUNDS,
  SLACK_PROVE_TOOLS,
  SLACK_PROVE_WRITE_TOOL,
  SLACK_PROVE_WRITES_MAX,
  DEFAULT_DOCKER_IMAGE,
  type AiProvider,
  type LocusConfig,
  type SlackFindingProof,
  type SlackProveRunSeen,
  type SlackReviewComment,
  type SlackReviewer,
  type SlackReviewProveRecord,
  type TokenUsage,
} from "@locus/shared";
import type { SlackReviewTraceRecorder } from "./reviewTrace.js";
import type { ReviewCheckout } from "./reviewCheckout.js";
import { reviewCheckoutTools, runReviewModel, type ReviewModelContext } from "./reviewModel.js";
import { errorText } from "./reviewerHelpers.js";

/** One command's result inside the sandbox. `code` is null when it was killed. */
export interface ProveExecResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

/** A running sandbox for one review's prover. */
export interface ReviewProveSandbox {
  /** Run one shell command in the container, from `cwd` (relative to the repo root). */
  exec(command: string, opts: { cwd?: string; timeoutMs: number }): Promise<ProveExecResult>;
  /** Create a new file in the sandbox's copy of the repo. Throws when it exists or escapes. */
  writeFile(path: string, content: string): Promise<void>;
  /** Keep the copy from looking stale to the checkout sweep. */
  touch?(): Promise<void>;
  /** Things the trace should say (dependency install). */
  notes: string[];
  dispose(): Promise<void>;
}

export interface ReviewProveSandboxInput {
  /** The PR head clone (read only here: it is copied). */
  checkoutDir: string;
  /** Where review clones live; the copy goes beside them as `review-prove-*`. */
  parentDir: string;
  image: string;
  installDependencies: boolean;
  /** Seconds the container may live before it stops itself. */
  lifetimeSec: number;
}

/** A sandbox, or why there can't be one ("no Docker"). Tests swap this through deps. */
export type ReviewProveSandboxFactory = (
  input: ReviewProveSandboxInput,
) => Promise<ReviewProveSandbox | { unavailable: string }>;

/** Docker command line: argv and how long it may take. Tests swap this. */
export type DockerExec = (
  args: string[],
  opts: { timeoutMs: number },
) => Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>;

const DOCKER_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;
const DEPS_TIMEOUT_MS = 300_000;
const PROVE_PREFIX = "review-prove-";
const CACHE_DIR = ".locus-prove-cache";
/** Limits for both containers. */
const LIMITS = [
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--memory",
  "2g",
  "--cpus",
  "2",
  "--pids-limit",
  "512",
];
/** The only environment the containers get: no variable from the server goes in. */
const ENV = [
  "HOME=/tmp",
  "CI=1",
  "npm_config_cache=/tmp/npm-cache",
  `GOMODCACHE=/work/${CACHE_DIR}/go`,
  "GOCACHE=/tmp/go-build",
  `CARGO_HOME=/work/${CACHE_DIR}/cargo`,
  "PIP_NO_INDEX=1",
];

export const defaultDockerExec: DockerExec = (args, opts) =>
  new Promise((resolvePromise) => {
    execFile(
      "docker",
      args,
      {
        timeout: opts.timeoutMs,
        maxBuffer: DOCKER_OUTPUT_MAX_BYTES,
        windowsHide: true,
        // Docker's own client config only; nothing else from the server's environment matters.
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      },
      (err, stdout, stderr) => {
        const killed = Boolean(err && (err as { killed?: boolean }).killed);
        const code =
          err && typeof (err as { code?: unknown }).code === "number"
            ? (err as unknown as { code: number }).code
            : err
              ? null
              : 0;
        resolvePromise({
          code,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? "") || (err && code === null && !killed ? err.message : ""),
          timedOut: killed,
        });
      },
    );
  });

function tailText(text: string, max: number): string {
  return text.length > max ? `…${text.slice(text.length - max + 1)}` : text;
}

function lastLine(text: string): string {
  return (
    text
      .trim()
      .split("\n")
      .filter((line) => line.trim())
      .at(-1)
      ?.trim()
      .slice(0, 160) ?? ""
  );
}

function userFlag(): string[] {
  // Files the container writes stay owned by the server's user, so the copy can be deleted.
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  return uid !== undefined && gid !== undefined ? ["--user", `${uid}:${gid}`] : [];
}

/** The Docker sandbox: `docker run` with no network over a copy of the clone. */
export function dockerProveSandboxFactory(docker: DockerExec = defaultDockerExec) {
  return async (
    input: ReviewProveSandboxInput,
  ): Promise<ReviewProveSandbox | { unavailable: string }> => {
    const version = await docker(["version", "--format", "{{.Server.Version}}"], {
      timeoutMs: 15_000,
    });
    if (version.code !== 0) return { unavailable: "no Docker" };
    const image = input.image || DEFAULT_DOCKER_IMAGE;
    const inspect = await docker(["image", "inspect", "--format", "{{.Id}}", image], {
      timeoutMs: 15_000,
    });
    if (inspect.code !== 0) return { unavailable: `the image ${image} isn't on this machine` };

    const copy = join(input.parentDir, `${PROVE_PREFIX}${randomUUID()}`);
    await mkdir(input.parentDir, { recursive: true });
    await cp(input.checkoutDir, copy, { recursive: true, verbatimSymlinks: true });
    const root = await realpath(copy);
    const notes: string[] = [];
    const name = `locus-prove-${randomUUID().slice(0, 12)}`;
    const mount = ["-v", `${root}:/work`, "-w", "/work"];
    const env = ENV.flatMap((row) => ["-e", row]);
    const cleanup = async () => {
      await docker(["rm", "-f", name], { timeoutMs: 30_000 }).catch(() => undefined);
      await rm(copy, { recursive: true, force: true }).catch(() => undefined);
    };
    try {
      if (input.installDependencies) {
        const rootFiles = new Set(await readdir(root).catch(() => [] as string[]));
        for (const command of slackProveInstallCommands(rootFiles)) {
          // Network on, package scripts off, no credentials: fetching only, no PR code runs.
          const out = await docker(
            [
              "run",
              "--rm",
              ...LIMITS,
              "--tmpfs",
              "/tmp:rw,exec,size=1g",
              ...env,
              ...mount,
              ...userFlag(),
              "--entrypoint",
              "sh",
              image,
              "-c",
              command,
            ],
            { timeoutMs: DEPS_TIMEOUT_MS },
          );
          notes.push(
            out.code === 0
              ? `Prover: \`${command}\` done`
              : `Prover: \`${command}\` failed${out.timedOut ? " (timed out)" : `: ${lastLine(out.stderr || out.stdout)}`}`,
          );
        }
      }
      const started = await docker(
        [
          "run",
          "-d",
          "--rm",
          "--name",
          name,
          "--label",
          "locus.review-prove=1",
          "--network",
          "none",
          "--read-only",
          "--tmpfs",
          "/tmp:rw,exec,size=1g",
          ...LIMITS,
          ...env,
          "-e",
          "GOPROXY=off",
          "-e",
          "GOFLAGS=-mod=mod",
          ...mount,
          ...userFlag(),
          "--entrypoint",
          "sleep",
          image,
          String(Math.max(60, Math.round(input.lifetimeSec))),
        ],
        { timeoutMs: 60_000 },
      );
      if (started.code !== 0) {
        await cleanup();
        return { unavailable: `the container didn't start (${lastLine(started.stderr)})` };
      }
    } catch (err) {
      await cleanup();
      return { unavailable: `the sandbox failed (${errorText(err).slice(0, 120)})` };
    }

    return {
      notes,
      async exec(command, opts) {
        const seconds = Math.max(1, Math.floor(opts.timeoutMs / 1000));
        const cwd = (opts.cwd ?? "")
          .replace(/\\/g, "/")
          .replace(/^\.?\/*/, "")
          .replace(/\/+$/, "");
        const startedAt = Date.now();
        const out = await docker(
          [
            "exec",
            "-w",
            cwd ? `/work/${cwd}` : "/work",
            name,
            "timeout",
            "-s",
            "KILL",
            String(seconds),
            "sh",
            "-c",
            command,
          ],
          // The host-side limit is a backstop for a container that stops answering.
          { timeoutMs: opts.timeoutMs + 15_000 },
        );
        const timedOut =
          out.timedOut || (out.code === 137 && Date.now() - startedAt >= seconds * 1000 - 500);
        return {
          code: timedOut ? null : out.code,
          output: `${out.stdout}${out.stderr ? `${out.stdout ? "\n" : ""}${out.stderr}` : ""}`,
          timedOut,
        };
      },
      async writeFile(path, content) {
        const abs = resolve(root, path);
        const rel = relative(root, abs);
        if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes(".git")) {
          throw new Error("the path is outside the repository");
        }
        const exists = await access(abs).then(
          () => true,
          () => false,
        );
        if (exists) throw new Error(`${path} already exists; write a new test file instead`);
        await mkdir(dirname(abs), { recursive: true });
        // A folder the dependency install linked elsewhere must not take the write outside.
        const realParent = await realpath(dirname(abs));
        const parentRel = relative(root, realParent);
        if (parentRel.startsWith("..") || isAbsolute(parentRel)) {
          throw new Error("the path is outside the repository");
        }
        await writeFile(abs, content, { flag: "wx" });
      },
      async touch() {
        const now = new Date();
        await utimes(copy, now, now).catch(() => undefined);
      },
      dispose: cleanup,
    };
  };
}

export interface ProveInput {
  reviewer: SlackReviewer;
  config: LocusConfig;
  pick: { provider: AiProvider; model: string; cli: boolean };
  findings: SlackReviewComment[];
  changedPaths: string[];
  pull: { owner: string; repo: string; number: number; title?: string };
  trace?: SlackReviewTraceRecorder;
  checkout?: ReviewCheckout;
  /** Where review clones live. */
  parentDir: string;
  /** Estimated USD the review spent already: `maxCostUsd` covers both. */
  spentUsd?: number;
  sandbox?: ReviewProveSandboxFactory;
  now?: () => number;
}

export interface ProveOutput {
  /** The findings with their proofs, plus findings for existing tests the change breaks. */
  comments: SlackReviewComment[];
  record?: SlackReviewProveRecord;
  usage: TokenUsage & { cacheWriteTokens?: number };
  usd?: number;
}

const ANSWER_NOW = "Tool budget spent: stop calling tools and reply with the JSON object now.";

/**
 * Run the prover over the findings `slackFindingsToProve` picks, then the existing tests. Never
 * throws and never fails the review: whatever can't be done is a note in the record.
 */
export async function proveReviewFindings(
  ctx: ReviewModelContext,
  input: ProveInput,
): Promise<ProveOutput> {
  const { reviewer, pick, trace, checkout } = input;
  const settings = reviewer.proveFindings;
  const now = input.now ?? Date.now;
  const usage: TokenUsage & { cacheWriteTokens?: number } = { inputTokens: 0, outputTokens: 0 };
  const unchanged = (skipped?: string, tried = 0): ProveOutput => ({
    comments: input.findings,
    usage,
    ...(skipped
      ? {
          record: {
            tried,
            reproduced: 0,
            notReproduced: 0,
            inconclusive: 0,
            skipped,
          },
        }
      : {}),
  });
  if (!settings.enabled) return unchanged();
  const toProve = slackFindingsToProve(input.findings, settings.maxFindings);
  if (!toProve.length && !settings.runExistingTests) return unchanged();
  const say = (text: string) => {
    trace?.note(`Prover: ${text}`);
    return text;
  };
  if (pick.cli) return unchanged(say("needs an API model, not a CLI agent"));
  if (!checkout) return unchanged(say("no clone of the PR"));
  const rates = resolveUsageRates(pick.provider, pick.model);
  const spentNow = () => (input.spentUsd ?? 0) + (estimateUsd(usage, rates) ?? 0);
  const atCap = () => reviewer.maxCostUsd > 0 && spentNow() >= reviewer.maxCostUsd;
  if (atCap()) return unchanged(say("at the cost cap"));

  const tasks = toProve.length + (settings.runExistingTests ? 1 : 0);
  const made = await (input.sandbox ?? dockerProveSandboxFactory())({
    checkoutDir: checkout.dir,
    parentDir: input.parentDir,
    image: settings.image,
    installDependencies: settings.installDependencies,
    lifetimeSec: settings.timeoutSec * tasks + 120,
  }).catch((err: unknown) => ({
    unavailable: `the sandbox failed (${errorText(err).slice(0, 120)})`,
  }));
  if ("unavailable" in made) return unchanged(say(made.unavailable));
  const sandbox = made;
  for (const note of sandbox.notes) trace?.note(note);

  const modelLabel = pick.model || `${pick.provider.name} default`;
  const record: SlackReviewProveRecord = {
    tried: 0,
    reproduced: 0,
    notReproduced: 0,
    inconclusive: 0,
    model: modelLabel,
  };
  const proofs = new Map<number, SlackFindingProof>();
  let extra: SlackReviewComment[] = [];
  const readTools = reviewCheckoutTools(reviewer);
  const runTool = SLACK_PROVE_TOOLS.find((tool) => tool.name === SLACK_PROVE_RUN_TOOL)!;

  /** One task: a model conversation with the tools, bounded by the time and cost left. */
  const task = async (opts: {
    system: string;
    user: string;
    write: boolean;
  }): Promise<{ text: string; runs: SlackProveRunSeen[]; writes: Map<string, string> }> => {
    const deadline = now() + settings.timeoutSec * 1000;
    const runs: SlackProveRunSeen[] = [];
    const writes = new Map<string, string>();
    await sandbox.touch?.();
    await utimes(checkout.dir, new Date(), new Date()).catch(() => undefined);
    const tools = opts.write ? [...readTools, ...SLACK_PROVE_TOOLS] : [...readTools, runTool];
    const sandboxed: ReviewCheckout = {
      dir: checkout.dir,
      sha: checkout.sha,
      dispose: async () => undefined,
      run: async (name, args) => {
        if (name === SLACK_PROVE_WRITE_TOOL) {
          const path = String(args.path ?? "")
            .replace(/\\/g, "/")
            .replace(/^\.\//, "")
            .trim();
          const content = typeof args.content === "string" ? args.content : "";
          if (!isSlackProveTestPath(path)) {
            return {
              ok: false,
              output:
                "Refused: give a new path relative to the repo root that looks like a test (e.g. `src/x.repro.test.ts`, `x_repro_test.go`, `tests/test_repro.py`).",
            };
          }
          if (writes.size >= SLACK_PROVE_WRITES_MAX && !writes.has(path)) {
            return { ok: false, output: `Refused: at most ${SLACK_PROVE_WRITES_MAX} new files.` };
          }
          if (content.length > SLACK_PROVE_TEST_MAX) {
            return { ok: false, output: "Refused: keep the test under 64,000 characters." };
          }
          if (writes.has(path)) {
            return { ok: false, output: `Refused: ${path} was already written; use a new name.` };
          }
          try {
            await sandbox.writeFile(path, content);
          } catch (err) {
            return { ok: false, output: `Refused: ${errorText(err)}` };
          }
          writes.set(path, content);
          return { ok: true, output: `Wrote ${path} (${content.split("\n").length} lines).` };
        }
        if (name === SLACK_PROVE_RUN_TOOL) {
          const command = typeof args.command === "string" ? args.command : "";
          const cwd = typeof args.cwd === "string" ? args.cwd.trim() : "";
          const refusal = slackProveCommandRefusal(command);
          if (refusal) return { ok: false, output: `Refused: ${refusal}` };
          if (!isSlackProveCwd(cwd)) {
            return { ok: false, output: "Refused: cwd must be a folder inside the repository." };
          }
          const left = deadline - now();
          if (left < 5_000) return { ok: false, output: `Out of time. ${ANSWER_NOW}` };
          const timeoutMs = Math.min(left, SLACK_PROVE_RUN_MAX_SEC * 1000);
          const out = await sandbox
            .exec(command.trim(), { ...(cwd ? { cwd } : {}), timeoutMs })
            .catch((err: unknown): ProveExecResult => ({
              code: null,
              output: `The sandbox failed: ${errorText(err)}`,
              timedOut: false,
            }));
          runs.push({ command: command.trim(), ...(cwd ? { cwd } : {}), ...out });
          trace?.note(
            `Prover ran \`${command.trim().slice(0, 120)}\`${cwd ? ` in ${cwd}` : ""}: ${out.timedOut ? "timed out" : `exit ${out.code ?? "killed"}`}`,
          );
          const head = out.timedOut
            ? `Timed out after ${Math.round(timeoutMs / 1000)}s.`
            : `Exit code ${out.code ?? "none (killed)"}.`;
          return {
            ok: out.code === 0,
            output: `${head}\n${tailText(out.output.trim(), SLACK_PROVE_OUTPUT_MAX) || "(no output)"}`,
          };
        }
        return checkout.run(name, args);
      },
    };
    const left =
      reviewer.maxCostUsd > 0 ? Math.max(reviewer.maxCostUsd - spentNow(), Number.EPSILON) : 0;
    trace?.prompt(opts.user);
    const out = await runReviewModel(ctx.complete, {
      reviewer: {
        ...reviewer,
        maxToolRounds: SLACK_PROVE_TOOL_ROUNDS,
        unlimitedTokens: false,
        maxCostUsd: left,
      },
      pick,
      system: opts.system,
      user: opts.user,
      checkout: sandboxed,
      usage,
      trace,
      maxTokens: SLACK_PROVE_OUTPUT_TOKENS,
      // Model calls only; each test run is bounded by what is left of the same time.
      timeoutMs: settings.timeoutSec * 1000,
      tools,
      budgetSpentText: ANSWER_NOW,
    });
    return { text: out.text, runs, writes };
  };

  try {
    for (const finding of toProve) {
      if (atCap()) {
        record.skipped = `${reviewPlural(toProve.length - record.tried, "finding")} skipped at the cost cap`;
        trace?.note(`Prover: ${record.skipped}`);
        break;
      }
      record.tried++;
      trace?.note(
        `Prover: trying #${finding.id} ${finding.severity} ${slackFindingWhere(finding)}`,
      );
      let proof: SlackFindingProof;
      try {
        const out = await task({
          system: SLACK_PROVE_SYSTEM,
          user: buildSlackProveMessage(finding, input.pull, { changedPaths: input.changedPaths }),
          write: true,
        });
        proof = settleSlackProof(parseSlackProveResult(out.text), out);
      } catch (err) {
        proof = { status: "inconclusive", reason: errorText(err).slice(0, 200) };
      }
      if (proof.status === "reproduced") record.reproduced++;
      else if (proof.status === "not_reproduced") record.notReproduced++;
      else record.inconclusive++;
      if (finding.id !== undefined) proofs.set(finding.id, proof);
      trace?.note(
        `Prover: #${finding.id} ${proof.status.replace("_", " ")}${proof.reason ? ` (${proof.reason})` : ""}`,
      );
    }

    if (settings.runExistingTests && input.changedPaths.length) {
      if (atCap()) {
        record.skipped = record.skipped ?? "existing tests skipped at the cost cap";
      } else {
        try {
          const out = await task({
            system: SLACK_PROVE_EXISTING_SYSTEM,
            user: buildSlackProveExistingMessage(input.pull, input.changedPaths),
            write: false,
          });
          const answer = parseSlackProveExistingResult(out.text);
          extra = slackExistingTestFindings(answer, out, input.changedPaths);
          const ran = out.runs.length > 0 && answer.status === "ran";
          record.existingTests = {
            ...(answer.command ? { command: answer.command } : {}),
            failing: ran ? answer.failures.length : 0,
            caused: extra.length,
            ...(ran ? {} : { inconclusive: true }),
          };
          trace?.note(
            ran
              ? `Prover: existing tests (\`${answer.command ?? "?"}\`): ${answer.failures.length ? answer.failures.map((row) => `${row.test}${row.causedByChange ? " (from this change)" : ""}`).join("; ") : "all pass"}`
              : `Prover: existing tests couldn't run${answer.reason ? ` (${answer.reason})` : ""}`,
          );
        } catch (err) {
          record.existingTests = { failing: 0, caused: 0, inconclusive: true };
          trace?.note(`Prover: existing tests failed: ${errorText(err).slice(0, 200)}`);
        }
      }
    }
  } finally {
    await sandbox.dispose().catch(() => undefined);
    await ctx.budgets
      ?.record(
        { id: `slack-reviewer:${reviewer.id}`, providerId: pick.provider.id, model: pick.model },
        usage,
        input.config,
      )
      .catch(() => undefined);
  }

  const proved = applySlackProofs(input.findings, proofs);
  // An existing test's failure on a line a finding already covers adds nothing new.
  const fresh = extra.filter(
    (row) =>
      !proved.some(
        (old) => old.path === row.path && Math.abs((old.line || 0) - (row.line || 0)) <= 3,
      ),
  );
  return {
    comments: [...proved, ...fresh],
    record,
    usage,
    usd: estimateUsd(usage, rates),
  };
}

// ---------------------------------------------------------------------------------------------
// Rerunning a proving test (`fixLoop`)

/** A finding's proving test, as `proveFindings` kept it. */
export interface StoredFailingTest {
  path: string;
  command: string;
  cwd?: string;
  content: string;
}

/** One rerun: the test passed, still fails, or couldn't run (`reason`). */
export type FailingTestRerun =
  | { status: "passed"; inRepo?: boolean }
  | { status: "failed"; output: string; inRepo?: boolean }
  | { status: "error"; reason: string };

/**
 * Run stored proving tests against a clone of a later head (the fix's push), in the same
 * no-network sandbox the prover uses, one sandbox for all of them. The stored test is written at
 * its path; when the fix already added a file there (the fix prompt asks the agent to keep the
 * test), the PR's copy runs instead and the result says `inRepo`. Exit 0 passes. Never throws.
 */
export async function rerunFailingTests(input: {
  checkoutDir: string;
  parentDir: string;
  tests: Array<{ id: number; test: StoredFailingTest }>;
  settings: Pick<SlackReviewer["proveFindings"], "image" | "installDependencies" | "timeoutSec">;
  sandbox?: ReviewProveSandboxFactory;
  trace?: SlackReviewTraceRecorder;
}): Promise<Map<number, FailingTestRerun>> {
  const out = new Map<number, FailingTestRerun>();
  if (!input.tests.length) return out;
  const made = await (input.sandbox ?? dockerProveSandboxFactory())({
    checkoutDir: input.checkoutDir,
    parentDir: input.parentDir,
    image: input.settings.image,
    installDependencies: input.settings.installDependencies,
    lifetimeSec: input.settings.timeoutSec * input.tests.length + 120,
  }).catch((err: unknown) => ({
    unavailable: `the sandbox failed (${errorText(err).slice(0, 120)})`,
  }));
  if ("unavailable" in made) {
    for (const row of input.tests) out.set(row.id, { status: "error", reason: made.unavailable });
    return out;
  }
  const sandbox = made;
  try {
    for (const { id, test } of input.tests) {
      const cwd = test.cwd ?? "";
      if (
        slackProveCommandRefusal(test.command) ||
        !isSlackProveTestPath(test.path) ||
        (cwd && !isSlackProveCwd(cwd))
      ) {
        out.set(id, { status: "error", reason: "the stored test can't be run" });
        continue;
      }
      let inRepo = false;
      try {
        await sandbox.writeFile(test.path, test.content);
      } catch (err) {
        if (!/already exists/.test(errorText(err))) {
          out.set(id, { status: "error", reason: `couldn't write the test (${errorText(err)})` });
          continue;
        }
        inRepo = true;
      }
      const ran = await sandbox
        .exec(test.command.trim(), {
          ...(cwd ? { cwd } : {}),
          timeoutMs: Math.min(input.settings.timeoutSec, SLACK_PROVE_RUN_MAX_SEC) * 1000,
        })
        .catch((err: unknown): ProveExecResult => ({
          code: null,
          output: `The sandbox failed: ${errorText(err)}`,
          timedOut: false,
        }));
      const result: FailingTestRerun =
        ran.code === 0
          ? { status: "passed", ...(inRepo ? { inRepo } : {}) }
          : ran.code === null
            ? {
                status: "error",
                reason: ran.timedOut ? "the test timed out" : "the test run failed",
              }
            : {
                status: "failed",
                output: tailText(ran.output.trim(), SLACK_PROVE_OUTPUT_MAX),
                ...(inRepo ? { inRepo } : {}),
              };
      out.set(id, result);
      input.trace?.note(
        `Fix check: #${id} \`${test.command.slice(0, 120)}\` ${result.status}${inRepo ? " (the PR's copy of the test)" : ""}`,
      );
    }
  } finally {
    await sandbox.dispose().catch(() => undefined);
  }
  return out;
}
