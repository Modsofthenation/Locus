/**
 * Changing pulls and issues beyond comments and merges: open or closed, draft or ready, new
 * issues, and answers inside a review thread. Each forge spells these its own way.
 */
import type {
  CreateIssueInput,
  GitForgeAccount,
  IssueState,
  PatchPullInput,
  PullMergeable,
  PullReview,
  PullReviewState,
} from "@locus/shared";
import { azJson, orgOf, repoPath } from "./azureDevopsHttp.js";
import {
  bitbucketAuthHeaders,
  fail,
  forgeJson,
  giteaAuthHeaders,
  githubAuthHeaders,
  gitlabAuthHeaders,
  gitlabProject,
  type ForgeAuthHeaders,
  type ForgeFetcher,
} from "./forgeHttp.js";

type Target = [account: GitForgeAccount, owner: string, repo: string, number: number];
type Sent = { ok: boolean; output: string };

const DRAFT_PREFIX = /^\s*(?:\[?(?:draft|wip)\]?\s*:?\s+|\[(?:draft|wip)\]\s*|(?:draft|wip):\s*)/i;

/** GitLab, Gitea and Forgejo mark a draft by a prefix on its title. */
export function draftTitle(title: string, draft: boolean, prefix: string): string {
  const bare = title.replace(DRAFT_PREFIX, "").trim() || title;
  return draft ? `${prefix}${bare}` : bare;
}

async function send(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  auth: ForgeAuthHeaders,
  method: string,
  path: string,
  body: unknown,
): Promise<Sent> {
  const { ok, text } = await forgeJson(
    fetchFn,
    account,
    path,
    { method, body: JSON.stringify(body) },
    auth,
  );
  return { ok, output: text.slice(0, 4000) };
}

function sent(ok: boolean, text: string): Sent {
  return { ok, output: text.slice(0, 4000) };
}

/** Runs the parts of a patch that were asked for, and stops at the first the forge refuses. */
async function inOrder(steps: Array<false | undefined | (() => Promise<Sent>)>): Promise<Sent> {
  let last: Sent = { ok: true, output: "" };
  for (const step of steps) {
    if (!step) continue;
    last = await step();
    if (!last.ok) return last;
  }
  return last;
}

// GitHub, Gitea and Forgejo ---------------------------------------------------------------------

function githubHeaders(account: GitForgeAccount): ForgeAuthHeaders {
  return account.kind === "github" ? githubAuthHeaders : giteaAuthHeaders;
}

export async function updateGithubPull(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  input: PatchPullInput,
  graphql: (query: string, variables: Record<string, unknown>) => Promise<Sent>,
): Promise<Sent> {
  const path = `/repos/${owner}/${repo}/pulls/${number}`;
  const auth = githubHeaders(account);
  const draft = input.draft;
  return inOrder([
    input.state && (() => send(fetchFn, account, auth, "PATCH", path, { state: input.state })),
    draft !== undefined &&
      (async () => {
        const pull = await forgeJson<{ node_id?: string; title?: string }>(
          fetchFn,
          account,
          path,
          undefined,
          auth,
        );
        if (!pull.ok) return sent(false, pull.text);
        if (account.kind !== "github") {
          const title = draftTitle(pull.json.title ?? "", draft, "WIP: ");
          return send(fetchFn, account, auth, "PATCH", path, { title });
        }
        if (!pull.json.node_id) return sent(false, "Could not read this pull request's id");
        // REST has no draft switch; GitHub only offers it in GraphQL.
        const field = draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
        return graphql(
          `mutation($id: ID!) { ${field}(input: { pullRequestId: $id }) { clientMutationId } }`,
          { id: pull.json.node_id },
        );
      }),
  ]);
}

export async function createGithubIssue(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: Target | [GitForgeAccount, string, string],
  input: CreateIssueInput,
): Promise<{ number: number }> {
  const { ok, status, json, text } = await forgeJson<{ number?: number }>(
    fetchFn,
    account,
    `/repos/${owner}/${repo}/issues`,
    {
      method: "POST",
      body: JSON.stringify({
        title: input.title,
        body: input.body ?? "",
        // Gitea wants label ids here, not names.
        ...(account.kind === "github" && input.labels?.length ? { labels: input.labels } : {}),
      }),
    },
    githubHeaders(account),
  );
  if (!ok || !json.number) throw fail({ status } as Response, text);
  return { number: json.number };
}

export function setGithubIssueState(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  state: IssueState,
): Promise<Sent> {
  return send(
    fetchFn,
    account,
    githubHeaders(account),
    "PATCH",
    `/repos/${owner}/${repo}/issues/${number}`,
    { state },
  );
}

export function replyGithub(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  threadId: string,
  body: string,
): Promise<Sent> {
  return send(
    fetchFn,
    account,
    githubHeaders(account),
    "POST",
    `/repos/${owner}/${repo}/pulls/${number}/comments/${encodeURIComponent(threadId)}/replies`,
    { body },
  );
}

type GithubReviewRow = {
  id?: number;
  state?: string;
  body?: string;
  submitted_at?: string;
  user?: { login?: string } | null;
};

