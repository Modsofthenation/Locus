/**
 * The Azure DevOps calls the Slack reviewer needs beyond listing and reading PRs: file reads
 * (`items`), two-commit diffs (`diffs/commits` plus both versions of each file), PR threads with
 * file anchors for findings, PR statuses for the merge gate, a one-file push to a new branch for
 * REVIEW.md proposals, and review history for benchmark cases.
 */
import type { GitForgeAccount, PullComment, PullCommit, PullFile } from "@locus/shared";
import {
  READ_FILE_MAX_BYTES,
  type CommitFileInput,
  type CommitStatusInput,
  type PostReviewInput,
  type PullReviewHistory,
} from "./forgeAdapter.js";
import { filesFromContents, type ContentChange } from "./forgeContentDiff.js";
import { fail, type ForgeFetcher } from "./forgeHttp.js";
import { azJson, azPath, repoPath } from "./azureDevopsHttp.js";

const ZERO_SHA = "0000000000000000000000000000000000000000";
const FULL_SHA = /^[0-9a-f]{40}$/i;
/** Changes listed per diff; past `CONTENT_DIFF_MAX_FILES` they come without a patch. */
const AZURE_DIFF_TOP = 300;
/** PR commits read for history (one page). */
export const AZURE_HISTORY_COMMITS = 100;

type AzLine = { line?: number; offset?: number } | null;

export type AzThread = {
  id?: number;
  isDeleted?: boolean;
  threadContext?: {
    filePath?: string;
    leftFileStart?: AzLine;
    leftFileEnd?: AzLine;
    rightFileStart?: AzLine;
    rightFileEnd?: AzLine;
  } | null;
  pullRequestThreadContext?: {
    iterationContext?: { firstComparingIteration?: number; secondComparingIteration?: number };
  } | null;
  comments?: Array<{
    id?: number;
    parentCommentId?: number;
    content?: string;
    commentType?: string | number;
    isDeleted?: boolean;
    author?: { displayName?: string; uniqueName?: string };
    publishedDate?: string;
  }>;
};

type AzCommit = {
  commitId?: string;
  comment?: string;
  author?: { name?: string; date?: string };
  parents?: string[];
};

type AzIteration = {
  id?: number;
  sourceRefCommit?: { commitId?: string };
  commonRefCommit?: { commitId?: string };
};

function versionQuery(ref: string): string {
  const type = FULL_SHA.test(ref) ? "commit" : "branch";
  return `versionDescriptor.version=${encodeURIComponent(ref)}&versionDescriptor.versionType=${type}`;
}

