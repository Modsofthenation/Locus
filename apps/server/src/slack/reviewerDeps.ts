/**
 * What `SlackReviewerService` is built from (Slack, forge, completion, budgets, clocks), and the
 * context it hands the thread-watching, auto-review and answer modules so they can reach its
 * queue and Slack posts without the class.
 */
import type { lookupOsvAdvisories } from "./reviewDeps.js";
import type { lookupDependencyLicenses } from "./reviewLicenses.js";
import type {
  AiProvider,
  DailyBudgetStatus,
  ProviderUsage,
  GitForgeAccount,
  LinkedRepo,
  LocusConfig,
  ParsedPullUrl,
  SlackFixFinding,
  SlackReviewer,
  SlackReviewerStatusTemplates,
  TokenUsage,
} from "@locus/shared";
import type { ChatEvent, CompleteRequest, OneShotTraceEvent } from "@locus/providers";
import type { JsonStore } from "../core/store.js";
import type { BudgetSessionRef } from "../core/budgets.js";
import type { ForgeClient } from "../git/forge.js";
import type { SlackGateway } from "./slackGateway.js";
import type { ReviewCheckout, ReviewCheckoutInput } from "./reviewCheckout.js";
import type { ReviewSandboxOptions } from "./reviewSandbox.js";
import type { ReviewAnalyzerInput, ReviewAnalyzerResult } from "./reviewAnalyzers.js";
import type { ReviewProveSandboxFactory } from "./reviewProve.js";
import type { CrossRepoGrep } from "./reviewerCrossRepo.js";
import type { VisualBrowserLauncher } from "./reviewerVisual.js";
import type { DocsDriftGrep } from "./reviewDocsDrift.js";
import type { ReviewJob, AnswerJob, StateFile } from "./reviewerState.js";

export type SlackReviewerSlack = Pick<SlackGateway, "peekHistory" | "replies" | "post" | "react"> &
  /** `upload` posts `visualCheck` screenshots in the thread; without it they aren't posted. */
  Partial<Pick<SlackGateway, "upload" | "update">> &
  /** `status` and `reviewerProbe` are only for the setup health check. */
  Partial<
    Pick<
      SlackGateway,
      | "onChannelMessage"
      | "onReviewerAction"
      | "onReviewerSlash"
      | "onAppHomeOpened"
      | "publishHome"
      | "status"
      | "reviewerProbe"
    >
  >;
/**
 * Everything but `getPull` and `postReview` is optional: without them a review uses the whole
 * diff, no repo guidelines from the forge, no linked issues, no CI logs, and leaves fixed
 * findings' threads open.
 */
export type SlackReviewerForge = Pick<ForgeClient, "getPull" | "postReview"> &
  Partial<
    Pick<
      ForgeClient,
      | "compareCommits"
      | "listCommits"
      | "readFile"
      | "getIssue"
      | "ciReport"
      | "ciAttempts"
      | "latestCommitSha"
      | "resolveReviewThreads"
      | "listPulls"
      | "listRepos"
      | "reviewCommentReactions"
      | "reviewHistory"
      | "reviewBodies"
      | "setCommitStatus"
      | "uploadSarif"
    >
  > &
  /** Only for "Propose as REVIEW.md": branch, commit and open a PR. */
  Partial<Pick<ForgeClient, "listBranches" | "createPull" | "commitFileToNewBranch">>;
/**
 * `workspace`: a CLI agent runs in that checkout instead of an empty scratch folder. `onUsage`
 * gets running token usage, so a review can stop at its cost cap. `onTrace` gets a CLI agent's
 * reasoning and tool calls for the run's trace.
 */
export type SlackReviewerComplete = (
  req: CompleteRequest,
  opts?: {
    workspace?: string;
    onUsage?: (usage: TokenUsage) => void;
    onTrace?: (event: OneShotTraceEvent) => void;
  },
) => AsyncIterable<ChatEvent>;

