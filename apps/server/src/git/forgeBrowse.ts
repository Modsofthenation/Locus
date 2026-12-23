/**
 * Reading a repo without a checkout: every path at a ref, and the newest commits on a branch or
 * for one file. The Code tab and `locus repo ls` read through here.
 */
import type { GitForgeAccount, PullCommit, RepoTree, RepoTreeEntry } from "@locus/shared";
import type { RecentCommitsInput } from "./forgeAdapter.js";
import { azJson, azPath, repoPath } from "./azureDevopsHttp.js";
import {
  bitbucketAuthHeaders,
  fail,
  forgeJson,
  giteaAuthHeaders,
  githubAuthHeaders,
  gitlabAuthHeaders,
  gitlabProject,
  MAX_FORGE_TREE_JSON,
  type ForgeFetcher,
} from "./forgeHttp.js";

/** Most paths one tree returns. A bigger repo is marked truncated. */
export const MAX_TREE_ENTRIES = 40_000;
/** GitLab and Bitbucket page their trees at 100 rows, so a big repo stops here. */
const MAX_TREE_PAGES = 60;

type Repo = [account: GitForgeAccount, owner: string, repo: string];

const COMMIT_SHA = /^[0-9a-f]{40}$/i;

function tree(ref: string, entries: RepoTreeEntry[], truncated = false): RepoTree {
  return {
    ref,
    entries: entries.slice(0, MAX_TREE_ENTRIES),
    truncated: truncated || entries.length > MAX_TREE_ENTRIES,
  };
}

function perPage(max: number): number {
  return Math.min(100, Math.max(1, Math.round(max)));
}

// GitHub, Gitea and Forgejo ---------------------------------------------------------------------

function githubHeaders(account: GitForgeAccount) {
  return account.kind === "github" ? githubAuthHeaders : giteaAuthHeaders;
}

export async function githubTree(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: Repo,
  ref: string,
): Promise<RepoTree> {
  const entries: RepoTreeEntry[] = [];
  let truncated = false;
  for (let page = 1; page <= MAX_TREE_PAGES; page += 1) {
    // Gitea pages this answer; GitHub sends it all at once and ignores the page.
    const paged = account.kind === "github" ? "" : `&per_page=1000&page=${page}`;
    const { ok, status, json, text } = await forgeJson<{
      truncated?: boolean;
      total_count?: number;
      tree?: Array<{ path?: string; type?: string; size?: number }>;
    }>(
      fetchFn,
      account,
      `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1${paged}`,
      undefined,
      githubHeaders(account),
      MAX_FORGE_TREE_JSON,
    );
    if (!ok || !Array.isArray(json.tree)) throw fail({ status } as Response, text.slice(0, 4000));
    for (const row of json.tree) {
      if (!row.path || (row.type !== "blob" && row.type !== "tree")) continue;
      entries.push(
        row.type === "tree"
          ? { path: row.path, type: "dir" }
          : { path: row.path, type: "file", ...(row.size != null ? { size: row.size } : {}) },
      );
    }
    truncated = json.truncated === true;
    // Gitea says "truncated" while pages remain.
    if (account.kind === "github" || !truncated || !json.tree.length) break;
  }
  return tree(ref, entries, truncated);
}

export async function githubRecentCommits(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: Repo,
  input: RecentCommitsInput,
): Promise<PullCommit[]> {
  const size = String(perPage(input.max));
  const params = new URLSearchParams({ sha: input.ref, per_page: size, limit: size });
  if (account.kind === "github") params.delete("limit");
  if (input.path) params.set("path", input.path);
  const { ok, status, json, text } = await forgeJson<
    Array<{
      sha?: string;
      commit?: { message?: string; author?: { name?: string; date?: string } };
    }>
  >(
    fetchFn,
    account,
    `/repos/${owner}/${repo}/commits?${params.toString()}`,
    undefined,
    githubHeaders(account),
  );
  if (!ok || !Array.isArray(json)) throw fail({ status } as Response, text);
  return json.flatMap((row) =>
    row.sha
      ? [commit(row.sha, row.commit?.message, row.commit?.author?.name, row.commit?.author?.date)]
      : [],
  );
}

// GitLab ----------------------------------------------------------------------------------------

export async function gitlabTree(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: Repo,
  ref: string,
): Promise<RepoTree> {
  const entries: RepoTreeEntry[] = [];
  for (let page = 1; page <= MAX_TREE_PAGES; page += 1) {
    const { ok, status, json, text } = await forgeJson<Array<{ path?: string; type?: string }>>(
      fetchFn,
      account,
      `/projects/${gitlabProject(owner, repo)}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${encodeURIComponent(ref)}`,
      undefined,
      gitlabAuthHeaders,
    );
    if (!ok || !Array.isArray(json)) throw fail({ status } as Response, text);
    for (const row of json) {
      if (row.path && (row.type === "blob" || row.type === "tree"))
        entries.push({ path: row.path, type: row.type === "tree" ? "dir" : "file" });
    }
    if (json.length < 100) return tree(ref, entries);
  }
  return tree(ref, entries, true);
}

export async function gitlabRecentCommits(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: Repo,
  input: RecentCommitsInput,
): Promise<PullCommit[]> {
  const params = new URLSearchParams({
    ref_name: input.ref,
    per_page: String(perPage(input.max)),
  });
  if (input.path) params.set("path", input.path);
  const { ok, status, json, text } = await forgeJson<
    Array<{ id?: string; message?: string; author_name?: string; created_at?: string }>
  >(
    fetchFn,
    account,
    `/projects/${gitlabProject(owner, repo)}/repository/commits?${params.toString()}`,
    undefined,
    gitlabAuthHeaders,
  );
  if (!ok || !Array.isArray(json)) throw fail({ status } as Response, text);
  return json.flatMap((row) =>
    row.id ? [commit(row.id, row.message, row.author_name, row.created_at)] : [],
  );
}

