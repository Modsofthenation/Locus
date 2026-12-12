/**
 * Benchmark history and two-commit diffs on Gitea and Forgejo. Review comments come from the
 * PR's reviews (`commit_id` is the commit each was made on, `position` its new-side line,
 * `original_position` an old-side one); commits from the PR's commit list with parents. The
 * compare API (`/compare/{base}...{head}`) names each commit's files but not their diff, so each
 * file is read at both commits and diffed here (`filesFromContents`).
 */
import type { GitForgeAccount, PullComment, PullCommit, PullFile } from "@locus/shared";
import { READ_FILE_MAX_BYTES, type PullReviewHistory } from "./forgeAdapter.js";
import { filesFromContents, oldestFirst, type ContentChange } from "./forgeContentDiff.js";
import { fail, forgeJson, giteaAuthHeaders, type ForgeFetcher } from "./forgeHttp.js";

/** Reviews whose comments are read per PR, and commits listed (one page). */
export const GITEA_HISTORY_REVIEWS = 20;
export const GITEA_HISTORY_COMMITS = 50;

type GiteaCommit = {
  sha?: string;
  created?: string;
  commit?: { message?: string; author?: { name?: string; date?: string } };
  parents?: Array<{ sha?: string }>;
  files?: Array<{ filename?: string; status?: string }>;
};

type GiteaReviewComment = {
  id?: number;
  body?: string;
  user?: { login?: string };
  path?: string;
  commit_id?: string;
  position?: number;
  original_position?: number;
  created_at?: string;
  html_url?: string;
};

function giteaJson<T>(fetchFn: ForgeFetcher, account: GitForgeAccount, path: string) {
  return forgeJson<T>(fetchFn, account, path, {}, giteaAuthHeaders);
}

function giteaCommits(rows: readonly GiteaCommit[]): PullCommit[] {
  return rows.flatMap((row) => {
    if (!row.sha) return [];
    const parents = (row.parents ?? []).flatMap((p) => (p.sha ? [p.sha] : []));
    const at = row.commit?.author?.date ?? row.created;
    return [
      {
        sha: row.sha,
        message: row.commit?.message ?? "",
        ...(row.commit?.author?.name ? { author: row.commit.author.name } : {}),
        ...(at ? { createdAt: at } : {}),
        ...(parents.length ? { parents } : {}),
      },
    ];
  });
}

/** One review's comments as inline `PullComment`s pinned to the commit they were made on. */
export function giteaReviewComments(rows: readonly GiteaReviewComment[]): PullComment[] {
  return rows.flatMap((row) => {
    const body = row.body ?? "";
    if (!row.id || !row.path || !body.trim()) return [];
    const right = row.position && row.position > 0 ? row.position : undefined;
    const left =
      row.original_position && row.original_position > 0 ? row.original_position : undefined;
    const line = right ?? left;
    return [
      {
        id: String(row.id),
        body,
        author: row.user?.login,
        path: row.path,
        ...(line ? { line, originalLine: line, side: right ? "RIGHT" : "LEFT" } : {}),
        createdAt: row.created_at ?? "",
        ...(row.commit_id ? { commitId: row.commit_id } : {}),
        ...(row.html_url ? { url: row.html_url } : {}),
      } satisfies PullComment,
    ];
  });
}

export async function giteaReviewHistory(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  number: number,
): Promise<PullReviewHistory> {
  const root = `/repos/${owner}/${repo}/pulls/${number}`;
  const pr = await giteaJson<{ title?: string; user?: { login?: string } }>(fetchFn, account, root);
  if (!pr.ok) throw fail({ status: pr.status } as Response, pr.text);
  const [reviews, commits] = await Promise.all([
    giteaJson<Array<{ id?: number; comments_count?: number }>>(
      fetchFn,
      account,
      `${root}/reviews?limit=50`,
    ),
    giteaJson<GiteaCommit[]>(fetchFn, account, `${root}/commits?limit=${GITEA_HISTORY_COMMITS}`),
  ]);
  if (!reviews.ok) throw fail({ status: reviews.status } as Response, reviews.text);
  if (!commits.ok) throw fail({ status: commits.status } as Response, commits.text);
  const withComments = (Array.isArray(reviews.json) ? reviews.json : [])
    .filter((row) => row.id && (row.comments_count ?? 1) > 0)
    .slice(0, GITEA_HISTORY_REVIEWS);
  const comments: PullComment[] = [];
  for (const review of withComments) {
    const res = await giteaJson<GiteaReviewComment[]>(
      fetchFn,
      account,
      `${root}/reviews/${review.id}/comments`,
    );
    if (res.ok && Array.isArray(res.json)) comments.push(...giteaReviewComments(res.json));
  }
  return {
    ...(pr.json.title ? { title: pr.json.title } : {}),
    ...(pr.json.user?.login ? { author: pr.json.user.login } : {}),
    comments,
    commits: oldestFirst(giteaCommits(Array.isArray(commits.json) ? commits.json : [])),
  };
}

async function readGiteaFile(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<string | undefined> {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const { ok, json } = await giteaJson<{
    type?: string;
    encoding?: string;
    content?: string;
    size?: number;
  }>(
    fetchFn,
    account,
    `/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`,
  );
  if (!ok || json.type !== "file" || typeof json.content !== "string") return undefined;
  if ((json.size ?? 0) > READ_FILE_MAX_BYTES) return undefined;
  if (json.encoding && json.encoding !== "base64") return json.content;
  return Buffer.from(json.content, "base64").toString("utf8");
}

/**
 * Files changed from `base` to `head`, when `base` is an ancestor of `head` (one of the listed
 * commits has it as a parent). Undefined otherwise, or when the server's compare API doesn't
 * list each commit's files (older Gitea / Forgejo).
 */
export async function compareGiteaCommits(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  base: string,
  head: string,
): Promise<PullFile[] | undefined> {
  if (!base || !head || base === head) return undefined;
  const { ok, json } = await giteaJson<{ commits?: GiteaCommit[] }>(
    fetchFn,
    account,
    `/repos/${owner}/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
  );
  const commits = ok && Array.isArray(json.commits) ? json.commits : [];
  if (!commits.length) return undefined;
  const lower = base.toLowerCase();
  if (!commits.some((row) => (row.parents ?? []).some((p) => p.sha?.toLowerCase() === lower))) {
    return undefined;
  }
  if (commits.some((row) => !Array.isArray(row.files))) return undefined;
  const ordered = oldestFirst(giteaCommits(commits)).map((row) =>
    commits.find((c) => c.sha === row.sha)!,
  );
  const seen = new Map<string, { first: string; last: string }>();
  for (const commit of ordered) {
    for (const file of commit.files ?? []) {
      if (!file.filename) continue;
      const status = (file.status ?? "modified").toLowerCase();
      const row = seen.get(file.filename);
      if (row) row.last = status;
      else seen.set(file.filename, { first: status, last: status });
    }
  }
  const changes: ContentChange[] = [...seen]
    // Added and removed again within the range: no change.
    .filter(([, row]) => !(/add/.test(row.first) && /remov|delet/.test(row.last)))
    .map(([path, row]) => ({
      path,
      status: /add/.test(row.first)
        ? "added"
        : /remov|delet/.test(row.last)
          ? "removed"
          : "modified",
    }));
  return filesFromContents(changes, (path, side) =>
    readGiteaFile(fetchFn, account, owner, repo, path, side === "base" ? base : head),
  );
}
