import type { SarifUploadInput } from "./forgeCodeScanning.js";
import {
  forgeLabel,
  formatPrCard,
  parseOwnerRepo,
  type CiCheckAttempt,
  type CiFailureReport,
  type CreateIssueInput,
  type GitForgeAccount,
  type IssueState,
  type PatchPullInput,
  type PullCheck,
  type PullCommit,
  type PullFile,
  type PullMergeMethod,
} from "@locus/shared";
import { buildCiReport } from "./forgeCi.js";
import type {
  CommitFileInput,
  CommitStatusInput,
  CreatedPull,
  ForgeAdapter,
  ReviewCommentReactions,
  PullReviewHistory,
  RecentCommitsInput,
  ReviewThreadInfo,
} from "./forgeAdapter.js";
import { createBitbucketForgeAdapter } from "./bitbucketForge.js";
import {
  assertPrComment,
  filterListedPulls,
  normalizeRef,
  type ForgeFetcher,
} from "./forgeHttp.js";
import { createGithubForgeAdapter } from "./githubForge.js";
import { createGitlabForgeAdapter } from "./gitlabForge.js";
import { createAzureDevOpsForgeAdapter } from "./azureDevopsForge.js";

export type { ForgeFetcher } from "./forgeHttp.js";
export type {
  ForgeAdapter,
  CommitFileInput,
  CommitStatusInput,
  CreatePullInput,
  CreatedPull,
  PostCommentInput,
  PostIssueCommentInput,
  PostReviewInput,
  PullReviewHistory,
  ReviewCommentInput,
  ReviewCommentReactions,
  ReviewThreadInfo,
} from "./forgeAdapter.js";

function selectForgeAdapter(kind: GitForgeAccount["kind"], fetchFn: ForgeFetcher): ForgeAdapter {
  if (kind === "gitlab") return createGitlabForgeAdapter(fetchFn);
  if (kind === "bitbucket") return createBitbucketForgeAdapter(fetchFn);
  if (kind === "azuredevops") return createAzureDevOpsForgeAdapter(fetchFn);
  return createGithubForgeAdapter(fetchFn);
}

const UNSUPPORTED = {
  updatePull: "Changing a pull request",
  createIssue: "Creating issues",
  setIssueState: "Closing or reopening issues",
  listTree: "Browsing files",
  recentCommits: "Reading history",
} satisfies Partial<Record<keyof ForgeAdapter, string>>;

/** An optional adapter call, or a sentence that says which forge can't do it. */
function need<K extends keyof typeof UNSUPPORTED>(
  adapter: ForgeAdapter,
  key: K,
  account: GitForgeAccount,
): NonNullable<ForgeAdapter[K]> {
  const call = adapter[key];
  if (!call) throw new Error(`${UNSUPPORTED[key]} is not supported on ${forgeLabel(account.kind)}`);
  return call;
}

export class ForgeClient {
  private readonly adapters = new Map<GitForgeAccount["kind"], ForgeAdapter>();

  constructor(private readonly fetchFn: ForgeFetcher = fetch) {}

  adapter(account: GitForgeAccount): ForgeAdapter {
    const cached = this.adapters.get(account.kind);
    if (cached) return cached;
    const selected = selectForgeAdapter(account.kind, this.fetchFn);
    this.adapters.set(account.kind, selected);
    return selected;
  }

  async listRepos(account: GitForgeAccount) {
    return this.adapter(account).listRepos(account);
  }

  async listPulls(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    state: Parameters<ForgeAdapter["listPulls"]>[3] = "open",
  ) {
    const rows = await this.adapter(account).listPulls(account, owner, repo, state);
    return filterListedPulls(rows, state);
  }

  async getPull(account: GitForgeAccount, owner: string, repo: string, number: number) {
    return this.adapter(account).getPull(account, owner, repo, number);
  }

  async createPull(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: Parameters<ForgeAdapter["createPull"]>[3],
  ) {
    return this.adapter(account).createPull(account, owner, repo, input);
  }

  async postComment(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    input: Parameters<ForgeAdapter["postComment"]>[4],
  ) {
    const body = assertPrComment(input.body);
    return this.adapter(account).postComment(account, owner, repo, number, { ...input, body });
  }

  async listIssues(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    state: Parameters<ForgeAdapter["listIssues"]>[3] = "open",
  ) {
    return this.adapter(account).listIssues(account, owner, repo, state);
  }

  async getIssue(account: GitForgeAccount, owner: string, repo: string, number: number) {
    return this.adapter(account).getIssue(account, owner, repo, number);
  }

  async postIssueComment(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    input: Parameters<ForgeAdapter["postIssueComment"]>[4],
  ) {
    const body = assertPrComment(input.body);
    return this.adapter(account).postIssueComment(account, owner, repo, number, { body });
  }