/** A file's text at a branch or commit; undefined when missing, a folder, binary or too large. */
export async function readAzureFile(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<string | undefined> {
  const { ok, json } = await azJson<{
    content?: string;
    isFolder?: boolean;
    gitObjectType?: string;
    contentMetadata?: { isBinary?: boolean };
  }>(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/items?path=${encodeURIComponent(`/${azPath(path)}`)}&${versionQuery(ref)}&includeContent=true&$format=json`,
  );
  if (!ok || json.isFolder || (json.gitObjectType && json.gitObjectType !== "blob")) {
    return undefined;
  }
  if (json.contentMetadata?.isBinary || typeof json.content !== "string") return undefined;
  if (Buffer.byteLength(json.content, "utf8") > READ_FILE_MAX_BYTES) return undefined;
  return json.content;
}

function changeStatus(raw: string): PullFile["status"] {
  const kind = raw.toLowerCase();
  if (kind.includes("add")) return "added";
  if (kind.includes("delete")) return "removed";
  if (kind.includes("rename")) return "renamed";
  return "modified";
}

/**
 * Files changed from `base` to `head`, with patches built from both versions of each file. The
 * diff is from the two commits' merge base, as Azure computes it: with `ancestorOnly` (re-review,
 * benchmark), undefined unless that merge base is `base` itself, i.e. no force-push in between.
 */
export async function compareAzureCommits(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  base: string,
  head: string,
  opts: { ancestorOnly?: boolean } = { ancestorOnly: true },
): Promise<PullFile[] | undefined> {
  if (!base || !head || base === head) return undefined;
  const { ok, json, status, text } = await azJson<{
    commonCommit?: string;
    changes?: Array<{
      item?: { path?: string; isFolder?: boolean; gitObjectType?: string };
      changeType?: string;
      sourceServerItem?: string;
      originalPath?: string;
    }>;
  }>(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/diffs/commits?baseVersion=${encodeURIComponent(base)}&baseVersionType=commit&targetVersion=${encodeURIComponent(head)}&targetVersionType=commit&$top=${AZURE_DIFF_TOP}`,
  );
  if (!ok) {
    if (opts.ancestorOnly) return undefined;
    throw fail({ status } as Response, text);
  }
  const common = json.commonCommit ?? "";
  if (opts.ancestorOnly && common.toLowerCase() !== base.toLowerCase()) return undefined;
  const from = common || base;
  const changes: ContentChange[] = (json.changes ?? []).flatMap((row) => {
    const path = azPath(row.item?.path);
    if (!path || row.item?.isFolder || (row.item?.gitObjectType ?? "blob") !== "blob") return [];
    const status = changeStatus(row.changeType ?? "edit");
    const previous = azPath(row.sourceServerItem ?? row.originalPath);
    return [
      {
        path,
        status,
        ...(status === "renamed" && previous && previous !== path
          ? { previousPath: previous }
          : {}),
      },
    ];
  });
  return filesFromContents(changes, (path, side) =>
    readAzureFile(fetchFn, account, owner, repo, path, side === "base" ? from : head),
  );
}

function isTextComment(row: NonNullable<AzThread["comments"]>[number]): boolean {
  if (row.isDeleted || !row.content?.trim()) return false;
  const type = String(row.commentType ?? "text").toLowerCase();
  return type === "text" || type === "1";
}

/**
 * PR thread comments as `PullComment`s. A thread anchored to a file gives each of its comments
 * the file and line (the right side's last line, or the left side's when only that is set);
 * `commitOf` maps the iteration a thread was made on to that iteration's head commit.
 */
export function azureThreadComments(
  threads: readonly AzThread[],
  commitOf?: (iteration: number) => string | undefined,
): PullComment[] {
  return threads.flatMap((thread) => {
    if (thread.isDeleted) return [];
    const ctx = thread.threadContext;
    const path = azPath(ctx?.filePath) || undefined;
    const right = ctx?.rightFileEnd?.line ?? ctx?.rightFileStart?.line;
    const left = ctx?.leftFileEnd?.line ?? ctx?.leftFileStart?.line;
    const line = path ? (right ?? left) : undefined;
    const side = path && line ? (right ? "RIGHT" : "LEFT") : undefined;
    const start = right ? ctx?.rightFileStart?.line : ctx?.leftFileStart?.line;
    const iteration = thread.pullRequestThreadContext?.iterationContext?.secondComparingIteration;
    const commitId = iteration && commitOf ? commitOf(iteration) : undefined;
    return (thread.comments ?? []).filter(isTextComment).map((row): PullComment => ({
      id: String(row.id ? `${thread.id ?? 0}:${row.id}` : (thread.id ?? "")),
      body: row.content ?? "",
      author: row.author?.displayName || row.author?.uniqueName,
      ...(path ? { path } : {}),
      ...(line ? { line, side } : {}),
      ...(line && thread.id ? { threadId: String(thread.id) } : {}),
      createdAt: row.publishedDate ?? "",
      ...(commitId && line ? { commitId, originalLine: line } : {}),
      ...(commitId && line && start && start < line ? { originalStartLine: start } : {}),
    }));
  });
}

export async function listAzureThreads(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  number: number,
): Promise<AzThread[]> {
  const { ok, json, status, text } = await azJson<{ value?: AzThread[] }>(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/pullRequests/${number}/threads`,
  );
  if (!ok) throw fail({ status } as Response, text);
  return json.value ?? [];
}

/** The PR's commits, newest first as Azure lists them. */
export async function listAzurePullCommits(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  number: number,
): Promise<PullCommit[]> {
  const { ok, json, status, text } = await azJson<{ value?: AzCommit[] }>(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/pullRequests/${number}/commits?$top=${AZURE_HISTORY_COMMITS}`,
  );
  if (!ok) throw fail({ status } as Response, text);
  return (json.value ?? []).flatMap((row) =>
    row.commitId
      ? [
          {
            sha: row.commitId,
            message: row.comment ?? "",
            ...(row.author?.name ? { author: row.author.name } : {}),
            ...(row.author?.date ? { createdAt: row.author.date } : {}),
            ...(row.parents?.length ? { parents: row.parents } : {}),
          },
        ]
      : [],
  );
}

async function listAzureIterations(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  number: number,
): Promise<AzIteration[]> {
  const { ok, json, status, text } = await azJson<{ value?: AzIteration[] }>(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/pullRequests/${number}/iterations`,
  );
  if (!ok) throw fail({ status } as Response, text);
  return (json.value ?? []).filter((row) => row.id).sort((a, b) => a.id! - b.id!);
}

function threadBody(body: string, status: number, context?: Record<string, unknown>) {
  return JSON.stringify({
    comments: [{ parentCommentId: 0, content: body, commentType: 1 }],
    status,
    ...(context ? { threadContext: context } : {}),
  });
}

/**
 * A review as PR threads: one active thread per inline comment, anchored with `threadContext`
 * (`rightFileStart` / `rightFileEnd`, or the left side), then the body as one general thread,
 * closed so it doesn't hold up a "resolve all comments" policy. A comment Azure refuses is added
 * to the body under its path and line; if the first one is refused nothing is posted and the
 * call throws, so the caller can post everything in the body. Azure votes need the reviewer's
 * identity id, so `APPROVE` / `REQUEST_CHANGES` post comments without a vote.
 */
export async function postAzureReview(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  number: number,
  input: PostReviewInput,
): Promise<{ ok: boolean; output: string }> {
  const url = `${repoPath(account, owner, repo)}/pullRequests/${number}/threads`;
  const refused: string[] = [];
  let posted = 0;
  for (const row of input.comments ?? []) {
    const side = row.side === "LEFT" ? "left" : "right";
    const start = row.startLine && row.startLine < row.line ? row.startLine : row.line;
    const res = await azJson(fetchFn, account, url, {
      method: "POST",
      body: threadBody(row.body, 1, {
        filePath: `/${azPath(row.path)}`,
        [`${side}FileStart`]: { line: start, offset: 1 },
        [`${side}FileEnd`]: { line: row.line, offset: 1 },
      }),
    });
    if (res.ok) {
      posted += 1;
      continue;
    }
    if (!posted && !refused.length) throw fail({ status: res.status } as Response, res.text);
    refused.push(`**\`${row.path}:${row.line}\`**\n\n${row.body}`);
  }
  const body = refused.length
    ? `${input.body}\n\n**Comments that couldn't be placed on their line**\n\n${refused.join("\n\n---\n\n")}`
    : input.body;
  if (!body.trim()) return { ok: true, output: `Posted ${posted} inline comment(s)` };
  const summary = await azJson(fetchFn, account, url, {
    method: "POST",
    body: threadBody(body, 4),
  });
  if (!summary.ok) throw fail({ status: summary.status } as Response, summary.text);
  return { ok: true, output: `Posted review with ${posted} inline comment(s)` };
}

