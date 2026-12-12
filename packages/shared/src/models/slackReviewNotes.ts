/**
 * Repo notes learned from dismissals, promoting them into the repo's REVIEW.md, and dismissals and
 * fixes found on the PR itself. Re-exported from `./slackReviewer.ts`.
 */
import type { ParsedPullUrl } from "../ci.js";
import { wrapUntrusted } from "../untrusted.js";
import type { PullComment } from "./repo.js";
import type { SlackReviewSeverity } from "./slackReviewerConfig.js";
import {
  isLocusReviewComment,
  slackFindingSimilarity,
  type SlackPriorFinding,
} from "./slackReviewPrompt.js";
import { reviewPlural } from "./slackReviewFormat.js";
import { parseSlackDismissRequest, SLACK_DISMISS_WORDS } from "./slackReviewRequests.js";

export type SlackDismissReason = "false-positive" | "by-design" | "wont-fix";

/** Why a reply dismissed a finding, for the repo notes. */
export function slackDismissReason(text: string | undefined): SlackDismissReason {
  if (/false[- ]positive|not (?:an? )?(?:issue|bug|problem)|wrong|incorrect/i.test(text ?? "")) {
    return "false-positive";
  }
  if (/by design|intended|on purpose|deliberate/i.test(text ?? "")) return "by-design";
  return "wont-fix";
}

/** A dismissed finding remembered for the whole repo, so later PRs aren't held to it either. */
export interface SlackRepoNote {
  path: string;
  severity: SlackReviewSeverity;
  body: string;
  reason: SlackDismissReason;
  /** `owner/repo#n` it was dismissed on. */
  pr: string;
  at: string;
}

/** Notes kept per repo, newest last. */
export const SLACK_REPO_NOTES_MAX = 40;
/** Notes sent with one review. */
export const SLACK_REPO_NOTES_SENT = 15;

/** `owner/repo` key for repo notes, lower case. */
export function slackRepoNotesKey(pr: Pick<ParsedPullUrl, "host" | "owner" | "repo">): string {
  return `${pr.host.toLowerCase()}/${pr.owner.toLowerCase()}/${pr.repo.toLowerCase()}`;
}

/** Add notes, dropping near-duplicates of ones already kept, and keep the newest `SLACK_REPO_NOTES_MAX`. */
export function mergeSlackRepoNotes(
  current: SlackRepoNote[] | undefined,
  added: SlackRepoNote[],
): SlackRepoNote[] {
  const out = [...(current ?? [])];
  for (const note of added) {
    const dup = out.findIndex(
      (old) =>
        old.path === note.path &&
        (old.body === note.body || slackFindingSimilarity(old.body, note.body) >= 0.8),
    );
    if (dup >= 0) out.splice(dup, 1);
    out.push(note);
  }
  return out.slice(-SLACK_REPO_NOTES_MAX);
}

const REPO_NOTE_REASON: Record<SlackDismissReason, string> = {
  "false-positive": "false positive",
  "by-design": "by design",
  "wont-fix": "won't fix",
};

/**
 * Findings the team dismissed on earlier PRs in this repo, newest first and those in files this PR
 * touches first. Fenced: they quote code. "" when there are none.
 */
