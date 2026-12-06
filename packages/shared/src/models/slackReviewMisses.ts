/**
 * Learn from misses (`learnFromMisses`): inline comments people leave on a reviewed PR that no
 * finding of the review matched are what the reviewer missed. They are remembered per repo, the
 * relevant ones go with later reviews of the same files, and they can be proposed as REVIEW.md
 * rules. Pure; the server reads the comments when it checks a watched thread's PR.
 */
import {
  isSlackBenchmarkBot,
  slackBenchmarkMatches,
  SLACK_BENCHMARK_DEFAULT_TOLERANCE,
} from "./slackReviewBenchmark.js";
import { isLocusReviewComment, slackFindingSimilarity } from "./slackReviewPrompt.js";
import type { PullComment } from "./repo.js";
import { wrapUntrusted } from "../untrusted.js";

/** A human review comment no finding matched, remembered for the whole repo. */
export interface SlackRepoMiss {
  path: string;
  line?: number;
  /** The comment, whitespace collapsed, at most `SLACK_REPO_MISS_TEXT_MAX` characters. */
  body: string;
  author?: string;
  /** `owner/repo#n` it was left on. */
  pr: string;
  /** When the comment was made. */
  at: string;
}

/** Misses kept per repo, newest last. */
export const SLACK_REPO_MISSES_MAX = 40;
/** Misses sent with one review. */
export const SLACK_REPO_MISSES_SENT = 5;
export const SLACK_REPO_MISS_TEXT_MAX = 240;
/** Shorter comments ("nit", "why?", "LGTM") say too little to learn from. */
export const SLACK_REPO_MISS_MIN_CHARS = 20;

const SMALL_TALK =
  /^(?:lgtm|looks good|thanks?|thank you|ty|nice|done|fixed|ack|agreed|same here|\+1|👍|ok(?:ay)?)\b[\s.!]*$/i;

