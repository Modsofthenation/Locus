/**
 * Benchmark ground truth from what happened after a PR merged: commits on its base branch that
 * revert it, or that look like bug fixes and change lines it added. Each becomes a `later-bug`
 * expected finding: a bug that shipped, which a review of the PR should have caught.
 *
 * The heuristics (pure, forge-agnostic; the server reads the commits):
 *
 * - **Window.** Commits on the base branch from the merge time to `SLACK_BENCHMARK_BUG_WINDOW_DAYS`
 *   later, at most `SLACK_BENCHMARK_MAX_BASE_COMMITS`, oldest first. Merge commits and the PR's own
 *   commits (rebase merges put them on the branch) are skipped.
 * - **Revert.** The subject is `Revert "<PR title>"` (a trailing ` (#n)` ignored on both sides),
 *   or the quoted subject names `#<PR number>`, or the message says `This reverts commit <sha>`
 *   for the PR's merge commit or one of its commits (7+ hex characters, prefix match). A revert
 *   says the PR was wrong somewhere, not where: it adds one expected finding without a line per
 *   file of the reviewed diff, the files with most added lines first, at most
 *   `SLACK_BENCHMARK_MAX_REVERT_FILES`.
 * - **Fix.** The message matches `SLACK_BENCHMARK_BUG_RE` (`fix`, `hotfix`, `regression`, `bug`,
 *   …). The commit's own diff (against its parent) is compared with the lines the PR added (the
 *   PR's final diff), file by file (a renamed file is matched by its old path):
 *   1. a line the fix removed or changed has the same text as a line the PR added (whitespace
 *      collapsed, at least 8 characters with a letter or digit), or
 *   2. a changed range of the fix, in its parent's line numbers, lies within
 *      `SLACK_BENCHMARK_BUG_RANGE_TOLERANCE` lines of a line the PR added. Line numbers drift
 *      when other commits changed the file between the merge and the fix, so (1) is the stronger
 *      signal and (2) mostly catches fixes that only add lines next to the PR's.
 *   At most `SLACK_BENCHMARK_MAX_BUG_COMMITS` fix commits are diffed per PR.
 * - **Mapping to the case.** The case reviews `baseSha..headSha`, which may be an earlier head
 *   than the merged one. Each PR line the fix touched is looked up by text among the lines the
 *   reviewed diff added (the nearest by number when the text repeats). When the case head is the
 *   merged head, line numbers carry over as they are. A line the reviewed diff doesn't have came
 *   in after that head and is left out. Lines are grouped into ranges (gaps of at most 5 lines),
 *   one expected finding per fix commit, file and range, at most `SLACK_BENCHMARK_MAX_LATER_BUGS`
 *   per case.
 */
import type { PullCommit, PullFile } from "./repo.js";
import type { SlackBenchmarkExpected } from "./slackReviewBenchmark.js";
import { normalizeSlackBenchmarkPath, slackPatchOldRanges } from "./slackReviewBenchmark.js";

/** Days after the merge whose base-branch commits are read. */
export const SLACK_BENCHMARK_BUG_WINDOW_DAYS = 30;
/** Base-branch commits listed per PR (one forge call). */
export const SLACK_BENCHMARK_MAX_BASE_COMMITS = 100;
/** Fix commits diffed per PR (one forge call each). */
export const SLACK_BENCHMARK_MAX_BUG_COMMITS = 5;
/** Fix-commit diffs per build, over all PRs. */
export const SLACK_BENCHMARK_MAX_BUG_DIFFS_PER_BUILD = 40;
/** `later-bug` expected findings per case. */
export const SLACK_BENCHMARK_MAX_LATER_BUGS = 10;
/** Files a revert adds an expected finding for. */
export const SLACK_BENCHMARK_MAX_REVERT_FILES = 3;
/** Line distance for the range rule (2). */
export const SLACK_BENCHMARK_BUG_RANGE_TOLERANCE = 1;
/** Lines this far apart or closer form one expected finding. */
const CLUSTER_GAP = 5;

/** Commit messages that look like a bug fix on the base branch. */
export const SLACK_BENCHMARK_BUG_RE =
  /\b(fix(e[sd]|ing)?|hotfix(e[sd]|ing)?|regression|bug(s|fix(es)?)?)\b/i;

