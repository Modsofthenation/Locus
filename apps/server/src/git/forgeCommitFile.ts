/**
 * `commitFileToNewBranch` for Gitea / Forgejo and Bitbucket Cloud: cut a branch from `base` and
 * create or replace one file on it, for "Propose as REVIEW.md". GitHub and GitLab have theirs in
 * `githubForge.ts` and `gitlabForge.ts`.
 */
import type { GitForgeAccount } from "@locus/shared";
import type { CommitFileInput } from "./forgeAdapter.js";
import {
  bitbucketAuthHeaders,
  fail,
  forgeJson,
  giteaAuthHeaders,
  type ForgeFetcher,
} from "./forgeHttp.js";

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/**
 * Gitea / Forgejo contents API: `new_branch` cuts the branch from `branch` in the same call that
 * writes the file (POST creates, PUT replaces with the current blob sha). Fails when the branch
 * already exists.
 */
export async function commitGiteaFileToNewBranch(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  input: CommitFileInput,
): Promise<void> {
  const call = <T>(path: string, init?: RequestInit) =>
    forgeJson<T>(fetchFn, account, path, init, giteaAuthHeaders);
  const path = `/repos/${owner}/${repo}/contents/${encodePath(input.path)}`;
  const current = await call<{ sha?: string; type?: string }>(
    `${path}?ref=${encodeURIComponent(input.base)}`,
  );
  const sha = current.ok && current.json.type === "file" ? current.json.sha : undefined;
  if (sha && input.expectNew) {
    throw new Error(`${input.path} exists on ${input.base} but couldn't be read; try again`);
  }
  const put = await call(path, {
    method: sha ? "PUT" : "POST",
    body: JSON.stringify({
      message: input.message,
      content: Buffer.from(input.content, "utf8").toString("base64"),
      branch: input.base,
      new_branch: input.branch,
      ...(sha ? { sha } : {}),
    }),
  });
  if (!put.ok) throw fail({ status: put.status } as Response, put.text);
}

/**
 * Bitbucket Cloud `src` API: a form POST with the file as a field commits it; a new `branch` with
 * `parents` set to the base's head is created on that commit. Branch names are checked by the
 * caller (`listBranches`): on an existing branch whose head moved, Bitbucket answers 409.
 */
export async function commitBitbucketFileToNewBranch(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  input: CommitFileInput,
): Promise<void> {
  const call = <T>(path: string, init?: RequestInit) =>
    forgeJson<T>(fetchFn, account, path, init, bitbucketAuthHeaders);
  const head = await call<{ target?: { hash?: string } }>(
    `/repositories/${owner}/${repo}/refs/branches/${encodeURIComponent(input.base)}`,
  );
  const parent = head.json.target?.hash;
  if (!head.ok || !parent) throw fail({ status: head.status } as Response, head.text);
  const meta = await call<{ type?: string }>(
    `/repositories/${owner}/${repo}/src/${parent}/${encodePath(input.path)}?format=meta`,
  );
  if (meta.ok && meta.json.type === "commit_file" && input.expectNew) {
    throw new Error(`${input.path} exists on ${input.base} but couldn't be read; try again`);
  }
  const form = new URLSearchParams({
    message: input.message,
    branch: input.branch,
    parents: parent,
    [input.path.replace(/^\/+/, "")]: input.content,
  });
  const post = await call(`/repositories/${owner}/${repo}/src`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!post.ok) throw fail({ status: post.status } as Response, post.text);
}