// Bitbucket -------------------------------------------------------------------------------------

/** Bitbucket reads files by commit: a branch with a slash in its name can't go in the path. */
async function bitbucketCommitOf(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: Repo,
  ref: string,
): Promise<string> {
  if (!ref.includes("/")) return ref;
  const { ok, status, json, text } = await forgeJson<{ target?: { hash?: string } }>(
    fetchFn,
    account,
    `/repositories/${owner}/${repo}/refs/branches/${ref.split("/").map(encodeURIComponent).join("/")}`,
    undefined,
    bitbucketAuthHeaders,
  );
  if (!ok || !json.target?.hash) throw fail({ status } as Response, text);
  return json.target.hash;
}

export async function bitbucketTree(
  fetchFn: ForgeFetcher,
  repoRef: Repo,
  ref: string,
): Promise<RepoTree> {
  const [account, owner, repo] = repoRef;
  const at = await bitbucketCommitOf(fetchFn, repoRef, ref);
  const entries: RepoTreeEntry[] = [];
  const base = `/repositories/${owner}/${repo}/src/${encodeURIComponent(at)}/?pagelen=100&max_depth=20`;
  let query = "";
  for (let page = 1; page <= MAX_TREE_PAGES; page += 1) {
    const { ok, status, json, text } = await forgeJson<{
      next?: string;
      values?: Array<{ path?: string; type?: string; size?: number }>;
    }>(fetchFn, account, `${base}${query}`, undefined, bitbucketAuthHeaders);
    if (!ok || !Array.isArray(json.values)) throw fail({ status } as Response, text);
    for (const row of json.values) {
      const path = row.path?.replace(/\/$/, "");
      if (!path) continue;
      entries.push(
        row.type === "commit_directory"
          ? { path, type: "dir" }
          : { path, type: "file", ...(row.size != null ? { size: row.size } : {}) },
      );
    }
    // Only the page token is taken from `next`: the host and repo stay ours.
    const token = json.next ? new URL(json.next).searchParams.get("page") : null;
    if (!token) return tree(ref, entries);
    query = `&page=${encodeURIComponent(token)}`;
  }
  return tree(ref, entries, true);
}

export async function bitbucketRecentCommits(
  fetchFn: ForgeFetcher,
  repoRef: Repo,
  input: RecentCommitsInput,
): Promise<PullCommit[]> {
  const [account, owner, repo] = repoRef;
  const at = await bitbucketCommitOf(fetchFn, repoRef, input.ref);
  const params = new URLSearchParams({ pagelen: String(perPage(input.max)) });
  if (input.path) params.set("path", input.path);
  const { ok, status, json, text } = await forgeJson<{
    values?: Array<{ hash?: string; message?: string; date?: string; author?: { raw?: string } }>;
  }>(
    fetchFn,
    account,
    `/repositories/${owner}/${repo}/commits/${encodeURIComponent(at)}?${params.toString()}`,
    undefined,
    bitbucketAuthHeaders,
  );
  if (!ok || !Array.isArray(json.values)) throw fail({ status } as Response, text);
  return json.values.flatMap((row) =>
    row.hash
      ? [commit(row.hash, row.message, row.author?.raw?.replace(/\s*<[^>]*>$/, ""), row.date)]
      : [],
  );
}

// Azure DevOps ----------------------------------------------------------------------------------

export async function azureTree(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: Repo,
  ref: string,
): Promise<RepoTree> {
  const type = COMMIT_SHA.test(ref) ? "commit" : "branch";
  const { ok, status, json, text } = await azJson<{
    value?: Array<{ path?: string; isFolder?: boolean; gitObjectType?: string }>;
  }>(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/items?recursionLevel=Full&versionDescriptor.version=${encodeURIComponent(ref)}&versionDescriptor.versionType=${type}`,
    undefined,
    MAX_FORGE_TREE_JSON,
  );
  if (!ok || !Array.isArray(json.value)) throw fail({ status } as Response, text.slice(0, 4000));
  return tree(
    ref,
    json.value.flatMap((row): RepoTreeEntry[] => {
      const path = azPath(row.path);
      if (!path || row.gitObjectType === "commit") return [];
      return [{ path, type: row.isFolder ? "dir" : "file" }];
    }),
  );
}

export async function azureRecentCommits(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: Repo,
  input: RecentCommitsInput,
): Promise<PullCommit[]> {
  const params = new URLSearchParams({
    "searchCriteria.itemVersion.version": input.ref,
    "searchCriteria.itemVersion.versionType": COMMIT_SHA.test(input.ref) ? "commit" : "branch",
    "searchCriteria.$top": String(perPage(input.max)),
  });
  if (input.path) params.set("searchCriteria.itemPath", `/${azPath(input.path)}`);
  const { ok, status, json, text } = await azJson<{
    value?: Array<{
      commitId?: string;
      comment?: string;
      author?: { name?: string; date?: string };
    }>;
  }>(fetchFn, account, `${repoPath(account, owner, repo)}/commits?${params.toString()}`);
  if (!ok || !Array.isArray(json.value)) throw fail({ status } as Response, text);
  return json.value.flatMap((row) =>
    row.commitId ? [commit(row.commitId, row.comment, row.author?.name, row.author?.date)] : [],
  );
}

function commit(sha: string, message = "", author?: string, createdAt?: string): PullCommit {
  return { sha, message, ...(author ? { author } : {}), ...(createdAt ? { createdAt } : {}) };
}
