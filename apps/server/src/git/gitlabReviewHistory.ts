import type { GitForgeAccount, PullComment, PullCommit } from "@locus/shared";
import {
  fail,
  forgeJson,
  gitlabAuthHeaders,
  gitlabProject,
  type ForgeFetcher,
} from "./forgeHttp.js";
import type { PullReviewHistory } from "./forgeAdapter.js";

/** Discussions and commits read per merge request (one page each). */
export const GITLAB_REVIEW_HISTORY_PAGE = 100;

type GitlabLine = { new_line?: number | null; old_line?: number | null };

type GitlabPosition = {
  head_sha?: string | null;
  new_path?: string | null;
  old_path?: string | null;
  new_line?: number | null;
  old_line?: number | null;
  line_range?: { start?: GitlabLine | null; end?: GitlabLine | null } | null;
};

type GitlabNote = {
  id?: number;
  type?: string | null;
  body?: string;
  system?: boolean;
  created_at?: string;
  author?: { username?: string };
  position?: GitlabPosition | null;
};

/**
 * One discussion's notes as inline comments. Replies take the first note's position, so they
 * fold into it like replies on GitHub. A comment on a removed line (no `new_line`) is `LEFT`.
 */
export function gitlabDiscussionComments(notes: readonly GitlabNote[]): PullComment[] {
  const first = notes.find((row) => !row.system && row.position);
  const position = first?.position;
  const path = position?.new_path || position?.old_path;
  if (!first || !position || !path) return [];
  const line = position.new_line ?? undefined;
  const left = line === undefined && typeof position.old_line === "number";
  const start = position.line_range?.start?.new_line ?? undefined;
  const commitId = position.head_sha || undefined;
  return notes.flatMap((note) => {
    if (note.system || !note.id || !note.body?.trim()) return [];
    return [
      {
        id: String(note.id),
        body: note.body,
        author: note.author?.username,
        path,
        ...(left ? { line: position.old_line ?? undefined, side: "LEFT" as const } : {}),
        ...(line !== undefined ? { line, originalLine: line, side: "RIGHT" as const } : {}),
        ...(start !== undefined && line !== undefined && start < line
          ? { originalStartLine: start }
          : {}),
        ...(commitId ? { commitId } : {}),
        createdAt: note.created_at ?? first.created_at ?? "",
      } satisfies PullComment,
    ];
  });
}

/**
 * A merge request's diff notes pinned to the head they were made on (`position.head_sha`), and
 * its commits oldest first with their parents. The base is the oldest commit's parent, or the
 * MR's `diff_refs.base_sha` when the commit list fills a page (older commits weren't read).
 */
export async function gitlabReviewHistory(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  number: number,
): Promise<PullReviewHistory> {
  const base = `/projects/${gitlabProject(owner, repo)}/merge_requests/${number}`;
  const get = <T>(path: string) =>
    forgeJson<T>(fetchFn, account, path, undefined, gitlabAuthHeaders);
  const [mr, discussions, commits] = await Promise.all([
    get<{
      title?: string;
      author?: { username?: string };
      diff_refs?: { base_sha?: string | null } | null;
    }>(base),
    get<Array<{ notes?: GitlabNote[] }>>(
      `${base}/discussions?per_page=${GITLAB_REVIEW_HISTORY_PAGE}`,
    ),
    get<
      Array<{
        id?: string;
        title?: string;
        message?: string;
        author_name?: string;
        created_at?: string;
        committed_date?: string;
        parent_ids?: string[];
      }>
    >(`${base}/commits?per_page=${GITLAB_REVIEW_HISTORY_PAGE}`),
  ]);
  if (!mr.ok) throw fail({ status: mr.status } as Response, mr.text);
  if (!discussions.ok) throw fail({ status: discussions.status } as Response, discussions.text);
  if (!commits.ok) throw fail({ status: commits.status } as Response, commits.text);
  const rows = Array.isArray(commits.json) ? commits.json : [];
  // GitLab lists MR commits newest first.
  const ordered: PullCommit[] = rows
    .flatMap((row) => {
      if (!row.id) return [];
      return [
        {
          sha: row.id,
          message: row.message || row.title || "",
          ...(row.author_name ? { author: row.author_name } : {}),
          ...(row.committed_date || row.created_at
            ? { createdAt: row.committed_date || row.created_at }
            : {}),
          ...(Array.isArray(row.parent_ids) ? { parents: row.parent_ids } : {}),
        },
      ];
    })
    .reverse();
  const full = rows.length < GITLAB_REVIEW_HISTORY_PAGE && Boolean(ordered[0]?.parents?.length);
  const baseSha = mr.json.diff_refs?.base_sha || undefined;
  return {
    ...(mr.json.title ? { title: mr.json.title } : {}),
    ...(mr.json.author?.username ? { author: mr.json.author.username } : {}),
    comments: (Array.isArray(discussions.json) ? discussions.json : []).flatMap((row) =>
      gitlabDiscussionComments(row.notes ?? []),
    ),
    // A partial list's oldest commit isn't the first: drop its parents so the base comes from
    // `diff_refs` instead.
    commits: full ? ordered : ordered.map(({ parents: _parents, ...row }) => row),
    ...(!full && baseSha ? { baseSha } : {}),
  };
}
