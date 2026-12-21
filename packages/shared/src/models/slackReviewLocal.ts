/**
 * Review before the PR: a reviewer's dry run on a local branch (`POST …/local-review`, `locus
 * review`). The request, the repo and remote parsing, a unified diff split into the forge's
 * per-file shape, the per-branch record whose dismissals carry over to the branch's PR, the
 * `--fail-on` gate and the terminal list. See docs/slack-pr-reviewer/when-it-reviews.md#review-before-the-pr.
 */
import type { ParsedPullUrl } from "../ci.js";
import type { PullFile } from "./repo.js";
import { SLACK_REVIEW_SEVERITIES, type SlackReviewSeverity } from "./slackReviewerConfig.js";
import type { SlackPriorFinding } from "./slackReviewPrompt.js";
import type { SlackReviewComment } from "./slackReviewResult.js";
import { slackFindingTags, slackFindingWhere } from "./slackReviewFormat.js";

/** A local review request (`POST /api/slack/reviewers/:id/local-review`), parsed. */
export interface SlackLocalReviewRequest {
  /** `host/owner/repo`, so the repo's settings, REVIEW.md, dismissals and rules apply. */
  repo: string;
  /** Ref or SHA the branch is compared with (normally the merge-base). */
  base: string;
  /** Head commit on the forge. Without `diff` it must be pushed. */
  head?: string;
  /** Unified diff (`git diff`) to review instead of reading one from the forge. */
  diff?: string;
  /** Local branch name: keys the record whose dismissals carry over to the branch's PR. */
  branch?: string;
  /** Branch the PR will target, for base-branch filters and the repo file (default `base`). */
  baseBranch?: string;
  title?: string;
  description?: string;
}

/** A diff larger than this is refused; the reviewer would cut it to its budget anyway. */
export const SLACK_LOCAL_DIFF_MAX = 2_000_000;
/** Local branch records kept per reviewer, newest last. */
export const SLACK_LOCAL_BRANCHES_MAX = 200;
/** A local branch record (and its dismissals) is dropped this long after its last change. */
export const SLACK_LOCAL_BRANCH_KEEP_DAYS = 90;
/** Dismissed findings kept per branch. */
export const SLACK_LOCAL_DISMISSED_MAX = 100;

const GIT_REF = /^[\w./@^~{}-]{1,200}$/;

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const out = value.trim();
  return out ? out.slice(0, max) : undefined;
}

/** `host/owner/repo` (owner may hold a GitLab group path) as a repo, or undefined. */
export function parseSlackRepoSlug(
  raw: string,
): Pick<ParsedPullUrl, "host" | "owner" | "repo"> | undefined {
  const parts = raw
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  if (parts.length < 3 || !parts[0]!.includes(".") || /\s/.test(parts.join(""))) return undefined;
  return { host: parts[0]!, owner: parts.slice(1, -1).join("/"), repo: parts.at(-1)! };
}

/**
 * A git remote URL as `host/owner/repo`: `https://github.com/acme/api.git`,
 * `git@github.com:acme/api.git`, `ssh://git@gitlab.com:2222/group/sub/api`. Undefined for a
 * local path or anything else.
 */
export function slackRepoFromRemote(remote: string): string | undefined {
  const raw = remote.trim();
  let host = "";
  let path = "";
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(raw);
  if (/^[a-z+]+:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.protocol === "file:") return undefined;
      host = url.hostname;
      path = url.pathname;
    } catch {
      return undefined;
    }
  } else if (scp) {
    host = scp[1]!;
    path = scp[2]!;
  } else {
    return undefined;
  }
  // Azure DevOps over SSH puts a `v3/` before the org.
  const parts = path
    .replace(/\.git\/?$/, "")
    .split("/")
    .filter(Boolean)
    .filter((part, i) => !(i === 0 && part === "v3" && host.includes("azure")));
  const slug = [host.toLowerCase(), ...parts].join("/");
  return parseSlackRepoSlug(slug) ? slug : undefined;
}