/** Reviews on a pull, oldest first. Empty when the forge refuses: the pull still loads. */
export async function githubReviews(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
): Promise<PullReview[]> {
  const res = await forgeJson<GithubReviewRow[]>(
    fetchFn,
    account,
    `/repos/${owner}/${repo}/pulls/${number}/reviews?per_page=100`,
    undefined,
    githubHeaders(account),
  ).catch(() => undefined);
  if (!res?.ok || !Array.isArray(res.json)) return [];
  return res.json.flatMap((row): PullReview[] => {
    const state = githubReviewState(row.state);
    if (!row.id || !state) return [];
    // A line comment on its own arrives as an empty review; the comment itself says it all.
    if (state === "commented" && !row.body?.trim()) return [];
    return [
      {
        id: String(row.id),
        state,
        ...(row.user?.login ? { author: row.user.login } : {}),
        ...(row.body?.trim() ? { body: row.body } : {}),
        ...(row.submitted_at ? { createdAt: row.submitted_at } : {}),
      },
    ];
  });
}

function githubReviewState(state?: string): PullReviewState | undefined {
  switch ((state ?? "").toUpperCase()) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
    case "REQUEST_CHANGES":
      return "changes_requested";
    case "COMMENTED":
    case "COMMENT":
      return "commented";
    case "DISMISSED":
      return "dismissed";
    default:
      return undefined;
  }
}

export function githubMergeable(input: {
  mergeable?: boolean | null;
  mergeable_state?: string;
}): PullMergeable {
  if (input.mergeable === false || input.mergeable_state === "dirty") return "conflicts";
  if (input.mergeable_state === "blocked") return "blocked";
  if (input.mergeable_state === "behind") return "behind";
  return input.mergeable === true ? "clean" : "unknown";
}

// GitLab ----------------------------------------------------------------------------------------

export async function updateGitlabPull(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  input: PatchPullInput,
): Promise<Sent> {
  const path = `/projects/${gitlabProject(owner, repo)}/merge_requests/${number}`;
  const draft = input.draft;
  return inOrder([
    input.state &&
      (() =>
        send(fetchFn, account, gitlabAuthHeaders, "PUT", path, {
          state_event: input.state === "closed" ? "close" : "reopen",
        })),
    draft !== undefined &&
      (async () => {
        const mr = await forgeJson<{ title?: string }>(
          fetchFn,
          account,
          path,
          undefined,
          gitlabAuthHeaders,
        );
        if (!mr.ok) return sent(false, mr.text);
        const title = draftTitle(mr.json.title ?? "", draft, "Draft: ");
        return send(fetchFn, account, gitlabAuthHeaders, "PUT", path, { title });
      }),
  ]);
}

export async function createGitlabIssue(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: [GitForgeAccount, string, string],
  input: CreateIssueInput,
): Promise<{ number: number }> {
  const { ok, status, json, text } = await forgeJson<{ iid?: number }>(
    fetchFn,
    account,
    `/projects/${gitlabProject(owner, repo)}/issues`,
    {
      method: "POST",
      body: JSON.stringify({
        title: input.title,
        description: input.body ?? "",
        ...(input.labels?.length ? { labels: input.labels.join(",") } : {}),
      }),
    },
    gitlabAuthHeaders,
  );
  if (!ok || !json.iid) throw fail({ status } as Response, text);
  return { number: json.iid };
}

export function setGitlabIssueState(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  state: IssueState,
): Promise<Sent> {
  return send(
    fetchFn,
    account,
    gitlabAuthHeaders,
    "PUT",
    `/projects/${gitlabProject(owner, repo)}/issues/${number}`,
    { state_event: state === "closed" ? "close" : "reopen" },
  );
}

export async function gitlabReviews(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
): Promise<PullReview[]> {
  const res = await forgeJson<{ approved_by?: Array<{ user?: { username?: string } }> }>(
    fetchFn,
    account,
    `/projects/${gitlabProject(owner, repo)}/merge_requests/${number}/approvals`,
    undefined,
    gitlabAuthHeaders,
  ).catch(() => undefined);
  if (!res?.ok || !Array.isArray(res.json.approved_by)) return [];
  return res.json.approved_by.flatMap((row): PullReview[] =>
    row.user?.username
      ? [{ id: `approved:${row.user.username}`, author: row.user.username, state: "approved" }]
      : [],
  );
}

export function gitlabMergeable(input: {
  detailed_merge_status?: string;
  merge_status?: string;
  has_conflicts?: boolean;
}): PullMergeable {
  const detail = input.detailed_merge_status ?? "";
  if (input.has_conflicts || detail === "conflict" || detail === "broken_status")
    return "conflicts";
  if (detail === "need_rebase") return "behind";
  if (detail === "mergeable") return "clean";
  if (!detail) return input.merge_status === "can_be_merged" ? "clean" : "unknown";
  return ["checking", "unchecked", "preparing", "approvals_syncing"].includes(detail)
    ? "unknown"
    : "blocked";
}