/**
 * Merge gate: a PR status (`POST …/pullRequests/{id}/statuses`) that a branch policy's status
 * check can require. The context `locus/review` becomes genre `locus`, name `review`. The status
 * is pinned to the iteration whose head is `sha`, so a later push needs a new one. Without a PR
 * number it goes on the commit (`…/commits/{sha}/statuses`).
 */
export async function setAzureStatus(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  input: CommitStatusInput,
): Promise<void> {
  const cut = input.context.lastIndexOf("/");
  const context =
    cut > 0
      ? { genre: input.context.slice(0, cut), name: input.context.slice(cut + 1) }
      : { name: input.context };
  const state =
    input.state === "pending" ? "pending" : input.state === "success" ? "succeeded" : "failed";
  const root = repoPath(account, owner, repo);
  let iterationId: number | undefined;
  if (input.number) {
    const iterations = await listAzureIterations(fetchFn, account, owner, repo, input.number).catch(
      () => [],
    );
    iterationId = iterations.find(
      (row) => row.sourceRefCommit?.commitId?.toLowerCase() === input.sha.toLowerCase(),
    )?.id;
  }
  const res = await azJson(
    fetchFn,
    account,
    input.number
      ? `${root}/pullRequests/${input.number}/statuses`
      : `${root}/commits/${encodeURIComponent(input.sha)}/statuses`,
    {
      method: "POST",
      body: JSON.stringify({
        state,
        description: input.description,
        context,
        ...(input.targetUrl ? { targetUrl: input.targetUrl } : {}),
        ...(iterationId ? { iterationId } : {}),
      }),
    },
  );
  if (!res.ok) throw fail({ status: res.status } as Response, res.text);
}