/** Validate a request body. Throws an Error with a message fit for a 400. */
export function parseSlackLocalReviewRequest(raw: unknown): SlackLocalReviewRequest {
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const repo = text(body.repo, 300);
  if (!repo || !parseSlackRepoSlug(repo)) throw new Error("repo must be host/owner/repo");
  const base = text(body.base, 200);
  if (!base || !GIT_REF.test(base)) throw new Error("base must be a ref or SHA");
  const head = text(body.head, 200);
  if (head && !GIT_REF.test(head)) throw new Error("head must be a ref or SHA");
  const diff = typeof body.diff === "string" && body.diff.trim() ? body.diff : undefined;
  if (diff && diff.length > SLACK_LOCAL_DIFF_MAX)
    throw new Error(`diff is larger than ${SLACK_LOCAL_DIFF_MAX} characters`);
  if (!head && !diff) throw new Error("Send head (a pushed commit) or diff");
  const branch = text(body.branch, 200);
  if (branch && !GIT_REF.test(branch)) throw new Error("branch must be a branch name");
  const baseBranch = text(body.baseBranch, 200);
  if (baseBranch && !GIT_REF.test(baseBranch)) throw new Error("baseBranch must be a branch name");
  const title = text(body.title, 300);
  const description = text(body.description, 20_000);
  return {
    repo: repo.replace(/^https?:\/\//, "").replace(/\.git$/, ""),
    base,
    ...(head ? { head } : {}),
    ...(diff ? { diff } : {}),
    ...(branch ? { branch } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
  };
}

/**
 * The repo as the pipeline's PR shape: number 0, since there is no PR yet. Throws on a bad slug.
 */
export function slackLocalReviewPull(repo: string): ParsedPullUrl {
  const slug = parseSlackRepoSlug(repo);
  if (!slug) throw new Error("repo must be host/owner/repo");
  return { ...slug, number: 0, repoUrl: `https://${slug.host}/${slug.owner}/${slug.repo}` };
}

/** `owner/repo@branch (local)` for runs and lists. */
export function slackLocalReviewLabel(
  pr: Pick<ParsedPullUrl, "owner" | "repo">,
  branch: string | undefined,
): string {
  return `${pr.owner}/${pr.repo}@${branch || "local"} (local)`;
}

/** Key of a local branch record: `host/owner/repo` lower case, `#`, the branch as given. */
export function slackLocalBranchKey(
  pr: Pick<ParsedPullUrl, "host" | "owner" | "repo">,
  branch: string,
): string {
  return `${pr.host.toLowerCase()}/${pr.owner.toLowerCase()}/${pr.repo.toLowerCase()}#${branch.replace(/^refs\/heads\//, "")}`;
}

function unquote(path: string): string {
  const raw = path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
  return raw.replace(/^[ab]\//, "");
}

/**
 * A unified diff (`git diff`, with or without `diff --git` headers) split per file in the shape
 * the forge's PR files take: the path, the status, and the hunks from the first `@@` on. Binary
 * files keep no patch.
 */
export function slackLocalDiffFiles(diff: string): PullFile[] {
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  const files: PullFile[] = [];
  let current: (PullFile & { body: string[]; header: boolean }) | undefined;
  const flush = () => {
    if (!current) return;
    const { body, header: _header, ...file } = current;
    while (body.length && body.at(-1) === "") body.pop();
    files.push(body.length ? { ...file, patch: body.join("\n") } : file);
    current = undefined;
  };
  for (const [i, line] of lines.entries()) {
    const git = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line);
    if (git) {
      flush();
      current = { path: git[2]!, status: "modified", body: [], header: true };
      if (git[1] !== git[2]) current.previousPath = git[1]!;
      continue;
    }
    // A `---` line is a file header in a header, or when `+++` follows (a diff without
    // `diff --git` lines); in a hunk it is a removed line that starts with `--`.
    if (line.startsWith("--- ") && (current?.header || lines[i + 1]?.startsWith("+++ "))) {
      if (!current?.header) {
        flush();
        current = { path: "", status: "modified", body: [], header: true };
      }
      const from = unquote(line.slice(4).split("\t")[0]!.trim());
      if (from === "/dev/null") current.status = "added";
      else if (!current.path) current.path = from;
      continue;
    }
    if (line.startsWith("+++ ") && current?.header) {
      const to = unquote(line.slice(4).split("\t")[0]!.trim());
      if (to === "/dev/null") current.status = "removed";
      else current.path = to;
      continue;
    }
    if (!current) continue;
    if (current.header) {
      if (line.startsWith("new file mode")) current.status = "added";
      else if (line.startsWith("deleted file mode")) current.status = "removed";
      else if (line.startsWith("rename from ")) current.previousPath = line.slice(12);
      else if (line.startsWith("rename to ")) {
        current.path = line.slice(10);
        current.status = "renamed";
      }
      if (!line.startsWith("@@")) continue;
      current.header = false;
      if (current.previousPath && current.status === "modified") current.status = "renamed";
    }
    current.body.push(line);
  }
  flush();
  return files.filter((row) => row.path);
}

/** Whether two file lists hold the same paths with the same hunks (a commit matches a diff). */
export function slackLocalSameFiles(a: PullFile[], b: PullFile[]): boolean {
  if (a.length !== b.length) return false;
  const norm = (patch: string | undefined) => (patch ?? "").replace(/\s+$/g, "");
  const byPath = new Map(a.map((row) => [row.path, norm(row.patch)]));
  return b.every((row) => byPath.get(row.path) === norm(row.patch));
}

/** What a reviewer remembers about one local branch: its last local review and dismissals. */
export interface SlackLocalBranchRecord {
  /** Last change: a review or a dismissal. */
  at: string;
  base: string;
  head?: string;
  /** Last local review's findings, numbered as it returned them, for `dismiss <n>`. */
  findings: SlackPriorFinding[];
  /** Dismissed in a local review: treated as already dismissed on the branch's PR. */
  dismissed?: SlackPriorFinding[];
}

/** Drop records older than `SLACK_LOCAL_BRANCH_KEEP_DAYS` and all but the newest `SLACK_LOCAL_BRANCHES_MAX`. */
export function pruneSlackLocalBranches(
  records: Record<string, SlackLocalBranchRecord> | undefined,
  now: number,
): Record<string, SlackLocalBranchRecord> {
  const cutoff = now - SLACK_LOCAL_BRANCH_KEEP_DAYS * 24 * 60 * 60 * 1000;
  const kept = Object.entries(records ?? {})
    .filter(([, row]) => Date.parse(row.at) >= cutoff)
    .sort(([, a], [, b]) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-SLACK_LOCAL_BRANCHES_MAX);
  return Object.fromEntries(kept);
}

/**
 * Findings dismissed in local reviews of the PR's head branch, still within the keep window. The
 * pipeline adds them to the PR's own dismissals, so they are matched with the same fingerprint
 * (`matchesDismissedFinding`: path with line, anchor or similar text).
 */
export function slackLocalBranchDismissed(
  records: Record<string, SlackLocalBranchRecord> | undefined,
  pr: Pick<ParsedPullUrl, "host" | "owner" | "repo">,
  headRef: string | undefined,
  now: number,
): SlackPriorFinding[] {
  if (!records || !headRef) return [];
  const row = records[slackLocalBranchKey(pr, headRef)];
  if (!row?.dismissed?.length) return [];
  const cutoff = now - SLACK_LOCAL_BRANCH_KEEP_DAYS * 24 * 60 * 60 * 1000;
  return Date.parse(row.at) >= cutoff ? row.dismissed : [];
}

/** Same finding as one already dismissed: path, line and text, like the Slack command checks. */
function sameFinding(a: SlackPriorFinding, b: SlackPriorFinding): boolean {
  return a.path === b.path && a.line === b.line && a.body === b.body;
}

/**
 * Dismiss findings `ids` (1-based, as the local review numbered them; `"all"` for every one) of a
 * branch record. Returns the findings newly dismissed, with their numbers; the record is changed
 * in place.
 */
export function dismissSlackLocalFindings(
  record: SlackLocalBranchRecord,
  ids: number[] | "all",
  now: number,
): Array<SlackPriorFinding & { id: number }> {
  const picked =
    ids === "all"
      ? record.findings.map((row, i) => ({ ...row, id: i + 1 }))
      : ids.flatMap((id) => (record.findings[id - 1] ? [{ ...record.findings[id - 1]!, id }] : []));
  const dismissed = record.dismissed ?? [];
  const added = picked.filter((row) => !dismissed.some((old) => sameFinding(old, row)));
  for (const { id: _id, ...row } of added) dismissed.push(row);
  record.dismissed = dismissed.slice(-SLACK_LOCAL_DISMISSED_MAX);
  record.at = new Date(now).toISOString();
  return added;
}

/** `--fail-on` levels: a finding at this severity or worse fails the command. `none` never does. */
export type SlackLocalFailOn = SlackReviewSeverity | "none";

/** Default `--fail-on`: blocker and major findings exit 1. */
export const SLACK_LOCAL_FAIL_ON_DEFAULT: SlackLocalFailOn = "major";

export function parseSlackLocalFailOn(raw: string | undefined): SlackLocalFailOn | undefined {
  if (raw === undefined) return SLACK_LOCAL_FAIL_ON_DEFAULT;
  const value = raw.trim().toLowerCase();
  if (value === "none" || value === "never") return "none";
  return (SLACK_REVIEW_SEVERITIES as readonly string[]).includes(value)
    ? (value as SlackReviewSeverity)
    : undefined;
}

/** Whether any finding is at `failOn` or worse. */
export function slackLocalReviewFails(
  findings: Array<Pick<SlackReviewComment, "severity">> | undefined,
  failOn: SlackLocalFailOn,
): boolean {
  if (failOn === "none" || !findings?.length) return false;
  const limit = SLACK_REVIEW_SEVERITIES.indexOf(failOn);
  return findings.some((row) => SLACK_REVIEW_SEVERITIES.indexOf(row.severity) <= limit);
}

/** Findings as plain text lines, like the Slack list: `#1 major · security  src/a.ts:12  body`. */
export function formatSlackLocalFindings(findings: SlackReviewComment[] | undefined): string[] {
  if (!findings?.length) return ["No findings."];
  return findings.flatMap((row, i) => {
    const tags = slackFindingTags(row);
    const head = `#${row.id ?? i + 1} ${row.severity}${tags.length ? ` · ${tags.join(", ")}` : ""}  ${slackFindingWhere(row)}`;
    const body = row.body
      .split("\n")
      .map((line) => `    ${line}`)
      .join("\n");
    return [head, body];
  });
}