export function buildSlackReviewRepoNotes(
  notes: SlackRepoNote[] | undefined,
  changedPaths: string[] = [],
): string {
  if (!notes?.length) return "";
  const touched = new Set(changedPaths);
  const picked = [...notes]
    .reverse()
    .sort((a, b) => Number(touched.has(b.path)) - Number(touched.has(a.path)))
    .slice(0, SLACK_REPO_NOTES_SENT);
  return [
    "On earlier PRs in this repo the team dismissed these findings. Treat them as the team's conventions: don't raise the same concern again, here or in other files, unless this change makes it a real bug.",
    wrapUntrusted({
      kind: "pr-text",
      source: "repo-notes",
      text: picked
        .map(
          (row) =>
            `- (${REPO_NOTE_REASON[row.reason]}, ${row.pr}) [${row.severity}] ${row.path}: ${row.body}`,
        )
        .join("\n"),
    }),
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Promoting learned dismissals into the repo's REVIEW.md

/** The file a proposal writes. The reviewer already reads it from the base branch as a guideline. */
export const SLACK_REVIEW_CONVENTIONS_PATH = "REVIEW.md";
export const SLACK_REVIEW_CONVENTIONS_HEADING = "## Conventions learned from review dismissals";
export const SLACK_REVIEW_CONVENTIONS_TITLE = "Add review conventions learned from dismissals";
/** Forges whose API can create a branch, commit a file and open a PR for a proposal. */
export const SLACK_REVIEW_PROPOSE_FORGES: readonly string[] = [
  "github",
  "gitlab",
  "bitbucket",
  "gitea",
  "forgejo",
  "azuredevops",
];
const CONVENTION_TEXT_MAX = 200;

/** Whether a forge kind can take a REVIEW.md proposal. */
export function slackReviewProposeSupported(kind: string | undefined): boolean {
  return Boolean(kind && SLACK_REVIEW_PROPOSE_FORGES.includes(kind));
}

/** `host/owner/repo` (a `slackRepoNotesKey`) → its parts. GitLab owners may hold subgroups. */
export function parseSlackRepoNotesKey(
  key: string,
): { host: string; owner: string; repo: string; repoUrl: string } | undefined {
  const parts = key
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .split("/");
  if (parts.length < 3 || parts.some((row) => !row)) return undefined;
  const host = parts[0]!;
  const repo = parts.at(-1)!;
  const owner = parts.slice(1, -1).join("/");
  if (host.toLowerCase() === "dev.azure.com" && parts.length === 4) {
    // Azure DevOps keys are `dev.azure.com/<org>/<project>/<repo>`; the repo URL has `_git`.
    return {
      host,
      owner,
      repo,
      repoUrl: `https://${host}/${parts[1]}/${parts[2]}/_git/${repo}`,
    };
  }
  return { host, owner, repo, repoUrl: `https://${host}/${owner}/${repo}` };
}

/** One finding as a rule-like bullet: deterministic, from the note's path, reason and text. */
export function slackReviewConventionLine(note: SlackRepoNote): string {
  let text = note.body.replace(/\s+/g, " ").trim();
  // The first sentence carries the claim; the rest is usually the model's reasoning.
  const sentence = /^(.{20,}?[.!?])(?:\s|$)/.exec(text);
  if (sentence) text = sentence[1]!;
  if (text.length > CONVENTION_TEXT_MAX) {
    text = `${text.slice(0, CONVENTION_TEXT_MAX - 1).trimEnd()}…`;
  }
  text = text.replace(/[.!?]+$/, "").replace(/"/g, "'");
  const where = `\`${note.path.replace(/`/g, "")}\``;
  const rule =
    note.reason === "false-positive"
      ? `don't flag "${text}". It was a false positive`
      : note.reason === "by-design"
        ? `don't flag "${text}". This is intended`
        : `don't raise "${text}" again. The team accepted it`;
  return `- ${where}: ${rule} (${note.pr}).`;
}

/**
 * REVIEW.md with a "Conventions learned from review dismissals" section holding one bullet per
 * note. Existing text is kept; an existing section of that name gets the new bullets added (sorted,
 * once each), so running it again with the same notes changes nothing.
 */
export function buildSlackReviewConventions(
  notes: SlackRepoNote[],
  existing: string | undefined,
): string {
  const current = (existing ?? "").replace(/\r\n/g, "\n");
  const lines = current.split("\n");
  const start = lines.findIndex((line) => line.trim() === SLACK_REVIEW_CONVENTIONS_HEADING);
  let end = lines.length;
  if (start >= 0) {
    const next = lines.findIndex((line, i) => i > start && /^#{1,2}\s/.test(line));
    if (next >= 0) end = next;
  }
  const kept = start >= 0 ? lines.slice(start + 1, end).filter((line) => /^- /.test(line)) : [];
  const bullets = [...new Set([...kept, ...notes.map(slackReviewConventionLine)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const section = [
    SLACK_REVIEW_CONVENTIONS_HEADING,
    "",
    "Findings the team dismissed on earlier pull requests. Reviewers (people and bots) should not raise these again unless a change makes them a real bug.",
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

/** `locus/review-conventions-2026-11-22`, with `-2`, `-3`… when that branch is taken. */
export function slackReviewConventionsBranch(date: Date, taken: Iterable<string> = []): string {
  const used = new Set(taken);
  const base = `locus/review-conventions-${date.toISOString().slice(0, 10)}`;
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** PR description for a REVIEW.md proposal. */
export function slackReviewConventionsBody(count: number, repo: string, misses = 0): string {
  const what = [
    count
      ? `${reviewPlural(count, "convention")}, one per finding the team dismissed in Locus PR reviews of ${repo} (false positive, by design or won't fix)`
      : "",
    misses
      ? `${reviewPlural(misses, "rule")} from points people raised on ${repo} PRs that the Locus review missed`
      : "",
  ]
    .filter(Boolean)
    .join(", and ");
  return [
    `Adds ${what} to \`${SLACK_REVIEW_CONVENTIONS_PATH}\`.`,
    "",
    `The Locus reviewer reads \`${SLACK_REVIEW_CONVENTIONS_PATH}\` from the base branch as repo guidelines, so once this merges the rules apply to every review, and to anyone else who reads the file. Edit or drop any bullet before merging.`,
    "",
    "After it merges, use **Forget all** for this repo in Locus Settings → Reviewers → Remembered dismissals (and Missed by reviews), so the same notes aren't sent twice.",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Dismissals and fixes on the PR itself

/**
 * Findings dismissed by comments on the PR posted after `since`: "won't fix #2" anywhere, or a
 * reply with a dismiss word on the line of one of `findings` (an answer to its inline comment).
 * This reviewer's own comments never count. Returns 1-based ids into `findings`, the reason text
 * for each, and the newest comment time seen.
 */
export function slackForgeDismissals(
  comments: PullComment[] | undefined,
  findings: SlackPriorFinding[],
  since: string | undefined,
): { ids: number[]; reasons: Record<number, string>; newest?: string } {
  const after = since ? Date.parse(since) : 0;
  const ids = new Set<number>();
  const reasons: Record<number, string> = {};
  let newest: string | undefined;
  for (const row of comments ?? []) {
    const at = Date.parse(row.createdAt);
    if (!Number.isFinite(at) || at <= after) continue;
    if (!newest || at > Date.parse(newest)) newest = row.createdAt;
    if (isLocusReviewComment(row.body)) continue;
    const request = parseSlackDismissRequest(row.body);
    let picked: number[] = [];
    if (request) {
      picked = "all" in request ? findings.map((_, i) => i + 1) : request.ids;
    } else if (row.path && SLACK_DISMISS_WORDS.test(row.body)) {
      // A reply in an inline thread carries the commented path and line.
      picked = findings.flatMap((finding, i) =>
        finding.path === row.path && (!row.line || finding.line === row.line) ? [i + 1] : [],
      );
    }
    for (const id of picked) {
      if (id < 1 || id > findings.length) continue;
      ids.add(id);
      reasons[id] = row.body;
    }
  }
  return { ids: [...ids].sort((a, b) => a - b), reasons, ...(newest ? { newest } : {}) };
}

/**
 * Picks this reviewer's inline comment threads that belong to `findings` (the ones a follow-up
 * marked resolved), for `ForgeClient.resolveReviewThreads`.
 */
export function slackResolvedThreadPicker(
  findings: SlackPriorFinding[],
): (thread: { path?: string; line?: number; body: string }) => boolean {
  return (thread) => {
    if (!isLocusReviewComment(thread.body)) return false;
    const text =
      thread.body.replace(/^\*\*(?:#\d+ · )?\w+(?: · [a-z ]+)*\*\*: /, "").split("\n\n")[0] ?? "";
    return findings.some((finding) => {
      if (thread.path && thread.path !== finding.path) return false;
      const head = finding.body.replace(/…$/, "").slice(0, 80);
      return text.startsWith(head) || slackFindingSimilarity(text, finding.body) >= 0.8;
    });
  };
}
