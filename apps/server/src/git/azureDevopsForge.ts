import {
  mergeRepoBranches,
  type ForgeRepoHint,
  type GitForgeAccount,
  type IssueDetail,
  type IssueListState,
  type IssueRef,
  type PullListState,
  type PullRequestRef,
  type RepoBranchList,
} from "@locus/shared";
import { fail, pullFlags, type ForgeFetcher } from "./forgeHttp.js";
import { azJson, azPath, azurePullUrl, orgOf, refName, repoPath } from "./azureDevopsHttp.js";
import {
  azureReviewHistory,
  azureThreadComments,
  commitAzureFileToNewBranch,
  compareAzureCommits,
  listAzurePullCommits,
  listAzureThreads,
  postAzureReview,
  readAzureFile,
  setAzureStatus,
} from "./azureDevopsReview.js";
import { azureRecentCommits, azureTree } from "./forgeBrowse.js";
import {
  azureMergeable,
  azureReviews,
  replyAzure,
  updateAzurePull,
  voteAzure,
} from "./forgeManage.js";
import type {
  CreatePullInput,
  CreatedPull,
  ForgeAdapter,
  PostCommentInput,
  PostIssueCommentInput,
  PostReviewInput,
} from "./forgeAdapter.js";

type AzRepo = {
  id?: string;
  name?: string;
  remoteUrl?: string;
  webUrl?: string;
  defaultBranch?: string;
  project?: { name?: string; id?: string };
  isDisabled?: boolean;
};

type AzPull = {
  pullRequestId?: number;
  title?: string;
  description?: string;
  status?: string;
  isDraft?: boolean;
  url?: string;
  creationDate?: string;
  closedDate?: string;
  createdBy?: { displayName?: string; uniqueName?: string };
  sourceRefName?: string;
  targetRefName?: string;
  lastMergeSourceCommit?: { commitId?: string };
  lastMergeTargetCommit?: { commitId?: string };
  lastMergeCommit?: { commitId?: string };
  repository?: { name?: string; webUrl?: string; project?: { name?: string } };
  labels?: Array<{ name?: string; active?: boolean }>;
  mergeStatus?: string;
  reviewers?: Array<{
    displayName?: string;
    uniqueName?: string;
    vote?: number;
    isContainer?: boolean;
  }>;
};

function mapPull(
  account: GitForgeAccount,
  owner: string,
  repo: string,
  row: AzPull,
): Omit<PullRequestRef, "repoId"> | undefined {
  const number = row.pullRequestId;
  if (!number) return undefined;
  const flags = pullFlags({
    state: row.status,
    merged: (row.status ?? "").toLowerCase() === "completed",
    draft: row.isDraft,
  });
  return {
    forge: "azuredevops",
    number,
    title: row.title || `#${number}`,
    state: flags.state,
    headRef: refName(row.sourceRefName),
    baseRef: refName(row.targetRefName),
    headSha: row.lastMergeSourceCommit?.commitId ?? "",
    // `url` in the REST answer is the API's; the web link is what a PR link parses from.
    url: azurePullUrl(account, owner, repo, number),
    author: row.createdBy?.displayName,
    draft: flags.draft,
    createdAt: row.creationDate,
    updatedAt: row.closedDate ?? row.creationDate ?? new Date().toISOString(),
  };
}

function azureLineContext(path: string, line: number, side?: "LEFT" | "RIGHT") {
  const at = { line, offset: 1 };
  return {
    filePath: `/${azPath(path)}`,
    ...(side === "LEFT"
      ? { leftFileStart: at, leftFileEnd: at }
      : { rightFileStart: at, rightFileEnd: at }),
  };
}

