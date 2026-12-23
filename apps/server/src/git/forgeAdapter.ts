import type { SarifUploadInput } from "./forgeCodeScanning.js";
import type {
  CiCheckAttempt,
  CiCheckRun,
  ForgeRepoHint,
  GitForgeAccount,
  CreateIssueInput,
  IssueDetail,
  IssueState,
  IssueListState,
  IssueRef,
  PullComment,
  PullCommit,
  PullFile,
  PatchPullInput,
  PullListState,
  PullMergeMethod,
  PullRequestDetail,
  PullRequestRef,
  RepoBranchList,
  RepoTree,
  RepoAbout,
} from "@locus/shared";

export interface RecentCommitsInput {
  ref: string;
  path?: string;
  max: number;
}

export interface CreatePullInput {
  title: string;
  body?: string;
  head: string;
  base: string;
  draft?: boolean;
}

export interface PostCommentInput {
  body: string;
  path?: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
}

export interface PostIssueCommentInput {
  body: string;
}

export interface ReviewCommentInput {
  path: string;
  /** The commented line, or the last line of a range. */
  line: number;
  /** First line of a multi-line comment, below `line`. Forges without ranges comment on `line`. */
  startLine?: number;
  body: string;
  side?: "LEFT" | "RIGHT";
}

export interface PostReviewInput {
  body: string;
  event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
  comments?: ReviewCommentInput[];
  /**
   * The commit the review was written against. GitHub, Gitea and Forgejo anchor inline comments
   * there (`commit_id`), so a push while the review ran can't shift them onto other lines.
   */
  commitId?: string;
}

export interface CreatedPull {
  number: number;
  title: string;
  url: string;
  state?: string;
}

/** One file written on a new branch cut from `base` (`commitFileToNewBranch`). */
export interface CommitFileInput {
  branch: string;
  base: string;
  path: string;
  content: string;
  message: string;
  /** The caller found no such file on `base`: fail instead of overwriting one it couldn't read. */
  expectNew?: boolean;
}

/** Largest file `readFile` returns; bigger files read as undefined. */
export const READ_FILE_MAX_BYTES = 256 * 1024;

/**
 * What the benchmark builds a case from (`reviewHistory`): a PR's inline review comments with the
 * commit each was made on (`commitId`) and its line there (`originalLine`), and its commits oldest
 * first with their parents.
 */
export interface PullReviewHistory {
  title?: string;
  author?: string;
  comments: PullComment[];
  commits: PullCommit[];
  /** The PR's base commit when the oldest commit's parent isn't known (a long commit list). */
  baseSha?: string;
}

/** First comment of a review thread, as `resolveReviewThreads` shows it to `pick`. */
export interface ReviewThreadInfo {
  path?: string;
  line?: number;
  body: string;
  author?: string;
}

/** An inline review comment with the 👍 / 👎 reactions on it, for `reviewCommentReactions`. */
export interface ReviewCommentReactions {
  commentId: string;
  body: string;
  path?: string;
  line?: number;
  author?: string;
  /** Commit the comment was posted on (GitHub `original_commit_id`, GitLab `position.head_sha`). */
  commitId?: string;
  reactions: Array<{ user: string; vote: "up" | "down"; bot?: boolean }>;
}

/** A named status on one commit (`setCommitStatus`). */
export interface CommitStatusInput {
  sha: string;
  state: "pending" | "success" | "failure";
  /** The status name branch protection requires (GitHub `context`, GitLab `name`, Bitbucket `key`). */
  context: string;
  description: string;
  targetUrl?: string;
  /** Used where a forge requires a URL and `targetUrl` is unset (Bitbucket): the PR. */
  fallbackUrl?: string;
  /** The PR the commit heads. Azure DevOps sets a PR status (what branch policy reads) with it. */
  number?: number;
}

/** Inline comments whose reactions `reviewCommentReactions` reads at most, per call. */
export const REVIEW_COMMENT_REACTIONS_MAX = 20;