export interface SlackBenchmarkMergedPull {
  number: number;
  title: string;
  /** The merge (or squash) commit on the base branch, when the forge reports it. */
  mergeCommitSha?: string;
  /** SHAs of the PR's own commits. */
  commits: readonly string[];
}

function subjectOf(message: string): string {
  return (message.split("\n")[0] ?? "").trim();
}

function shaMatches(short: string, full: string): boolean {
  const a = short.toLowerCase();
  const b = full.toLowerCase();
  return a.length >= 7 && b.length >= 7 && (b.startsWith(a) || a.startsWith(b));
}

const PR_SUFFIX = /\s*\(#\d+\)\s*$/;

/** Whether `commit` reverts the PR. */
export function isSlackBenchmarkRevertOf(
  commit: Pick<PullCommit, "message">,
  pull: SlackBenchmarkMergedPull,
): boolean {
  const subject = subjectOf(commit.message);
  const quoted = /^revert\s+"(.+)"/i.exec(subject)?.[1];
  if (quoted) {
    const title = pull.title.replace(PR_SUFFIX, "").trim().toLowerCase();
    const inner = quoted.replace(PR_SUFFIX, "").trim().toLowerCase();
    if (title && inner === title) return true;
    if (new RegExp(`#${pull.number}\\b`).test(quoted)) return true;
  }
  const shas = [...(pull.mergeCommitSha ? [pull.mergeCommitSha] : []), ...pull.commits];
  for (const match of commit.message.matchAll(/this reverts commit ([0-9a-f]{7,40})/gi)) {
    if (shas.some((sha) => shaMatches(match[1]!, sha))) return true;
  }
  return false;
}

/** Whether a base-branch commit looks like a bug fix (and isn't a merge or a revert). */
export function isSlackBenchmarkBugFixCommit(
  commit: Pick<PullCommit, "message" | "parents">,
): boolean {
  if ((commit.parents?.length ?? 0) > 1) return false;
  const subject = subjectOf(commit.message);
  if (/^merge\b/i.test(subject) || /^revert\b/i.test(subject)) return false;
  return SLACK_BENCHMARK_BUG_RE.test(commit.message);
}

export interface SlackPatchLine {
  line: number;
  text: string;
}

/** Lines a unified patch added, with their new-file line numbers. */
export function slackPatchAddedLines(patch: string | undefined): SlackPatchLine[] {
  return patchLines(patch, "+");
}

/** Lines a unified patch removed, with their old-file line numbers. */
export function slackPatchRemovedLines(patch: string | undefined): SlackPatchLine[] {
  return patchLines(patch, "-");
}

function patchLines(patch: string | undefined, sign: "+" | "-"): SlackPatchLine[] {
  if (!patch) return [];
  const out: SlackPatchLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const text of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || text.startsWith("\\")) continue;
    if (text.startsWith("+")) {
      if (sign === "+") out.push({ line: newLine, text: text.slice(1) });
      newLine += 1;
    } else if (text.startsWith("-")) {
      if (sign === "-") out.push({ line: oldLine, text: text.slice(1) });
      oldLine += 1;
    } else {
      oldLine += 1;
      newLine += 1;
    }
  }
  return out;
}

/** Text as the content rule compares it, or undefined when too short to mean anything. */
export function slackBugLineKey(text: string): string | undefined {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length >= 8 && /[A-Za-z0-9]/.test(flat) ? flat : undefined;
}

/** Lines the PR added that a fix commit removed, changed or wrote next to, per path. */
export function slackLaterBugHits(input: {
  prFiles: readonly Pick<PullFile, "path" | "patch">[];
  fixFiles: readonly Pick<PullFile, "path" | "previousPath" | "patch">[];
  tolerance?: number;
}): Array<{ path: string; lines: SlackPatchLine[] }> {
  const tolerance = input.tolerance ?? SLACK_BENCHMARK_BUG_RANGE_TOLERANCE;
  const added = new Map<string, SlackPatchLine[]>();
  for (const file of input.prFiles) {
    const rows = slackPatchAddedLines(file.patch);
    if (rows.length) added.set(normalizeSlackBenchmarkPath(file.path), rows);
  }
  const out: Array<{ path: string; lines: SlackPatchLine[] }> = [];
  for (const file of input.fixFiles) {
    const path = normalizeSlackBenchmarkPath(file.previousPath ?? file.path);
    const prLines = added.get(path);
    if (!prLines) continue;
    const removed = new Set(
      slackPatchRemovedLines(file.patch)
        .map((row) => slackBugLineKey(row.text))
        .filter((row): row is string => Boolean(row)),
    );
    const ranges = slackPatchOldRanges(file.patch);
    const hit = prLines.filter((row) => {
      const key = slackBugLineKey(row.text);
      if (key && removed.has(key)) return true;
      return ranges.some(
        (range) => row.line >= range.start - tolerance && row.line <= range.end + tolerance,
      );
    });
    if (hit.length) {
      const existing = out.find((row) => row.path === path);
      if (existing) existing.lines.push(...hit);
      else out.push({ path, lines: hit });
    }
  }
  return out;
}