// Bitbucket -------------------------------------------------------------------------------------

export async function updateBitbucketPull(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  input: PatchPullInput,
): Promise<Sent> {
  const path = `/repositories/${owner}/${repo}/pullrequests/${number}`;
  if (input.state === "open") {
    return sent(false, "Bitbucket can't reopen a declined pull request. Open a new one instead.");
  }
  return inOrder([
    input.state === "closed" &&
      (() => send(fetchFn, account, bitbucketAuthHeaders, "POST", `${path}/decline`, {})),
    input.draft !== undefined &&
      (async () => {
        // An update must carry the title.
        const pull = await forgeJson<{ title?: string }>(
          fetchFn,
          account,
          path,
          undefined,
          bitbucketAuthHeaders,
        );
        if (!pull.ok) return sent(false, pull.text);
        return send(fetchFn, account, bitbucketAuthHeaders, "PUT", path, {
          title: pull.json.title,
          draft: input.draft,
        });
      }),
  ]);
}

export async function createBitbucketIssue(
  fetchFn: ForgeFetcher,
  [account, owner, repo]: [GitForgeAccount, string, string],
  input: CreateIssueInput,
): Promise<{ number: number }> {
  const { ok, status, json, text } = await forgeJson<{ id?: number }>(
    fetchFn,
    account,
    `/repositories/${owner}/${repo}/issues`,
    {
      method: "POST",
      body: JSON.stringify({ title: input.title, content: { raw: input.body ?? "" } }),
    },
    bitbucketAuthHeaders,
  );
  if (!ok || !json.id) throw fail({ status } as Response, text);
  return { number: json.id };
}

export function setBitbucketIssueState(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  state: IssueState,
): Promise<Sent> {
  return send(
    fetchFn,
    account,
    bitbucketAuthHeaders,
    "PUT",
    `/repositories/${owner}/${repo}/issues/${number}`,
    { state: state === "closed" ? "resolved" : "open" },
  );
}

export function bitbucketReviews(
  participants:
    | Array<{
        approved?: boolean;
        state?: string | null;
        participated_on?: string | null;
        user?: { display_name?: string; nickname?: string };
      }>
    | undefined,
): PullReview[] {
  return (participants ?? []).flatMap((row): PullReview[] => {
    const author = row.user?.nickname || row.user?.display_name;
    const state =
      row.approved || row.state === "approved"
        ? "approved"
        : row.state === "changes_requested"
          ? "changes_requested"
          : undefined;
    if (!author || !state) return [];
    return [
      {
        id: `${state}:${author}`,
        author,
        state,
        ...(row.participated_on ? { createdAt: row.participated_on } : {}),
      },
    ];
  });
}

// Azure DevOps ----------------------------------------------------------------------------------

export async function updateAzurePull(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  input: PatchPullInput,
): Promise<Sent> {
  const { ok, text } = await azJson(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/pullrequests/${number}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        ...(input.state ? { status: input.state === "closed" ? "abandoned" : "active" } : {}),
        ...(input.draft === undefined ? {} : { isDraft: input.draft }),
      }),
    },
  );
  return sent(ok, text);
}

export async function voteAzure(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  event: "APPROVE" | "REQUEST_CHANGES",
): Promise<Sent> {
  const me = await azJson<{ authenticatedUser?: { id?: string } }>(
    fetchFn,
    account,
    `/${orgOf(account, owner).org}/_apis/connectionData`,
  );
  const id = me.json.authenticatedUser?.id;
  if (!me.ok || !id) return sent(false, "Could not tell which Azure DevOps user this token is for");
  const { ok, text } = await azJson(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/pullRequests/${number}/reviewers/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify({ vote: event === "APPROVE" ? 10 : -5 }) },
  );
  return sent(ok, text);
}

export async function replyAzure(
  fetchFn: ForgeFetcher,
  [account, owner, repo, number]: Target,
  threadId: string,
  body: string,
): Promise<Sent> {
  const { ok, text } = await azJson(
    fetchFn,
    account,
    `${repoPath(account, owner, repo)}/pullRequests/${number}/threads/${encodeURIComponent(threadId)}/comments`,
    {
      method: "POST",
      body: JSON.stringify({ parentCommentId: 1, content: body, commentType: 1 }),
    },
  );
  return sent(ok, text);
}

export function azureReviews(
  reviewers:
    | Array<{ displayName?: string; uniqueName?: string; vote?: number; isContainer?: boolean }>
    | undefined,
): PullReview[] {
  return (reviewers ?? []).flatMap((row): PullReview[] => {
    const author = row.displayName || row.uniqueName;
    const vote = row.vote ?? 0;
    if (!author || !vote || row.isContainer) return [];
    const state = vote > 0 ? "approved" : "changes_requested";
    return [{ id: `${state}:${author}`, author, state }];
  });
}

export function azureMergeable(status?: string): PullMergeable {
  if (status === "succeeded") return "clean";
  if (status === "conflicts") return "conflicts";
  if (status === "rejectedByPolicy" || status === "failure") return "blocked";
  return "unknown";
}
