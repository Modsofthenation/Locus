/**
 * Benchmark history on Bitbucket Cloud: the PR's inline comments and its commits with parents.
 * Bitbucket doesn't say which commit a comment was made on, so the benchmark takes the last
 * commit dated at or before the comment. Replies take their parent comment's file and line.
 */
import type { GitForgeAccount, PullComment, PullCommit } from "@locus/shared";
import type { PullReviewHistory } from "./forgeAdapter.js";
import { oldestFirst } from "./forgeContentDiff.js";
import { bitbucketAuthHeaders, fail, forgeJson, type ForgeFetcher } from "./forgeHttp.js";

/** Comments and commits read per PR (one page each). */
export const BITBUCKET_REVIEW_HISTORY_PAGE = 100;

type BitbucketComment = {
  id?: number;
  deleted?: boolean;
  content?: { raw?: string };
  user?: { display_name?: string; nickname?: string };
  created_on?: string;
  inline?: { path?: string; to?: number | null; from?: number | null } | null;
  parent?: { id?: number } | null;
  links?: { html?: { href?: string } };
};

/**
 * Inline comments as `PullComment`s: `to` is a line on the new side, `from` alone a removed line
 * (`LEFT`). A reply without its own anchor takes its parent's.
 */
export function bitbucketInlineComments(rows: readonly BitbucketComment[]): PullComment[] {
  const byId = new Map(rows.filter((row) => row.id).map((row) => [row.id!, row]));
  const anchor = (row: BitbucketComment, depth = 0): BitbucketComment["inline"] => {
    if (row.inline?.path) return row.inline;
    const parent = row.parent?.id ? byId.get(row.parent.id) : undefined;
    return parent && depth < 20 ? anchor(parent, depth + 1) : undefined;
  };
  return rows.flatMap((row) => {
    const inline = anchor(row);
    const body = row.content?.raw ?? "";
    if (!row.id || row.deleted || !inline?.path || !body.trim()) return [];
    const right = inline.to ?? undefined;
    const left = inline.from ?? undefined;
    const line = right ?? left;
    return [
      {
        id: String(row.id),
        body,
        author: row.user?.nickname || row.user?.display_name,
        path: inline.path,
        ...(line ? { line, originalLine: line, side: right ? "RIGHT" : "LEFT" } : {}),
        createdAt: row.created_on ?? "",
        ...(row.links?.html?.href ? { url: row.links.html.href } : {}),
      } satisfies PullComment,
    ];
  });
}

export async function bitbucketReviewHistory(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  number: number,
): Promise<PullReviewHistory> {
  const get = <T>(path: string) => forgeJson<T>(fetchFn, account, path, {}, bitbucketAuthHeaders);
  const root = `/repositories/${owner}/${repo}/pullrequests/${number}`;
  const pr = await get<{ title?: string; author?: { nickname?: string; display_name?: string } }>(
    root,
  );
  if (!pr.ok) throw fail({ status: pr.status } as Response, pr.text);
  const [comments, commits] = await Promise.all([
    get<{ values?: BitbucketComment[] }>(
      `${root}/comments?pagelen=${BITBUCKET_REVIEW_HISTORY_PAGE}`,
    ),
    get<{
      values?: Array<{
        hash?: string;
        message?: string;
        date?: string;
        author?: { raw?: string };
        parents?: Array<{ hash?: string }>;
      }>;
    }>(`${root}/commits?pagelen=${BITBUCKET_REVIEW_HISTORY_PAGE}`),
  ]);
  if (!comments.ok) throw fail({ status: comments.status } as Response, comments.text);
  if (!commits.ok) throw fail({ status: commits.status } as Response, commits.text);
  const list: PullCommit[] = (commits.json.values ?? []).flatMap((row) => {
    if (!row.hash) return [];
    const parents = (row.parents ?? []).flatMap((p) => (p.hash ? [p.hash] : []));
    return [
      {
        sha: row.hash,
        message: row.message ?? "",
        ...(row.author?.raw ? { author: row.author.raw } : {}),
        ...(row.date ? { createdAt: row.date } : {}),
        ...(parents.length ? { parents } : {}),
      },
    ];
  });
  const author = pr.json.author?.nickname || pr.json.author?.display_name;
  return {
    ...(pr.json.title ? { title: pr.json.title } : {}),
    ...(author ? { author } : {}),
    comments: bitbucketInlineComments(comments.json.values ?? []),
    commits: oldestFirst(list),
  };
}