export interface SlackReviewerDeps {
  slack: SlackReviewerSlack;
  forge?: SlackReviewerForge;
  complete?: SlackReviewerComplete;
  /** Daily spend ledger, so reviewer tokens count against the global budget caps. */
  budgets?: {
    record(ref: BudgetSessionRef, delta: TokenUsage, config: LocusConfig): Promise<void>;
    /** Today's spend and caps, for the provider usage at the end of the usage line. */
    status?(config: LocusConfig): Promise<DailyBudgetStatus>;
  };
  /** Plan usage of an agent CLI's account, shown at the end of the usage line. */
  readProviderUsage?: (provider: AiProvider) => Promise<ProviderUsage>;
  /** Resolve a forge account to one with a fresh token. Tests swap this. */
  freshForgeToken?: (account: GitForgeAccount) => Promise<GitForgeAccount>;
  fetch?: typeof fetch;
  now?: () => number;
  /** CLI prompt ceiling override (tests). Defaults to this OS's command-line limit. */
  cliPromptLimit?: number;
  /** Base interval for reading each channel, replacing Settings → Polling (tests). */
  channelPollMs?: number;
  /** Base interval for checking review threads, replacing Settings → Polling (tests). */
  threadPollMs?: number;
  /** Clone the PR head for a review that looks beyond the diff. Tests swap this. */
  checkout?: (input: ReviewCheckoutInput) => Promise<ReviewCheckout>;
  /** How often a watched thread's PR is checked for merged or closed. Default 10 min. */
  pullStatePollMs?: number;
  /** How often the PR of a thread with a fix loop is checked for the agent's push. Default 2 min. */
  fixLoopPollMs?: number;
  /** Wait before the one automatic retry of a review that failed on a passing error. Default 30 s. */
  retryDelayMs?: number;
  /** Sleep, for the retry wait. Tests swap this. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Run `fn` after `ms`, for a retry the provider asked to come back to later. Default: an
   * unref'd timer the service cancels on `stop()`. Tests swap this.
   */
  later?: (ms: number, fn: () => void) => void;
  /** Base interval for `autoReview` listing open PRs, replacing Settings → Polling (tests). */
  autoReviewPollMs?: number;
  /** CLI sandbox probe, env and spawner for the default `complete`. Tests swap this. */
  cliSandbox?: ReviewSandboxOptions;
  /** 0 ≤ n < 1, for shadow `sampleRate`. Defaults to `Math.random`. Tests swap this. */
  random?: () => number;
  /** Linked repos (Settings → Repos), for their review prompt. Defaults to the store's. */
  linkedRepos?: () => Promise<LinkedRepo[]>;
  /**
   * Start (or reuse) a fix agent on a linked repo's PR with picked findings ("fix #2"): the repos
   * service's `startFixSession`. Without it, fix requests get a reply saying fixing isn't set up.
   */
  startFix?: (
    repoId: string,
    number: number,
    opts: { findings: SlackFixFinding[] },
  ) => Promise<{ session: { id: string; title: string } }>;
  /** Run the operator's Semgrep / ast-grep over a clone (`analyzers`). Tests swap this. */
  analyzers?: (input: ReviewAnalyzerInput) => Promise<ReviewAnalyzerResult>;
  /** Look up the versions a PR adds in OSV (`dependencyAdvisories`). Tests swap this. */
  osv?: typeof lookupOsvAdvisories;
  /** Look up the licences of the packages a PR adds (`dependencyLicenses`). Tests swap this. */
  licenses?: typeof lookupDependencyLicenses;
  /** The no-network container `proveFindings` runs tests in. Defaults to Docker. Tests swap this. */
  prove?: ReviewProveSandboxFactory;
  /** Fetch another linked repo and `git grep` it (`crossRepoImpact`). Tests swap this. */
  crossRepoGrep?: CrossRepoGrep;
  /** The browser `visualCheck` screenshots with. Defaults to Chromium. Tests swap this. */
  visualBrowser?: VisualBrowserLauncher;
  /** `git grep` the review clone's docs (`docsDrift`). Tests swap this. */
  docsDriftGrep?: DocsDriftGrep;
}

/**
 * The parts of `SlackReviewerService` that `reviewerThreads.ts`, `reviewerAutoReview.ts` and
 * `reviewerAnswer.ts` use. The service builds one in its constructor; the sets and maps are its
 * own, shared by reference.
 */
export interface SlackReviewerContext {
  readonly store: JsonStore;
  readonly deps: SlackReviewerDeps;
  readonly forge: SlackReviewerForge;
  now(): number;
  /** Reviews queued or running, by `<reviewer id>:<PR key>` (dry runs add `:dry`). */
  readonly pending: ReadonlySet<string>;
  /** Status lines this process posted, so a reviewer never answers itself. */
  readonly ownPosts: ReadonlySet<string>;
  /** Last `autoReview` poll per reviewer id. */
  readonly lastAutoPoll: Map<string, number>;
  /** Repos each forge account can see (`owner/name`), for `autoReview` globs, by account id. */
  readonly accountRepos: Map<string, { at: number; repos: string[] }>;
  enqueue(job: ReviewJob): Promise<void>;
  enqueueAnswer(job: AnswerJob): void;
  say(
    job: ReviewJob,
    template: keyof SlackReviewerStatusTemplates,
    vars: Record<string, string | number | undefined>,
    prefix?: string,
    /** Block Kit for the rendered text (the final reply's buttons); text only when undefined. */
    blocksFor?: (text: string) => unknown[] | undefined,
  ): Promise<string | undefined>;
  postText(job: ReviewJob, text: string): Promise<string | undefined>;
  postToChannel(reviewer: SlackReviewer, text: string): Promise<string | undefined>;
  /** A reply in a thread of the reviewer's channel (`threadTs` may be a post with no thread yet). */
  postInThread(
    reviewer: SlackReviewer,
    threadTs: string,
    text: string,
  ): Promise<string | undefined>;
  readPull(
    pr: ParsedPullUrl,
  ): Promise<Awaited<ReturnType<SlackReviewerForge["getPull"]>> | undefined>;
  noteSlackError(err: unknown): boolean;
  complete: SlackReviewerComplete;
  forgeAccount(
    config: LocusConfig,
    pr: Pick<ParsedPullUrl, "host" | "repoUrl">,
  ): Promise<GitForgeAccount>;
  loadState(): Promise<StateFile>;
  /** Save the state file (after `loadState` and a change outside the poll loop). */
  saveState(): Promise<void>;
}