export function createAzureDevOpsForgeAdapter(fetchFn: ForgeFetcher): ForgeAdapter {
  return {
    async listRepos(account: GitForgeAccount): Promise<ForgeRepoHint[]> {
      const { org } = orgOf(account, "");
      const path = org ? `/${org}/_apis/git/repositories` : "/_apis/git/repositories";
      const { ok, json, text } = await azJson<{ value?: AzRepo[] }>(fetchFn, account, path);
      if (!ok || !Array.isArray(json.value)) throw fail({ status: 400 } as Response, text);
      return json.value.flatMap((row) => {
        const project = row.project?.name;
        const name = row.name;
        const url = row.remoteUrl || row.webUrl;
        if (!project || !name || !url || row.isDisabled) return [];
        return [
          {
            forge: "azuredevops" as const,
            accountId: account.id,
            accountName: account.name,
            owner: org ? `${org}/${project}` : project,
            name,
            url,
            defaultBranch: refName(row.defaultBranch) || undefined,
          },
        ];
      });
    },

    async listPulls(account, owner, repo, state: PullListState) {
      const qs =
        state === "all" ? "?searchCriteria.status=all&$top=50" : "?searchCriteria.status=active";
      const { ok, json, text } = await azJson<{ value?: AzPull[] }>(
        fetchFn,
        account,
        `${repoPath(account, owner, repo)}/pullrequests${qs}`,
      );
      if (!ok || !Array.isArray(json.value)) throw fail({ status: 400 } as Response, text);
      return json.value.flatMap((row) => mapPull(account, owner, repo, row) ?? []);
    },

    async getPull(account, owner, repo, number) {
      const { ok, json, text } = await azJson<AzPull>(
        fetchFn,
        account,
        `${repoPath(account, owner, repo)}/pullrequests/${number}`,
      );
      if (!ok) throw fail({ status: 400 } as Response, text);
      const summary = mapPull(account, owner, repo, json);
      if (!summary) throw fail({ status: 400 } as Response, text || "Pull request not found");
      const head = json.lastMergeSourceCommit?.commitId;
      const target = json.lastMergeTargetCommit?.commitId;
      const [threads, commits, files] = await Promise.all([
        listAzureThreads(fetchFn, account, owner, repo, number).catch(() => []),
        listAzurePullCommits(fetchFn, account, owner, repo, number).catch(() => []),
        // Azure has no PR diff endpoint: the changes from the merge base, each file diffed here.
        head && target
          ? compareAzureCommits(fetchFn, account, owner, repo, target, head, {
              ancestorOnly: false,
            }).catch(() => undefined)
          : undefined,
      ]);
      const merged = (json.status ?? "").toLowerCase() === "completed";
      return {
        ...summary,
        body: json.description ?? "",
        labels: (json.labels ?? []).flatMap((row) =>
          row.active !== false && row.name?.trim() ? [row.name.trim()] : [],
        ),
        ...(merged && json.closedDate ? { mergedAt: json.closedDate } : {}),
        ...(merged && json.lastMergeCommit?.commitId
          ? { mergeCommitSha: json.lastMergeCommit.commitId }
          : {}),
        files: files ?? [],
        comments: azureThreadComments(threads),
        commits,
        checks: [],
        reviews: azureReviews(json.reviewers),
        ...(summary.state === "open" || summary.state === "draft"
          ? { mergeable: azureMergeable(json.mergeStatus) }
          : {}),
      };
    },

    async createPull(account, owner, repo, input: CreatePullInput): Promise<CreatedPull> {
      const { ok, json, text } = await azJson<AzPull>(
        fetchFn,
        account,
        `${repoPath(account, owner, repo)}/pullrequests`,
        {
          method: "POST",
          body: JSON.stringify({
            sourceRefName: input.head.startsWith("refs/") ? input.head : `refs/heads/${input.head}`,
            targetRefName: input.base.startsWith("refs/") ? input.base : `refs/heads/${input.base}`,
            title: input.title,
            description: input.body ?? "",
            isDraft: Boolean(input.draft),
          }),
        },
      );
      if (!ok || !json.pullRequestId) throw fail({ status: 400 } as Response, text);
      return {
        number: json.pullRequestId,
        title: json.title || input.title,
        url: azurePullUrl(account, owner, repo, json.pullRequestId),
        state: json.status,
      };
    },

    async postComment(account, owner, repo, number, input: PostCommentInput) {
      const { ok, text } = await azJson(
        fetchFn,
        account,
        `${repoPath(account, owner, repo)}/pullrequests/${number}/threads`,
        {
          method: "POST",
          body: JSON.stringify({
            comments: [{ parentCommentId: 0, content: input.body, commentType: 1 }],
            status: 1,
            ...(input.path && input.line
              ? { threadContext: azureLineContext(input.path, input.line, input.side) }
              : {}),
          }),
        },
      );
      return { ok, output: ok ? "Posted comment" : text.slice(0, 4000) };
    },

    async listIssues(_account, _owner, _repo, _state: IssueListState) {
      return [] as Omit<IssueRef, "repoId">[];
    },

    async getIssue(_account, _owner, _repo, number): Promise<Omit<IssueDetail, "repoId">> {
      throw new Error(`Azure DevOps work items are not mapped as git issues (${number})`);
    },

    async postIssueComment(_account, _owner, _repo, _number, _input: PostIssueCommentInput) {
      return { ok: false, output: "Azure DevOps work-item comments are not supported" };
    },

    postReview: (account, owner, repo, number, input: PostReviewInput) =>
      postAzureReview(fetchFn, account, owner, repo, number, input),

    readFile: (account, owner, repo, path, ref) =>
      readAzureFile(fetchFn, account, owner, repo, path, ref),

    compareCommits: (account, owner, repo, base, head) =>
      compareAzureCommits(fetchFn, account, owner, repo, base, head),

    setCommitStatus: (account, owner, repo, input) =>
      setAzureStatus(fetchFn, account, owner, repo, input),

    commitFileToNewBranch: (account, owner, repo, input) =>
      commitAzureFileToNewBranch(fetchFn, account, owner, repo, input),

    reviewHistory: (account, owner, repo, number) =>
      azureReviewHistory(fetchFn, account, owner, repo, number),

    vote: (account, owner, repo, number, event) =>
      voteAzure(fetchFn, [account, owner, repo, number], event),

    updatePull: (account, owner, repo, number, input) =>
      updateAzurePull(fetchFn, [account, owner, repo, number], input),

    replyToComment: (account, owner, repo, number, threadId, body) =>
      replyAzure(fetchFn, [account, owner, repo, number], threadId, body),

    listTree: (account, owner, repo, ref) => azureTree(fetchFn, [account, owner, repo], ref),

    recentCommits: (account, owner, repo, input) =>
      azureRecentCommits(fetchFn, [account, owner, repo], input),

    async merge(account, owner, repo, number, method) {
      const current = await azJson<AzPull>(
        fetchFn,
        account,
        `${repoPath(account, owner, repo)}/pullrequests/${number}`,
      );
      if (!current.ok) throw fail({ status: 400 } as Response, current.text);
      const { ok, text } = await azJson(
        fetchFn,
        account,
        `${repoPath(account, owner, repo)}/pullrequests/${number}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            status: "completed",
            lastMergeSourceCommit: current.json.lastMergeSourceCommit,
            ...(method
              ? {
                  completionOptions: {
                    mergeStrategy: method === "merge" ? "noFastForward" : method,
                  },
                }
              : {}),
          }),
        },
      );
      return { ok, output: ok ? `Merged #${number}` : text.slice(0, 4000) };
    },

    async latestCommitSha(account, owner, repo, ref) {
      const { ok, json } = await azJson<{ commitId?: string }>(
        fetchFn,
        account,
        `${repoPath(account, owner, repo)}/commits/${encodeURIComponent(refName(ref) || ref)}`,
      );
      return ok ? json.commitId : undefined;
    },

    async latestOpenPullCursor(account, owner, repo) {
      const rows = await this.listPulls(account, owner, repo, "open");
      const first = rows[0];
      return first ? `${first.number}:${first.updatedAt}` : undefined;
    },

    async listBranches(account, owner, repo): Promise<RepoBranchList> {
      const { ok, json } = await azJson<{
        value?: Array<{ name?: string; isBaseVersion?: boolean }>;
      }>(fetchFn, account, `${repoPath(account, owner, repo)}/refs?filter=heads/`);
      const names = (json.value ?? []).flatMap((row) => {
        const name = refName(row.name);
        return name ? [name] : [];
      });
      const def = names[0];
      return mergeRepoBranches(ok ? names : [], def);
    },
  };
}
