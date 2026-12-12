/**
 * Slack reviewer eval: the fixture PRs in `reviewerEvalCases.ts`, reviewed as dry runs through
 * the real `SlackReviewerService` pipeline (prompt, parsing, double-check, settling) and scored
 * with the in-app benchmark's scorer (`scoreSlackBenchmarkRun`).
 *
 * The in-app benchmark and accuracy watch measure one installation's reviewer on its own PRs.
 * This measures the reviewer as shipped, so a change to the prompt, the defaults or the settling
 * rules shows up in CI before it reaches anyone:
 *
 * - `reviewerEval.test.ts` runs it keyless with a scripted model on every CI run: the fixtures
 *   stay valid, the pipeline accepts them, and the scoring adds up.
 * - `apps/server/bench/reviewerEvalCi.ts` runs it against a real model in `benchmark.yml` and
 *   fails when recall or the precision proxy drops below `reviewer-eval-baseline.json`.
 *
 * The review sees the diff only: there is no clone, so tools that read the checkout are off.
 */
import {
  parseSlackReviewers,
  scoreSlackBenchmarkRun,
  SLACK_BENCHMARK_DEFAULT_TOLERANCE,
  type GitForgeAccount,
  type LocusConfig,
  type SlackBenchmarkCaseResult,
  type SlackBenchmarkExpected,
  type SlackBenchmarkRun,
  type SlackBenchmarkScore,
  type SlackMessage,
} from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import { fillSlackBenchmarkCase } from "../slack/reviewBenchmark.js";
import type {
  SlackReviewerComplete,
  SlackReviewerForge,
  SlackReviewerSlack,
} from "../slack/reviewerDeps.js";
import { errorText } from "../slack/reviewerHelpers.js";
import { SlackReviewerService } from "../slack/slackReviewer.js";
import { REVIEWER_EVAL_CASES, type ReviewerEvalCase } from "./reviewerEvalCases.js";

export const REVIEWER_EVAL_ID = "reviewer-eval";
/** A made-up repo: the forge stand-in serves every PR, nothing reaches a real forge. */
export const REVIEWER_EVAL_REPO = "locus-eval/fixtures";
const EVAL_HEAD_SHA = "e0a1e0a1e0a1e0a1e0a1e0a1e0a1e0a1e0a1e0a1";

const EVAL_FORGE: GitForgeAccount = {
  id: "reviewer-eval-forge",
  kind: "github",
  name: "Reviewer eval",
  token: "eval",
  apiBaseUrl: "https://api.github.com",
};

/** The PR URL a case is reviewed at: its 1-based position in `cases`. */
export function reviewerEvalUrl(index: number): string {
  return `https://github.com/${REVIEWER_EVAL_REPO}/pull/${index + 1}`;
}

/** New-file line numbers and text of the lines a patch adds. */
export function reviewerEvalAddedLines(patch: string): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  let next = 0;
  for (const raw of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      next = Number(header[1]);
      continue;
    }
    if (!next || raw.startsWith("\\")) continue;
    if (raw.startsWith("-")) continue;
    if (raw.startsWith("+")) out.push({ line: next, text: raw.slice(1) });
    next++;
  }
  return out;
}

/** A case's expected findings with line numbers. Throws unless each names one added line. */
export function resolveReviewerEvalExpected(row: ReviewerEvalCase): SlackBenchmarkExpected[] {
  return row.expected.map((want, i) => {
    const file = row.files.find((f) => f.path === want.path);
    if (!file?.patch) throw new Error(`${row.id}: no patch for ${want.path}`);
    const hits = reviewerEvalAddedLines(file.patch).filter((l) => l.text.includes(want.contains));
    if (hits.length !== 1) {
      throw new Error(
        `${row.id}: "${want.contains}" matches ${hits.length} added lines of ${want.path}, want 1`,
      );
    }
    return {
      id: `e${i + 1}`,
      path: want.path,
      line: hits[0]!.line,
      note: want.note,
      source: "manual",
    };
  });
}

/**
 * `config` with the eval's forge account and reviewer added. `reviewer` is merged over the
 * shipped defaults (`parseSlackReviewers`), e.g. `{ providerId, model }`.
 */
export function reviewerEvalConfig(
  config: LocusConfig,
  reviewer: Record<string, unknown> = {},
): LocusConfig {
  return {
    ...config,
    forges: [...(config.forges ?? []).filter((row) => row.id !== EVAL_FORGE.id), EVAL_FORGE],
    slackReviewers: parseSlackReviewers([
      { ...reviewer, id: REVIEWER_EVAL_ID, name: "Reviewer eval" },
    ]),
  };
}

function evalForge(cases: ReviewerEvalCase[]): SlackReviewerForge {
  return {
    getPull: async (_account, owner, repo, number) => {
      const row = cases[number - 1];
      if (!row) throw new Error(`404: no eval case #${number}`);
      return {
        repoId: "",
        forge: "github",
        number,
        title: row.title,
        body: row.body,
        headRef: `eval/${row.id}`,
        baseRef: "main",
        headSha: EVAL_HEAD_SHA,
        state: "open",
        url: `https://github.com/${owner}/${repo}/pull/${number}`,
        updatedAt: "",
        author: "eval-author",
        files: row.files,
        comments: [],
        commits: [],
        checks: [],
      } as never;
    },
    postReview: async () => {
      throw new Error("The reviewer eval only runs dry runs; nothing is posted");
    },
  };
}

