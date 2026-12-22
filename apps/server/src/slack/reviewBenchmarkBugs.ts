/**
 * Benchmark ground truth after the merge: base-branch commits that revert a merged PR or fix lines
 * it added (`later-bug`). The heuristics are in `@locus/shared` (`slackReviewBenchmarkBugs.ts`);
 * this module reads the commits from the forge.
 *
 * A forge takes part through `SlackBenchmarkHistory`: list the base branch's commits in a time
 * window, and diff one commit against its parent. GitHub does both through `listCommits` and
 * `compareCommits`; another forge plugs in by implementing `listCommits` on its adapter (its
 * `compareCommits` is already used for the reviewed diff) or by passing its own history.
 */
import {
  isSlackBenchmarkBugFixCommit,
  isSlackBenchmarkRevertOf,
  slackLaterBugHits,
  SLACK_BENCHMARK_BUG_WINDOW_DAYS,
  SLACK_BENCHMARK_MAX_BASE_COMMITS,
  SLACK_BENCHMARK_MAX_BUG_COMMITS,
  type GitForgeAccount,
  type ParsedPullUrl,
  type PullCommit,
  type PullFile,
  type PullRequestDetail,
  type SlackBenchmarkBugHit,
} from "@locus/shared";
import type { SlackReviewerForge } from "./reviewerDeps.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What finding later bugs needs from a forge. */
export interface SlackBenchmarkHistory {
  /** Commits on `ref` from `since` to `until`, oldest first; undefined when the forge can't list them. */
  listCommits(
    account: GitForgeAccount,
    pr: Pick<ParsedPullUrl, "owner" | "repo">,
    input: { ref: string; since: string; until: string; max: number },
  ): Promise<PullCommit[] | undefined>;
  /** Files one commit changed against `parent`. */
  commitFiles(
    account: GitForgeAccount,
    pr: Pick<ParsedPullUrl, "owner" | "repo">,
    parent: string,
    sha: string,
  ): Promise<PullFile[] | undefined>;
}

/** The forge's own `listCommits` and `compareCommits`, where it has them. */
export function forgeBenchmarkHistory(
  forge: SlackReviewerForge,
): SlackBenchmarkHistory | undefined {
  if (!forge.listCommits || !forge.compareCommits) return undefined;
  return {
    listCommits: (account, pr, input) => forge.listCommits!(account, pr.owner, pr.repo, input),
    commitFiles: (account, pr, parent, sha) =>
      forge.compareCommits!(account, pr.owner, pr.repo, parent, sha),
  };
}

/** Forge calls one build may still make for fix-commit diffs (shared across its PRs). */
export interface SlackBenchmarkBugBudget {
  diffs: number;
}

/**
 * Reverts of a merged PR, and fixes that changed lines it added, within
 * `SLACK_BENCHMARK_BUG_WINDOW_DAYS` of the merge. One `listCommits` call, then at most
 * `SLACK_BENCHMARK_MAX_BUG_COMMITS` fix-commit diffs (and no more than `budget.diffs`).
 * Returns no hits for a PR that isn't merged or whose forge doesn't report when.
 */
export async function findSlackBenchmarkLaterBugs(input: {
  history: SlackBenchmarkHistory;
  account: GitForgeAccount;
  pr: Pick<ParsedPullUrl, "owner" | "repo" | "number">;
  pull: Pick<
    PullRequestDetail,
    "state" | "title" | "baseRef" | "mergedAt" | "mergeCommitSha" | "commits" | "files"
  >;
  budget: SlackBenchmarkBugBudget;
  windowDays?: number;
  onReadFailure?: () => void;
}): Promise<SlackBenchmarkBugHit[]> {
  const { pull } = input;
  if (pull.state !== "merged" || !pull.mergedAt || !pull.baseRef) return [];
  const merged = Date.parse(pull.mergedAt);
  if (!Number.isFinite(merged)) return [];
  const until = new Date(
    merged + (input.windowDays ?? SLACK_BENCHMARK_BUG_WINDOW_DAYS) * DAY_MS,
  ).toISOString();
  const listed = await input.history.listCommits(input.account, input.pr, {
    ref: pull.baseRef,
    since: new Date(merged).toISOString(),
    until,
    max: SLACK_BENCHMARK_MAX_BASE_COMMITS,
  });
  if (!listed?.length) return [];
  const own = new Set(
    [...pull.commits.map((row) => row.sha), pull.mergeCommitSha ?? ""].filter(Boolean),
  );
  const target = {
    number: input.pr.number,
    title: pull.title,
    ...(pull.mergeCommitSha ? { mergeCommitSha: pull.mergeCommitSha } : {}),
    commits: pull.commits.map((row) => row.sha),
  };
  const hits: SlackBenchmarkBugHit[] = [];
  let diffed = 0;
  for (const commit of listed.slice(0, SLACK_BENCHMARK_MAX_BASE_COMMITS)) {
    if (own.has(commit.sha)) continue;
    if (isSlackBenchmarkRevertOf(commit, target)) {
      hits.push({
        sha: commit.sha,
        message: commit.message,
        kind: "revert",
        ...(commit.createdAt ? { at: commit.createdAt } : {}),
      });
      continue;
    }
    if (!isSlackBenchmarkBugFixCommit(commit)) continue;
    const parent = commit.parents?.[0];
    if (!parent) continue;
    if (diffed >= SLACK_BENCHMARK_MAX_BUG_COMMITS || input.budget.diffs <= 0) break;
    diffed += 1;
    input.budget.diffs -= 1;
    const files = await input.history
      .commitFiles(input.account, input.pr, parent, commit.sha)
      .catch(() => undefined);
    if (!files) input.onReadFailure?.();
    if (!files?.length) continue;
    const touched = slackLaterBugHits({ prFiles: pull.files, fixFiles: files });
    if (touched.length) {
      hits.push({
        sha: commit.sha,
        message: commit.message,
        kind: "fix",
        files: touched,
        ...(commit.createdAt ? { at: commit.createdAt } : {}),
      });
    }
  }
  return hits;
}