  async postReview(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    input: Parameters<ForgeAdapter["postReview"]>[4],
  ) {
    // An approval, or a review that carries line comments, can stand without a summary.
    const optional = input.event === "APPROVE" || Boolean(input.comments?.length);
    const body = optional && !input.body.trim() ? "" : assertPrComment(input.body);
    return this.adapter(account).postReview(account, owner, repo, number, { ...input, body });
  }

  /** Bodies of the pull's reviews; [] on forges that can't list them. Throws on a failed read. */
  async reviewBodies(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
  ): Promise<string[]> {
    const adapter = this.adapter(account);
    return adapter.reviewBodies ? adapter.reviewBodies(account, owner, repo, number) : [];
  }

  async merge(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    method?: PullMergeMethod,
  ) {
    return this.adapter(account).merge(account, owner, repo, number, method);
  }

  /**
   * Record a person's approval or request for changes where a review alone doesn't (Azure DevOps
   * keeps votes apart from comments). Undefined on every other forge.
   */
  async vote(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    event: "APPROVE" | "REQUEST_CHANGES",
  ) {
    return this.adapter(account).vote?.(account, owner, repo, number, event);
  }

  /** Close, reopen, or switch a pull between draft and ready. */
  async updatePull(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    input: PatchPullInput,
  ) {
    return need(this.adapter(account), "updatePull", account)(account, owner, repo, number, input);
  }

  /** Answer in an inline thread; undefined on forges that thread by line instead. */
  async replyToComment(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    threadId: string,
    body: string,
  ) {
    return this.adapter(account).replyToComment?.(
      account,
      owner,
      repo,
      number,
      threadId,
      assertPrComment(body),
    );
  }

  async createIssue(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: CreateIssueInput,
  ): Promise<{ number: number }> {
    return need(this.adapter(account), "createIssue", account)(account, owner, repo, input);
  }

  async setIssueState(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    state: IssueState,
  ) {
    const set = need(this.adapter(account), "setIssueState", account);
    return set(account, owner, repo, number, state);
  }

  /** Every path at `ref`. Throws when the forge refuses, so a refusal never reads as an empty repo. */
  async listTree(account: GitForgeAccount, owner: string, repo: string, ref: string) {
    return need(this.adapter(account), "listTree", account)(account, owner, repo, ref);
  }

  /** Newest commits on a branch, or those that touched one file. */
  async recentCommits(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: RecentCommitsInput,
  ): Promise<PullCommit[]> {
    return need(this.adapter(account), "recentCommits", account)(account, owner, repo, input);
  }

  async setFileViewed(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    path: string,
    viewed: boolean,
  ) {
    const adapter = this.adapter(account);
    if (!adapter.setFileViewed) throw new Error("Viewed files are GitHub-only");
    return adapter.setFileViewed(account, owner, repo, number, path, viewed);
  }

  async lookupPullNumber(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    head?: string,
  ): Promise<number | undefined> {
    const rows = await this.listPulls(account, owner, repo, "open");
    const match = rows.find((row) => !head || row.headRef === head) ?? rows[0];
    return match?.number;
  }

  /** Latest commit SHA for poll adapters. HTTP/parse failure returns undefined. */
  async latestCommitSha(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    ref?: string,
  ): Promise<string | undefined> {
    const branch = normalizeRef(ref) || "HEAD";
    try {
      return await this.adapter(account).latestCommitSha(account, owner, repo, branch);
    } catch {
      return undefined;
    }
  }

  /** Latest open pull cursor (`pr:` / `mr:`) for poll adapters. HTTP/parse failure returns undefined. */
  async latestOpenPullCursor(
    account: GitForgeAccount,
    owner: string,
    repo: string,
  ): Promise<string | undefined> {
    try {
      return await this.adapter(account).latestOpenPullCursor(account, owner, repo);
    } catch {
      return undefined;
    }
  }

  /** Overview facts; undefined when this forge's adapter has none. */
  async about(account: GitForgeAccount, owner: string, repo: string) {
    const adapter = this.adapter(account);
    return adapter.about ? adapter.about(account, owner, repo) : undefined;
  }

  /** Files changed from `base` to `head`; undefined after a force-push or on forges without it. */
  async compareCommits(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    base: string,
    head: string,
  ): Promise<PullFile[] | undefined> {
    const adapter = this.adapter(account);
    if (!adapter.compareCommits) return undefined;
    try {
      return await adapter.compareCommits(account, owner, repo, base, head);
    } catch {
      return undefined;
    }
  }

  /**
   * Commits on branch `ref` between two ISO times, oldest first, at most `max`. Undefined on
   * forges without it; throws on an HTTP failure.
   */
  async listCommits(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: { ref: string; since: string; until?: string; max: number },
  ): Promise<PullCommit[] | undefined> {
    const adapter = this.adapter(account);
    if (!adapter.listCommits) return undefined;
    return adapter.listCommits(account, owner, repo, input);
  }