const quietSlack: SlackReviewerSlack = {
  peekHistory: async () => [],
  replies: async () => [],
  post: async (channelId, text, threadTs): Promise<SlackMessage> => ({
    ts: `${Date.now() / 1000}`,
    channelId,
    text,
    threadTs,
  }),
  react: async () => ({ ok: true }) as never,
};

export interface ReviewerEvalOptions {
  /** Holds the config from `reviewerEvalConfig` (providers included). */
  store: JsonStore;
  /** Model calls. Defaults to the service's own (the reviewer's provider). */
  complete?: SlackReviewerComplete;
  cases?: ReviewerEvalCase[];
  /** Line distance at which a finding matches an expected one. */
  tolerance?: number;
  /** After each case. */
  onCase?: (row: SlackBenchmarkCaseResult, index: number) => void;
  now?: () => number;
}

/** Review every case one after another and score the run. */
export async function runReviewerEval(
  opts: ReviewerEvalOptions,
): Promise<{ run: SlackBenchmarkRun; score: SlackBenchmarkScore }> {
  const cases = opts.cases ?? REVIEWER_EVAL_CASES;
  const now = opts.now ?? Date.now;
  const service = new SlackReviewerService(opts.store, {
    slack: quietSlack,
    forge: evalForge(cases),
    ...(opts.complete ? { complete: opts.complete } : {}),
    freshForgeToken: async (account) => account,
    checkout: async () => {
      throw new Error("The reviewer eval reviews the diff only");
    },
    osv: async () => ({ advisories: [], checked: false }),
    linkedRepos: async () => [],
    retryDelayMs: 0,
    sleep: async () => undefined,
    now,
  });
  const run: SlackBenchmarkRun = {
    id: `reviewer-eval-${now()}`,
    setId: "builtin",
    reviewerId: REVIEWER_EVAL_ID,
    setName: "Built-in reviewer eval",
    status: "running",
    startedAt: new Date(now()).toISOString(),
    tolerance: opts.tolerance ?? SLACK_BENCHMARK_DEFAULT_TOLERANCE,
    cases: [],
  };
  for (const [index, row] of cases.entries()) {
    const url = reviewerEvalUrl(index);
    const result: SlackBenchmarkCaseResult = {
      caseId: row.id,
      pr: `${REVIEWER_EVAL_REPO}#${index + 1}`,
      url,
      headSha: EVAL_HEAD_SHA,
      expected: resolveReviewerEvalExpected(row),
      status: "running",
    };
    const started = now();
    try {
      fillSlackBenchmarkCase(
        result,
        await service.reviewNow(REVIEWER_EVAL_ID, url, undefined, { dryRun: true }),
      );
    } catch (err) {
      result.status = "failed";
      result.reason = errorText(err);
    }
    result.elapsedMs = now() - started;
    run.cases.push(result);
    opts.onCase?.(result, index);
  }
  await service.idle();
  service.stop();
  run.status = "done";
  run.finishedAt = new Date(now()).toISOString();
  return { run, score: scoreSlackBenchmarkRun(run) };
}

export interface ReviewerEvalBaseline {
  recall: number;
  precisionProxy: number;
  /** Allowed drop below each number, 0–1. */
  maxDrop: number;
  note?: string;
  model?: string;
  updatedAt?: string;
}

const pct = (value: number | undefined) =>
  value === undefined ? "n/a" : `${Math.round(value * 100)}%`;

/**
 * Pass when recall and the precision proxy are each at most `maxDrop` below the baseline, and
 * at least half the cases ran. A run with no findings has no precision proxy: it passes that
 * check only if recall does (recall is then 0, so it doesn't).
 */
export function reviewerEvalGate(
  score: SlackBenchmarkScore,
  baseline: ReviewerEvalBaseline,
  maxDrop = baseline.maxDrop,
): { ok: boolean; message: string } {
  const recall = score.recall ?? 0;
  const precision = score.precisionProxy ?? 1;
  const problems: string[] = [];
  if (score.ran * 2 < score.cases) problems.push(`only ${score.ran} of ${score.cases} cases ran`);
  if (recall < baseline.recall - maxDrop)
    problems.push(`recall ${pct(recall)} < baseline ${pct(baseline.recall)} − ${pct(maxDrop)}`);
  if (precision < baseline.precisionProxy - maxDrop)
    problems.push(
      `precision proxy ${pct(precision)} < baseline ${pct(baseline.precisionProxy)} − ${pct(maxDrop)}`,
    );
  const numbers = `recall ${pct(score.recall)} (${score.found}/${score.expected}), precision proxy ${pct(score.precisionProxy)} (${score.matchedFindings}/${score.findings}), ${score.ran}/${score.cases} cases ran`;
  return problems.length
    ? { ok: false, message: `${numbers}. Regression: ${problems.join("; ")}` }
    : { ok: true, message: `${numbers}. Within ${pct(maxDrop)} of the baseline.` };
}
