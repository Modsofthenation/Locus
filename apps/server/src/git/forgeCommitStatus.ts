/**
 * `setCommitStatus`: a named pass / fail / pending status on one commit, which branch protection
 * can require (the Slack reviewer's merge gate). GitHub and Gitea / Forgejo share the statuses
 * API; GitLab and Bitbucket Cloud spell states their own way.
 */
import type { GitForgeAccount } from "@locus/shared";
import type { CommitStatusInput } from "./forgeAdapter.js";
import {
  bitbucketAuthHeaders,
  fail,
  forgeJson,
  giteaAuthHeaders,
  githubAuthHeaders,
  gitlabAuthHeaders,
  gitlabProject,
  type ForgeFetcher,
} from "./forgeHttp.js";

/** GitHub and Gitea / Forgejo: `POST /repos/{owner}/{repo}/statuses/{sha}`. */
export async function setGithubCommitStatus(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  input: CommitStatusInput,
): Promise<void> {
  const gitea = account.kind === "gitea" || account.kind === "forgejo";
  const res = await forgeJson(
    fetchFn,
    account,
    `/repos/${owner}/${repo}/statuses/${encodeURIComponent(input.sha)}`,
    {
      method: "POST",
      body: JSON.stringify({
        state: input.state,
        context: input.context,
        description: input.description,
        ...(input.targetUrl ? { target_url: input.targetUrl } : {}),
      }),
    },
    gitea ? giteaAuthHeaders : githubAuthHeaders,
  );
  if (!res.ok) throw fail({ status: res.status } as Response, res.text);
}

/**
 * GitLab: `POST /projects/:id/statuses/:sha`, states `running`, `success`, `failed`. Setting the
 * state it already has answers 400 ("Cannot transition status"), which counts as done.
 */
export async function setGitlabCommitStatus(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  input: CommitStatusInput,
): Promise<void> {
  const state =
    input.state === "pending" ? "running" : input.state === "success" ? "success" : "failed";
  const query = new URLSearchParams({
    state,
    name: input.context,
    description: input.description,
    ...(input.targetUrl ? { target_url: input.targetUrl } : {}),
  });
  const res = await forgeJson(
    fetchFn,
    account,
    `/projects/${gitlabProject(owner, repo)}/statuses/${encodeURIComponent(input.sha)}?${query}`,
    { method: "POST" },
    gitlabAuthHeaders,
  );
  if (res.ok || (res.status === 400 && /transition/i.test(res.text))) return;
  throw fail({ status: res.status } as Response, res.text);
}

/**
 * Bitbucket Cloud: `POST /repositories/{workspace}/{repo}/commit/{sha}/statuses/build`, keyed by
 * `key` (the context), states `INPROGRESS`, `SUCCESSFUL`, `FAILED`. A URL is required: the PR's,
 * when there is no thread link.
 */
export async function setBitbucketCommitStatus(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  input: CommitStatusInput,
): Promise<void> {
  const state =
    input.state === "pending" ? "INPROGRESS" : input.state === "success" ? "SUCCESSFUL" : "FAILED";
  const res = await forgeJson(
    fetchFn,
    account,
    `/repositories/${owner}/${repo}/commit/${encodeURIComponent(input.sha)}/statuses/build`,
    {
      method: "POST",
      body: JSON.stringify({
        key: input.context.slice(0, 40),
        name: input.context,
        state,
        description: input.description,
        url: input.targetUrl ?? input.fallbackUrl ?? "https://bitbucket.org",
      }),
    },
    bitbucketAuthHeaders,
  );
  if (!res.ok) throw fail({ status: res.status } as Response, res.text);
}