export interface ForgeAdapter {
  listRepos(account: GitForgeAccount): Promise<ForgeRepoHint[]>;
  /** Description, license, stars, README excerpt. Optional: only GitHub-compatible forges. */
  about?(account: GitForgeAccount, owner: string, repo: string): Promise<RepoAbout>;
  listPulls(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    state: PullListState,
  ): Promise<Omit<PullRequestRef, "repoId">[]>;
  getPull(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
  ): Promise<Omit<PullRequestDetail, "repoId">>;
  createPull(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: CreatePullInput,
  ): Promise<CreatedPull>;
  postComment(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    input: PostCommentInput,
  ): Promise<{ ok: boolean; output: string }>;
  listIssues(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    state: IssueListState,
  ): Promise<Omit<IssueRef, "repoId">[]>;
  getIssue(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
  ): Promise<Omit<IssueDetail, "repoId">>;
  postIssueComment(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    input: PostIssueCommentInput,
  ): Promise<{ ok: boolean; output: string }>;
  /** `httpStatus`: the HTTP status, where the forge's adapter reports it. */
  postReview(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    input: PostReviewInput,
  ): Promise<{ ok: boolean; output: string; httpStatus?: number }>;
  /**
   * The bodies of the reviews already on a pull, newest last (at most 100). Optional: GitHub,
   * Gitea and Forgejo. Lets a retried post see that an earlier attempt went through after all.
   */
  reviewBodies?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
  ): Promise<string[]>;
  merge(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    method?: PullMergeMethod,
  ): Promise<{ ok: boolean; output: string }>;
  /** Optional: Azure DevOps, where a review's verdict is a vote of its own. */
  vote?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    event: "APPROVE" | "REQUEST_CHANGES",
  ): Promise<{ ok: boolean; output: string }>;
  /** Close or reopen a pull, or move it in or out of draft. */
  updatePull?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    input: PatchPullInput,
  ): Promise<{ ok: boolean; output: string }>;
  /** Answer an inline review comment in its thread. Optional: GitHub and Azure DevOps. */
  replyToComment?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    threadId: string,
    body: string,
  ): Promise<{ ok: boolean; output: string }>;
  /** Optional: every forge but Azure DevOps, whose work items are not git issues. */
  createIssue?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: CreateIssueInput,
  ): Promise<{ number: number }>;
  setIssueState?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    state: IssueState,
  ): Promise<{ ok: boolean; output: string }>;
  /** Every path at `ref`. */
  listTree?(account: GitForgeAccount, owner: string, repo: string, ref: string): Promise<RepoTree>;
  /** Newest commits on `ref`, or those that touched `path`. Newest first. */
  recentCommits?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: RecentCommitsInput,
  ): Promise<PullCommit[]>;
  setFileViewed?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    path: string,
    viewed: boolean,
  ): Promise<{ ok: boolean; output: string }>;
  latestCommitSha(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    ref: string,
  ): Promise<string | undefined>;
  latestOpenPullCursor(
    account: GitForgeAccount,
    owner: string,
    repo: string,
  ): Promise<string | undefined>;
  listBranches(account: GitForgeAccount, owner: string, repo: string): Promise<RepoBranchList>;
  /**
   * Files changed from `base` to `head`, when `base` is an ancestor of `head`. Undefined when it
   * is not (force-push, rebase) or the forge can't tell. Optional: GitHub, GitLab, Bitbucket,
   * Gitea / Forgejo and Azure DevOps (the last two read and diff each file).
   */
  compareCommits?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    base: string,
    head: string,
  ): Promise<PullFile[] | undefined>;
  /**
   * Commits on branch `ref` from `since` to `until` (ISO times), oldest first, at most `max`
   * (one page). Optional: GitHub. Benchmark builds read reverts and fixes of a merged PR here.
   */
  listCommits?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: { ref: string; since: string; until?: string; max: number },
  ): Promise<PullCommit[]>;
  /**
   * Text of one file at a ref, or undefined when it doesn't exist or exceeds
   * `READ_FILE_MAX_BYTES`. Optional: GitHub-compatible forges, GitLab, Bitbucket, Azure DevOps.
   */
  readFile?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<string | undefined>;
  /**
   * Resolve the open review threads on a pull whose first comment `pick` selects. Returns how many
   * were resolved. Optional: GitHub (GraphQL) and GitLab (discussions).
   */
  resolveReviewThreads?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    pick: (thread: ReviewThreadInfo) => boolean,
  ): Promise<number>;
  /**
   * 👍 / 👎 reactions on the inline review comments of a pull that `pick` selects (at most
   * `REVIEW_COMMENT_REACTIONS_MAX`). Optional: GitHub (comment reactions) and GitLab (award emoji
   * on notes).
   */
  reviewCommentReactions?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
    pick: (comment: ReviewThreadInfo) => boolean,
  ): Promise<ReviewCommentReactions[]>;
  /**
   * Create `branch` from `base` and commit one file (created or replaced) on it. Optional:
   * GitHub, GitLab, Gitea / Forgejo, Bitbucket and Azure DevOps. Throws on failure, including when the branch
   * already exists.
   */
  commitFileToNewBranch?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: CommitFileInput,
  ): Promise<void>;
  /**
   * Inline review comments pinned to commits, and commits with parents, for building benchmark
   * cases from history. Optional: GitHub, GitLab, Bitbucket, Gitea / Forgejo and Azure DevOps.
   */
  reviewHistory?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    number: number,
  ): Promise<PullReviewHistory>;
  /**
   * Set a named status on a commit. Optional: GitHub, Gitea / Forgejo, GitLab, Bitbucket and
   * Azure DevOps (a PR status when `number` is set).
   * Throws on failure (a token without status permission answers 403 / 404).
   */
  setCommitStatus?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: CommitStatusInput,
  ): Promise<void>;
  /** Upload a SARIF log to code scanning. Optional: GitHub only. Throws on failure. */
  uploadSarif?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: SarifUploadInput,
  ): Promise<{ id?: string }>;
  /** CI jobs / check runs for a pull head. Forges without it fall back to `getPull().checks`. */
  listCheckRuns?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    input: { number: number; headSha: string },
  ): Promise<CiCheckRun[]>;
  /** Raw job log (or check output) for one run. Returns a note instead of throwing. */
  fetchCheckLog?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    run: CiCheckRun,
  ): Promise<{ text?: string; note?: string }>;
  /** Every run of every check at a commit, re-runs included. Optional: GitHub and GitLab. */
  listCheckAttempts?(
    account: GitForgeAccount,
    owner: string,
    repo: string,
    sha: string,
  ): Promise<CiCheckAttempt[]>;
}