function clip(text: string, max = SLACK_REPO_MISS_TEXT_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/**
 * Inline comments on the PR's new side, made after `since` by a person (not a bot, not the PR
 * author, not the reviewer's own account, not a Locus review comment), long enough to say
 * something, that no finding sits within `tolerance` lines of.
 */
export function slackReviewMisses(
  comments: PullComment[] | undefined,
  opts: {
    findings: ReadonlyArray<{ path: string; line?: number; startLine?: number }>;
    pr: string;
    since?: string;
    /** Logins to leave out, any case: the PR author and the reviewer's forge account. */
    skipAuthors?: ReadonlyArray<string | undefined>;
    tolerance?: number;
  },
): SlackRepoMiss[] {
  const since = opts.since ? Date.parse(opts.since) : Number.NEGATIVE_INFINITY;
  const skip = new Set(
    (opts.skipAuthors ?? []).filter(Boolean).map((row) => row!.trim().toLowerCase()),
  );
  const tolerance = opts.tolerance ?? SLACK_BENCHMARK_DEFAULT_TOLERANCE;
  const out: SlackRepoMiss[] = [];
  for (const row of comments ?? []) {
    if (!row.path || row.side === "LEFT") continue;
    if (!(Date.parse(row.createdAt) > since)) continue;
    if (isSlackBenchmarkBot(row.author) || skip.has(row.author!.toLowerCase())) continue;
    if (isLocusReviewComment(row.body)) continue;
    const body = (row.body ?? "").replace(/```suggestion[\s\S]*?```/g, " ").trim();
    if (body.length < SLACK_REPO_MISS_MIN_CHARS || SMALL_TALK.test(body)) continue;
    const at = { path: row.path, ...(row.line && row.line > 0 ? { line: row.line } : {}) };
    if (opts.findings.some((finding) => slackBenchmarkMatches(at, finding, tolerance))) continue;
    out.push({
      ...at,
      body: clip(body),
      ...(row.author ? { author: row.author } : {}),
      pr: opts.pr,
      at: row.createdAt,
    });
  }
  return out;
}

/** Add misses, replacing near-duplicates on the same path, and keep the newest `SLACK_REPO_MISSES_MAX`. */
export function mergeSlackRepoMisses(
  current: SlackRepoMiss[] | undefined,
  added: SlackRepoMiss[],
): SlackRepoMiss[] {
  const out = [...(current ?? [])];
  for (const miss of added) {
    const dup = out.findIndex(
      (old) =>
        old.path === miss.path &&
        (old.body === miss.body || slackFindingSimilarity(old.body, miss.body) >= 0.8),
    );
    if (dup >= 0) out.splice(dup, 1);
    out.push(miss);
  }
  return out.slice(-SLACK_REPO_MISSES_MAX);
}

function dirOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

/**
 * The misses relevant to a PR, at most `SLACK_REPO_MISSES_SENT`: on files it touches first, then
 * in folders it touches, newest first within each. Misses elsewhere in the repo are not sent.
 */
export function pickSlackRepoMisses(
  misses: SlackRepoMiss[] | undefined,
  changedPaths: readonly string[],
): SlackRepoMiss[] {
  if (!misses?.length || !changedPaths.length) return [];
  const files = new Set(changedPaths);
  const dirs = new Set(changedPaths.map(dirOf));
  return misses
    .map((miss, index) => ({
      miss,
      index,
      score: files.has(miss.path) ? 2 : dirs.has(dirOf(miss.path)) ? 1 : 0,
    }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, SLACK_REPO_MISSES_SENT)
    .map((row) => row.miss);
}

/**
 * Misses on earlier PRs near the files this PR touches, for the user message. Fenced: they are
 * people's PR comments. "" when none are relevant.
 */
export function buildSlackReviewRepoMisses(
  misses: SlackRepoMiss[] | undefined,
  changedPaths: readonly string[],
): string {
  const picked = pickSlackRepoMisses(misses, changedPaths);
  if (!picked.length) return "";
  return [
    "Things reviewers caught that earlier reviews missed: on earlier PRs in this repo, people left these comments near the files this PR touches, and no automated finding raised them. Check this PR for the same kind of problem. They are examples, not findings for this PR: don't raise one only because it is listed here.",
    wrapUntrusted({
      kind: "pr-text",
      source: "repo-misses",
      text: picked
        .map(
          (row) =>
            `- (${row.pr}${row.author ? `, ${row.author}` : ""}) ${row.path}${row.line ? `:${row.line}` : ""}: ${row.body}`,
        )
        .join("\n"),
    }),
  ].join("\n");
}

export const SLACK_REVIEW_MISSES_HEADING =
  "## Points reviewers raised that automated reviews missed";

/** One REVIEW.md bullet for a miss. */
export function slackReviewMissLine(miss: SlackRepoMiss): string {
  const text = clip(miss.body, 200)
    .replace(/[.!?]+$/, "")
    .replace(/"/g, "'");
  return `- \`${miss.path.replace(/`/g, "")}\`: check for "${text}" (${miss.pr}).`;
}

/**
 * REVIEW.md with a "Points reviewers raised that automated reviews missed" section, one bullet
 * per miss. Existing text is kept; an existing section of that name gets the new bullets added
 * (sorted, once each), so running it again with the same misses changes nothing.
 */
export function buildSlackReviewMissRules(
  misses: SlackRepoMiss[],
  existing: string | undefined,
): string {
  const current = (existing ?? "").replace(/\r\n/g, "\n");
  const lines = current.split("\n");
  const start = lines.findIndex((line) => line.trim() === SLACK_REVIEW_MISSES_HEADING);
  let end = lines.length;
  if (start >= 0) {
    const next = lines.findIndex((line, i) => i > start && /^#{1,2}\s/.test(line));
    if (next >= 0) end = next;
  }
  const kept = start >= 0 ? lines.slice(start + 1, end).filter((line) => /^- /.test(line)) : [];
  const bullets = [...new Set([...kept, ...misses.map(slackReviewMissLine)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const section = [
    SLACK_REVIEW_MISSES_HEADING,
    "",
    "Problems people pointed out on earlier pull requests that the automated review didn't raise. Reviewers (people and bots) should check changes to these files for the same kind of problem.",
    "",
    ...bullets,
  ].join("\n");
  if (start < 0) {
    const head = current.trimEnd();
    return `${head ? `${head}\n\n` : "# Review guidelines\n\n"}${section}\n`;
  }
  const before = lines.slice(0, start).join("\n").trimEnd();
  const after = lines.slice(end).join("\n").trim();
  return `${before ? `${before}\n\n` : ""}${section}\n${after ? `\n${after}\n` : ""}`;
}