/** One later commit on the base branch that reverted the PR or fixed lines it added. */
export interface SlackBenchmarkBugHit {
  sha: string;
  message: string;
  kind: "revert" | "fix";
  /** When the commit was made, where the forge reports it. */
  at?: string;
  /** For fixes: PR-added lines (merged head numbering) the fix touched, per path. */
  files?: Array<{ path: string; lines: SlackPatchLine[] }>;
}

function cluster(lines: number[]): Array<[number, number]> {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const line of sorted) {
    const last = out.at(-1);
    if (last && line - last[1] <= CLUSTER_GAP) last[1] = line;
    else out.push([line, line]);
  }
  return out;
}

function clip(text: string, max: number): string {
  const flat = text.trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * `later-bug` expected findings for a case from its hits. `reviewedFiles` is the case's diff
 * (`baseSha..headSha`); `sameHead` says the case head is the merged head, so the merged line
 * numbers hold as they are. Ids continue after `startId`.
 */
export function slackBenchmarkExpectedFromBugs(input: {
  hits: readonly SlackBenchmarkBugHit[];
  reviewedFiles: readonly Pick<PullFile, "path" | "patch">[];
  sameHead: boolean;
  /** Ids already used in the case (`e1`…). */
  startId?: number;
  max?: number;
}): SlackBenchmarkExpected[] {
  const max = input.max ?? SLACK_BENCHMARK_MAX_LATER_BUGS;
  const reviewed = new Map<string, SlackPatchLine[]>();
  for (const file of input.reviewedFiles) {
    reviewed.set(normalizeSlackBenchmarkPath(file.path), slackPatchAddedLines(file.patch));
  }
  const out: SlackBenchmarkExpected[] = [];
  let next = input.startId ?? 0;
  const push = (row: Omit<SlackBenchmarkExpected, "id">) => {
    if (out.length >= max) return;
    next += 1;
    out.push({ id: `e${next}`, ...row });
  };
  for (const hit of input.hits) {
    const short = hit.sha.slice(0, 7);
    const subject = clip(subjectOf(hit.message), 120);
    if (hit.kind === "revert") {
      const files = [...reviewed.entries()]
        .filter(([, lines]) => lines.length)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, SLACK_BENCHMARK_MAX_REVERT_FILES);
      for (const [path] of files) {
        if (out.some((row) => row.path === path && row.line === undefined)) continue;
        push({
          path,
          note: `Reverted later by ${short}: "${subject}"`,
          source: "later-bug",
          fixedBy: short,
        });
      }
      continue;
    }
    for (const file of hit.files ?? []) {
      const caseLines = reviewed.get(file.path) ?? [];
      const mapped: number[] = [];
      for (const row of file.lines) {
        if (input.sameHead) {
          mapped.push(row.line);
          continue;
        }
        const key = slackBugLineKey(row.text);
        const same = caseLines.filter(
          (item) =>
            (key ? slackBugLineKey(item.text) === key : item.text === row.text) &&
            item.text.trim() !== "",
        );
        if (!same.length) continue;
        const nearest = same.reduce((best, item) =>
          Math.abs(item.line - row.line) < Math.abs(best.line - row.line) ? item : best,
        );
        mapped.push(nearest.line);
      }
      for (const [start, end] of cluster(mapped)) {
        push({
          path: file.path,
          line: end,
          ...(start < end ? { startLine: start } : {}),
          note: `Fixed later on the base branch by ${short}: "${subject}"`,
          source: "later-bug",
          fixedBy: short,
        });
      }
    }
  }
  return out;
}