/**
 * Cut `branch` from `base` (`POST …/refs`) and push one file on it (`POST …/pushes`, `add` or
 * `edit`). Throws when the branch exists or a call fails.
 */
export async function commitAzureFileToNewBranch(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  input: CommitFileInput,
): Promise<void> {
  const root = repoPath(account, owner, repo);
  const refs = await azJson<{ value?: Array<{ name?: string; objectId?: string }> }>(
    fetchFn,
    account,
    `${root}/refs?filter=${encodeURIComponent(`heads/${input.base}`)}`,
  );
  const baseSha = refs.json.value?.find((row) => row.name === `refs/heads/${input.base}`)?.objectId;
  if (!refs.ok || !baseSha) {
    throw fail({ status: refs.status || 404 } as Response, refs.text || `No branch ${input.base}`);
  }
  const current = await azJson<{ gitObjectType?: string }>(
    fetchFn,
    account,
    `${root}/items?path=${encodeURIComponent(`/${azPath(input.path)}`)}&${versionQuery(baseSha)}&$format=json`,
  );
  const exists = current.ok;
  if (exists && input.expectNew) {
    throw new Error(`${input.path} exists on ${input.base} but couldn't be read; try again`);
  }
  const name = `refs/heads/${input.branch}`;
  const created = await azJson<{
    value?: Array<{ success?: boolean; updateStatus?: string; customMessage?: string }>;
  }>(fetchFn, account, `${root}/refs`, {
    method: "POST",
    body: JSON.stringify([{ name, oldObjectId: ZERO_SHA, newObjectId: baseSha }]),
  });
  const update = created.json.value?.[0];
  if (!created.ok || update?.success === false) {
    throw new Error(
      `Couldn't create ${input.branch}: ${update?.customMessage || update?.updateStatus || created.text.slice(0, 300)}`,
    );
  }
  const push = await azJson(fetchFn, account, `${root}/pushes`, {
    method: "POST",
    body: JSON.stringify({
      refUpdates: [{ name, oldObjectId: baseSha }],
      commits: [
        {
          comment: input.message,
          changes: [
            {
              changeType: exists ? "edit" : "add",
              item: { path: `/${azPath(input.path)}` },
              newContent: { content: input.content, contentType: "rawtext" },
            },
          ],
        },
      ],
    }),
  });
  if (!push.ok) throw fail({ status: push.status } as Response, push.text);
}

/**
 * Benchmark history: file-anchored thread comments with the head commit of the iteration each
 * was made on and its line there, the PR's commits oldest first, and the base (the first
 * iteration's merge base), since Azure doesn't list commit parents here.
 */
export async function azureReviewHistory(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  number: number,
): Promise<PullReviewHistory> {
  const pr = await azJson<{ title?: string; createdBy?: { displayName?: string } }>(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/pullRequests/${number}`,
  );
  if (!pr.ok) throw fail({ status: pr.status } as Response, pr.text);
  const [threads, iterations, commits] = await Promise.all([
    listAzureThreads(fetchFn, account, owner, repo, number),
    listAzureIterations(fetchFn, account, owner, repo, number),
    listAzurePullCommits(fetchFn, account, owner, repo, number),
  ]);
  const heads = new Map(iterations.map((row) => [row.id!, row.sourceRefCommit?.commitId]));
  const baseSha = iterations[0]?.commonRefCommit?.commitId;
  return {
    ...(pr.json.title ? { title: pr.json.title } : {}),
    ...(pr.json.createdBy?.displayName ? { author: pr.json.createdBy.displayName } : {}),
    comments: azureThreadComments(threads, (id) => heads.get(id)).filter((row) => row.path),
    commits: [...commits].reverse(),
    ...(baseSha ? { baseSha } : {}),
  };
}