  /** A file's text at `ref`; undefined when missing, too large, or the forge can't read files. */
  async readFile(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<string | undefined> {
    const adapter = this.adapter(account);
    if (!adapter.readFile) return undefined;
    try {
      return await adapter.readFile(account, owner, repo, path, ref);
    } catch {
      return undefined;
    }
  }

  /** Resolve open review threads `pick` selects; 0 on failure or forges without threads. */
  async resolveReviewThreads(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    pick: (thread: ReviewThreadInfo) => boolean,
  ): Promise<number> {
    const adapter = this.adapter(account);
    if (!adapter.resolveReviewThreads) return 0;
    try {
      return await adapter.resolveReviewThreads(account, owner, repo, number, pick);
    } catch {
      return 0;
    }
  }

  /**
   * 👍 / 👎 on the inline review comments `pick` selects; [] on failure or forges that don't
   * expose comment reactions.
   */
  async reviewCommentReactions(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    pick: (comment: ReviewThreadInfo) => boolean,
  ): Promise<ReviewCommentReactions[]> {
    const adapter = this.adapter(account);
    if (!adapter.reviewCommentReactions) return [];
    try {
      return await adapter.reviewCommentReactions(account, owner, repo, number, pick);
    } catch {
      return [];
    }
  }

  /** Set a named status on a commit. Throws on failure and on forges without statuses. */
  async setCommitStatus(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: CommitStatusInput,
  ): Promise<void> {
    const adapter = this.adapter(account);
    if (!adapter.setCommitStatus) {
      throw new Error(`Commit statuses are not supported on ${account.kind}`);
    }
    await adapter.setCommitStatus(account, owner, repo, input);
  }

  /** Upload a SARIF log to code scanning. Throws on failure and on forges without it. */
  async uploadSarif(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: SarifUploadInput,
  ): Promise<{ id?: string }> {
    const adapter = this.adapter(account);
    if (!adapter.uploadSarif) {
      throw new Error(`Code scanning uploads are not supported on ${account.kind}`);
    }
    return adapter.uploadSarif(account, owner, repo, input);
  }

  /** Create `branch` from `base` with one file written on it. Throws on forges without it. */
  async commitFileToNewBranch(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: CommitFileInput,
  ): Promise<void> {
    const adapter = this.adapter(account);
    if (!adapter.commitFileToNewBranch) {
      throw new Error(`Committing files is not supported on ${account.kind}`);
    }
    await adapter.commitFileToNewBranch(account, owner, repo, input);
  }

  /**
   * A PR's inline review comments pinned to commits and its commits with parents, for building
   * benchmark cases. Undefined on forges whose adapter has no `reviewHistory`.
   */
  async reviewHistory(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
  ): Promise<PullReviewHistory | undefined> {
    const adapter = this.adapter(account);
    if (!adapter.reviewHistory) return undefined;
    return adapter.reviewHistory(account, owner, repo, number);
  }

  async listBranches(account: GitForgeAccount, owner: string, repo: string) {
    return this.adapter(account).listBranches(account, owner, repo);
  }

  /**
   * Failing CI checks for a pull head with condensed job logs. Reads the pull when the head
   * SHA or checks are not passed. Forges without job logs list names and status only.
   */
  async ciReport(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: {
      number: number;
      headSha?: string;
      checks?: PullCheck[];
      check?: string;
      maxChars?: number;
      maxLogs?: number;
    },
  ): Promise<CiFailureReport> {
    let headSha = input.headSha;
    let checks = input.checks;
    if (!headSha || !checks) {
      const pull = await this.getPull(account, owner, repo, input.number);
      headSha = headSha || pull.headSha;
      checks = checks ?? pull.checks;
    }
    const adapter = this.adapter(account);
    return buildCiReport(
      {
        kind: account.kind,
        listCheckRuns: adapter.listCheckRuns
          ? (sha) =>
              adapter.listCheckRuns!(account, owner, repo, { number: input.number, headSha: sha })
          : undefined,
        fetchCheckLog: adapter.fetchCheckLog
          ? (run) => adapter.fetchCheckLog!(account, owner, repo, run)
          : undefined,
      },
      {
        headSha: headSha ?? "",
        checks: checks ?? [],
        check: input.check,
        maxChars: input.maxChars,
        maxLogs: input.maxLogs,
      },
    );
  }

  /**
   * Every run of every check at a commit, re-runs included, for spotting flaky failures.
   * Undefined on forges that can't list them (only GitHub and GitLab can).
   */
  async ciAttempts(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    sha: string,
  ): Promise<CiCheckAttempt[] | undefined> {
    const adapter = this.adapter(account);
    if (!adapter.listCheckAttempts) return undefined;
    return adapter.listCheckAttempts(account, owner, repo, sha);
  }
}

export function createdPullOutput(created: CreatedPull): string {
  return formatPrCard({
    number: created.number,
    title: created.title,
    url: created.url,
    state: created.state,
  });
}

export function requireOwnerRepo(url: string): { owner: string; repo: string } {
  const parsed = parseOwnerRepo(url);
  if (!parsed) throw new Error(`Could not parse repo URL: ${url}`);
  return parsed;
}
