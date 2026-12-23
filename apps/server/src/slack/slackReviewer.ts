import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  activeSlackReviewers,
  type SlackReviewerSlashEvent,
  slackReviewerRecommendations,
  type SlackReviewerRecommendation,
  slackReviewersForWebhookRepo,
  SLACK_REVIEWER_WEBHOOK_FALLBACK_POLL_MS,
  SLACK_REVIEWER_WEBHOOK_LIVE_MS,
  type SlackRepoFix,
  type SlackRepoMiss,
  type SlackRepoNote,
  parsePullUrl,
  renderSlackReviewerStatus,
  slackLongTextBlocks,
  resolveForgeAccount,
  reviewPlural,
  slackReviewerWatchesThreads,
  slackReviewPullKey,
  slackReviewPullLabel,
  type GitForgeAccount,
  type LocusConfig,
  type SlackReviewerMention,
  type ParsedPullUrl,
  type SlackReviewer,
  type SlackReviewerFeedback,
  type SlackReviewerStatusTemplates,
  type SlackReviewActive,
  type SlackReviewTrace,
  type SlackReviewConversation,
  type SlackReviewConversationList,
  SLACK_REVIEW_CHAT_PAGE,
  SLACK_REVIEW_CHAT_QUESTION_MAX,
  SLACK_REVIEW_TRACE_LIMITS,
  type SlackReviewRun,
  type SlackReviewRunsResponse,
  type SlackReviewerApiLogResponse,
  type SlackReviewThread,
  LOCUS_REVIEWER_METADATA,
} from "@locus/shared";
import {
  slackReviewStatsFromRun,
  summarizeSlackReviewStats,
  emptySlackReviewerMetricCounters,
  formatSlackReviewerMetrics,
  observeSlackReviewRun,
  type SlackReviewerMetricCounters,
  SLACK_REVIEW_STATS_DEFAULT_DAYS,
  type SlackReviewerStats,
  type SlackReviewerToday,
  type SlackShadowsResponse,
  type SlackAccuracyWatchResponse,
  type SlackReviewStatsDelta,
  applySlackBenchmarkOverride,
  type SlackBenchmarkOverride,
} from "@locus/shared";
import {
  inSlackReviewerActiveHours,
  nextSlackPollCadence,
  parseSlackReviewerPolling,
  SLACK_POLL_BUSY_GRACE_MS,
  slackPollDue,
  slackPollWaitMs,
  type SlackPollCadence,
  type SlackReviewerPollKind,
  type SlackReviewerPollStatus,
  type SlackReviewerPolling,
} from "@locus/shared";
import { completeOneShot } from "@locus/providers";
import type { JsonStore } from "../core/store.js";
import { ReviewQuotaReader } from "./reviewQuota.js";
import { ForgeClient } from "../git/forge.js";
import { withFreshForgeToken } from "../git/forgeOauth.js";
import {
  loadSlackReviewTrace,
  saveSlackReviewTrace,
  SlackReviewTraceRecorder,
} from "./reviewTrace.js";
import { sweepReviewCheckouts } from "./reviewCheckout.js";
import { reviewCliSpawner } from "./reviewSandbox.js";
import { cliSandboxEnv } from "@locus/shared/cliSandbox";
import type {
  SlackReviewerForge,
  SlackReviewerComplete,
  SlackReviewerContext,
  SlackReviewerDeps,
} from "./reviewerDeps.js";
import {
  type ReviewerState,
  type ThreadEntry,
  type QueuedAnswer,
  type QueuedJob,
  type StateFile,
  type ReviewJob,
  type SlackReviewPin,
  type AnswerJob,
  MAX_RECENT_RUNS,
  MAX_QUEUE_REPLAYS,
  QUEUE_REPLAY_MAX_AGE_MS,
  THREAD_WATCH_MS,
  reviewerStateFor,
  recordReviewerStats,
} from "./reviewerState.js";
import { ReviewerStateStore } from "./reviewerStateStore.js";
import {
  errorText,
  withThread,
  type ReviewLane,
  pumpReviewLane,
  reviewerMessage,
} from "./reviewerHelpers.js";
import { scanThreads } from "./reviewerThreads.js";
import { fixLoopPollMs, fixLoopThreads } from "./reviewerFixLoop.js";
import { pollAutoReview } from "./reviewerAutoReview.js";
import { handleSlashReview, slackReviewerHomeView } from "./reviewerHome.js";
import { slackReviewerSarif } from "./reviewerCodeScanning.js";
import { scanMentions, type MentionPoke } from "./reviewerMentions.js";
import { ReviewConversationStore, reviewConversationId } from "./reviewConversations.js";
import { ReviewerApiLog } from "./reviewerApiLog.js";
import { SlackReviewBenchmarks } from "./reviewBenchmark.js";
import { pollOutcomeWatch } from "./reviewerOutcomes.js";
import { tickAccuracyWatch } from "./reviewAccuracyWatch.js";
import { SlackReviewShadows } from "./reviewShadows.js";
import { SlackReviewAutoTuner, SlackTuneError } from "./reviewerAutoTune.js";
import { answerQuestion } from "./reviewerAnswer.js";
import { handleReviewerAction } from "./reviewerActions.js";
import type { SlackReviewerActionEvent } from "@locus/shared";
import {
  pollSlackDigest,
  pollStaleNudges,
  postSlackDigest,
  SLACK_STALE_NUDGE_POLL_MS,
  type SlackDigestResult,
} from "./reviewerDigest.js";
import {
  pollSlackImpactReport,
  postSlackImpactReport,
  type SlackImpactResult,
} from "./reviewerImpact.js";
import { runSlackReviewerHealth } from "./reviewerHealth.js";
import { runReview } from "./reviewPipeline.js";
import {
  forgetReviewerRepoFixes,
  forgetReviewerRepoNotes,
  proposeReviewerRepoNotes,
  reviewerRepoFixes,
  reviewerRepoMisses,
  forgetReviewerRepoMisses,
  reviewerRepoNotes,
} from "./reviewerRepoNotes.js";
import { scanChannel } from "./reviewerScan.js";
import {
  addRuleSuggestion,
  dismissRuleSuggestion,
  maybeSuggestRules,
  reviewerRuleSuggestions,
} from "./reviewerRules.js";
import {
  dismissLocalFindings,
  reviewLocalBranch,
  type SlackLocalReviewHost,
  type SlackLocalReviewResult,
} from "./reviewLocal.js";
import type { ReviewPipelineContext } from "./reviewRun.js";
import type {
  SlackReviewerHealthReport,
  SlackRuleSuggestion,
  SlackRuleSuggestionsResponse,
} from "@locus/shared";

export type {
  SlackReviewerComplete,
  SlackReviewerDeps,
  SlackReviewerForge,
  SlackReviewerSlack,
} from "./reviewerDeps.js";
export {
  isHumanReply,
  isRereviewReply,
  isReviewablePost,
  pickReviewProvider,
  pickVerifyProvider,
} from "./reviewerHelpers.js";

/** How often the timer looks for due reads; each read has its own interval (Settings → Polling). */
const TICK_MS = 5_000;
/** Status lines this process posted, so a reviewer never answers itself. */
const MAX_OWN_POSTS = 500;
const DEFAULT_RETRY_DELAY_MS = 30_000;
/** A provider wait up to this long is sat out in the review's slot. */
const MAX_INLINE_RETRY_WAIT_MS = 2 * 60_000;
/** Up to this long, the retry is queued for later and the slot freed; beyond it, nobody retries. */
const MAX_SCHEDULED_RETRY_MS = 60 * 60_000;
/** Lane id suffix for shadow runs (`<reviewer id>#shadow`). */
const SHADOW_LANE = "#shadow";
/** Lane id suffix for benchmark replays (`<reviewer id>#benchmark`). */
const BENCHMARK_LANE = "#benchmark";
/** First wait after Slack says "ratelimited"; doubles up to `RATE_LIMIT_BACKOFF_MAX_MS`. */
const RATE_LIMIT_BACKOFF_MS = 60_000;
const RATE_LIMIT_BACKOFF_MAX_MS = 10 * 60_000;
/** While Socket Mode delivers message events, polling is only the slow fallback. */
const EVENTS_FRESH_MS = 15 * 60_000;
const EVENT_FALLBACK_CHANNEL_POLL_MS = 5 * 60_000;
const EVENT_FALLBACK_THREAD_POLL_MS = 10 * 60_000;

/**
 * Polls each enabled `config.slackReviewers` channel, detects PR links with a regex, and reviews
 * each PR. Each reviewer has its own queue and runs `maxConcurrentReviews` reviews at a time (one
 * by default, never two of the same PR), so a burst of links in one channel can't fan out into
 * parallel spend or hold up another reviewer's channel. With `autoReview` it also polls its repos'
 * open PRs, and with `reviewOnPrComment` it reads "@locus review" PR comments. State
 * (`<dataDir>/slack-reviewers/state.sqlite`) holds the Slack cursor, the head SHA each PR was
 * reviewed at, dismissed findings, and votes on final messages.
 */
export class SlackReviewerService {
  private timer: ReturnType<typeof setInterval> | undefined;
  private currentPoll: Promise<void> | undefined;
  private state: StateFile | undefined;
  /** Run slots per reviewer id. */
  private readonly lanes = new Map<string, ReviewLane>();
  /** Every queued or running review and answer, for `idle()`. */
  private readonly tasks = new Set<Promise<void>>();
  /** The run of each pending review, by its `pending` key. */
  private readonly pendingRuns = new Map<string, Promise<void>>();
  /** Last `autoReview` poll per reviewer id. */
  private readonly lastAutoPoll = new Map<string, number>();
  /** Reviewers a forge webhook asked to read their repos now, on the next tick. */
  private readonly autoPoked = new Set<string>();
  /** When each reviewer last had a forge webhook (its `autoReview` poll slows to a fallback). */
  private readonly webhookAt = new Map<string, number>();
  /** Repos each forge account can see (`owner/name`), for `autoReview` globs, by account id. */
  private readonly accountRepos = new Map<string, { at: number; repos: string[] }>();
  /** Jobs queued or running per reviewer id, for the "queued behind N" notice. */
  private readonly inFlight = new Map<string, number>();
  private saving: Promise<void> = Promise.resolve();
  /** A save queued behind the running one and not started yet. */
  private pendingSave: Promise<void> | undefined;
  private stateStoreCache: ReviewerStateStore | undefined;
  private readonly pending = new Set<string>();
  private readonly ownPosts = new Set<string>();
  private lastThreadPoll = 0;
  /** Last read of threads whose fix loop waits for a push. */
  private lastFixLoopPoll = 0;
  private lastChannelPoll = 0;
  /** Per-reviewer polling cadence while Socket Mode is quiet, by `<reviewer id>:<kind>`. */
  private readonly cadence = new Map<string, SlackPollCadence>();
  /** When each reviewer's last review or answer ended, for smart polling. */
  private readonly lastWorkAt = new Map<string, number>();
  private recent: SlackReviewRun[] = [];
  /** Reviews and answers queued or running, for Settings' "In progress" list. */
  private readonly active = new Map<number, SlackReviewActive>();
  /** Prometheus counters since this process started, by reviewer id (`GET /api/metrics`). */
  private readonly metricCounters = new Map<string, SlackReviewerMetricCounters>();
  private activeSeq = 0;
  /** Traces of runs in progress, so Settings can watch one live. Saved to disk when it ends. */
  private readonly liveTraces = new Map<string, SlackReviewTraceRecorder>();
  private conversationsCache: ReviewConversationStore | undefined;
  private readonly forge: SlackReviewerForge;
  private readonly quota: ReviewQuotaReader;
  private readonly complete: SlackReviewerComplete;
  /** No Slack reads before this time: Slack said "ratelimited". */
  private backoffUntil = 0;
  /** State file saves: failures since start, the last one, and the last that worked. */
  private readonly stateSaves: {
    failures: number;
    okAt?: number;
    lastError?: { at: number; message: string };
  } = { failures: 0 };
  /** Retries waiting for the time the provider named (`reviewWithRetry`). */
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private backoffMs = 0;
  /** Last time Socket Mode delivered a message event for a watched channel. */
  private lastEventAt = 0;
  /** A message event arrived for a channel: scan it on the next tick. */
  private readonly channelsPoked = new Set<string>();
  /** A message event arrived in a thread (`channel:threadTs`): check it on the next tick. */
  private readonly threadsPoked = new Set<string>();
  /** Thread replies Socket Mode reported since the last tick, by `channel:ts`, for `reviewOnMention`. */
  private readonly mentionsPoked = new Map<string, MentionPoke>();
  /** Replies `reviewOnMention` already read. */
  private readonly mentionsHandled = new Set<string>();
  private unsubscribe: (() => void) | undefined;
  private unsubscribeActions: (() => void) | undefined;
  private unsubscribeSlash: (() => void) | undefined;
  private unsubscribeHome: (() => void) | undefined;
  private intervalMs = TICK_MS;
  /** What the thread-watching, auto-review and answer modules reach of this service. */
  private readonly ctx: SlackReviewerContext;
  /** What the review stages (`reviewPipeline.ts`) reach of this service. */
  private readonly pipeline: ReviewPipelineContext;
  /** Every Slack and forge call, for Settings → Reviewers → Live logs. */
  private readonly apiLog: ReviewerApiLog;
  private benchmarkService: SlackReviewBenchmarks | undefined;
  /** Stale-nudge checks: last forge read per `<reviewer>:<PR key>`, and last pass per reviewer. */
  private readonly nudgeChecks = new Map<string, number>();
  private readonly lastNudgePoll = new Map<string, number>();
  private shadowService: SlackReviewShadows | undefined;
  private tuneService: SlackReviewAutoTuner | undefined;

  constructor(
    private readonly store: JsonStore,
    private readonly deps: SlackReviewerDeps,
  ) {
    this.apiLog = new ReviewerApiLog(() => this.now());
    // Every Slack and forge call goes through the log, wherever in the reviewer it is made.
    this.deps = deps = { ...deps, slack: this.apiLog.wrap("slack", deps.slack) };
    this.forge = this.apiLog.wrap("forge", deps.forge ?? new ForgeClient(deps.fetch ?? fetch));
    const budgets = deps.budgets;
    this.quota = new ReviewQuotaReader({
      readUsage: deps.readProviderUsage,
      budgetStatus: budgets?.status ? (config) => budgets.status!(config) : undefined,
      now: () => this.now(),
    });
    // API providers get one completion; CLI agents run once, read-only, in a scratch folder.
    this.complete =
      deps.complete ??
      async function* (req, opts) {
        // Settings → Advanced → CLI agent sandbox, read per review so a change applies at once.
        const env = deps.cliSandbox?.env
          ? undefined
          : cliSandboxEnv((await store.loadConfig()).advanced.cliSandbox);
        yield* completeOneShot(req, {
          fetchFn: deps.fetch ?? fetch,
          workspace: opts?.workspace,
          // A CLI reads untrusted PR text: keep the server's credentials out of its environment.
          isolateEnv: true,
          // …and run it sandboxed: no home directory beyond its login, no host loopback.
          spawnFor: (workspace) =>
            reviewCliSpawner({
              provider: req.provider,
              workspace,
              locusHome: store.dataDir,
              ...(env ? { env } : {}),
              ...deps.cliSandbox,
            }),
          ...(opts?.onUsage ? { onUsage: opts.onUsage } : {}),
          ...(opts?.onTrace ? { onTrace: opts.onTrace } : {}),
        });
      };
    this.ctx = {
      store,
      deps,
      forge: this.forge,
      now: () => this.now(),
      pending: this.pending,
      ownPosts: this.ownPosts,
      lastAutoPoll: this.lastAutoPoll,
      accountRepos: this.accountRepos,
      enqueue: (job) => this.enqueue(job),
      enqueueAnswer: (job) => this.enqueueAnswer(job),
      say: (job, template, vars, prefix, blocksFor) =>
        this.say(job, template, vars, prefix, blocksFor),
      postText: (job, text) => this.postText(job, text),
      postToChannel: (reviewer, text) => this.postToChannel(reviewer, text),
      postInThread: (reviewer, threadTs, text) =>
        this.postText({ reviewer, channelId: reviewer.channelId, messageTs: threadTs }, text),
      readPull: (pr) => this.readPull(pr),
      complete: this.complete,
      forgeAccount: (config, pr) => this.forgeAccount(config, pr),
      loadState: () => this.loadState(),
      saveState: () => this.saveState(),
      noteSlackError: (err) => this.noteSlackError(err),
    };
    this.pipeline = {
      ...this.ctx,
      quota: this.quota,
      checkoutsDir: () => this.checkoutsDir,
    };
  }

  /** Benchmark sets and runs (`<dataDir>/slack-reviewers/benchmarks`), created on first use. */
  get benchmarks(): SlackReviewBenchmarks {
    this.benchmarkService ??= new SlackReviewBenchmarks({
      store: this.store,
      forge: this.forge,
      forgeAccount: (config, pr) => this.forgeAccount(config, pr),
      review: (reviewerId, url, pin, override) =>
        this.reviewNow(reviewerId, url, undefined, { dryRun: true, pin, override }),
      budgets: this.deps.budgets,
      now: () => this.now(),
      pastReviewUsd: async (reviewerId) => {
        const state = await this.loadState();
        const runs = this.recent.length ? this.recent : (state.runs ?? []);
        return runs
          .filter((run) => run.reviewerId === reviewerId && !run.dryRun)
          .flatMap((run) => (typeof run.usd === "number" && run.usd > 0 ? [run.usd] : []));
      },
    });
    return this.benchmarkService;
  }

  /** Shadow runs after live reviews, and their comparison with the live reviews. */
  get shadows(): SlackReviewShadows {
    this.shadowService ??= new SlackReviewShadows({
      store: this.store,
      forge: this.forge,
      forgeAccount: (config, pr) => this.forgeAccount(config, pr),
      loadState: () => this.loadState(),
      saveState: () => this.saveState(),
      laneBusy: (reviewerId) => this.lanes.has(reviewerId),
      review: (reviewerId, url, pin, override, shadowId) =>
        this.reviewNow(reviewerId, url, undefined, { dryRun: true, pin, override, shadowId }),
      budgets: this.deps.budgets,
      now: () => this.now(),
      ...(this.deps.random ? { random: this.deps.random } : {}),
    });
    return this.shadowService;
  }

  /** `GET …/shadows`: the saved reviewer's shadows and how they compare with its live reviews. */
  async shadowSummary(reviewerId: string): Promise<SlackShadowsResponse> {
    const config = await this.store.loadConfig();
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId);
    if (!reviewer) throw new SlackTuneError(`No Slack reviewer ${reviewerId}`, 404);
    return this.shadows.summary(reviewer);
  }

  /** Accuracy hints applied by hand or by auto-tune, with their change log. */
  get tuner(): SlackReviewAutoTuner {
    this.tuneService ??= new SlackReviewAutoTuner({
      store: this.store,
      loadState: () => this.loadState(),
      saveState: () => this.saveState(),
      now: () => this.now(),
    });
    return this.tuneService;
  }

  /** After a live review ran: queue its shadow runs and let auto-tune look at the ledger. */
  private async afterLiveRun(job: ReviewJob, run: SlackReviewRun): Promise<void> {
    if (job.dryRun || job.pin || run.dryRun) return;
    await this.shadows.afterLive(job.reviewer, run).catch(() => undefined);
    await this.tuner.maybeTune(job.reviewer.id).catch(() => undefined);
    await maybeSuggestRules(this.ctx, job.reviewer).catch(() => undefined);
  }

  /** The saved reviewer, or a 404 for the HTTP layer. */
  private async savedReviewer(reviewerId: string): Promise<SlackReviewer> {
    const config = await this.store.loadConfig();
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId);
    if (!reviewer) throw new SlackTuneError(`No Slack reviewer ${reviewerId}`, 404);
    return reviewer;
  }

  /** `GET …/rules`: rule suggestions drafted from recurring confirmed findings. */
  async ruleSuggestions(reviewerId: string): Promise<SlackRuleSuggestionsResponse> {
    return reviewerRuleSuggestions(this.ctx, await this.savedReviewer(reviewerId));
  }

  /** `POST …/rules/run`: cluster now, whatever the daily limit. Returns what it added. */
  async runRuleSuggestions(reviewerId: string): Promise<{ added: SlackRuleSuggestion[] }> {
    const reviewer = await this.savedReviewer(reviewerId);
    if (!reviewer.ruleSuggestions.enabled) {
      throw new SlackTuneError("Turn on rule suggestions for this reviewer first", 409);
    }
    return { added: await maybeSuggestRules(this.ctx, reviewer, { force: true }) };
  }

  /** `POST …/rules/:rule/add`: open a PR adding a suggested rule. */
  async addRuleSuggestion(reviewerId: string, ruleId: string): Promise<SlackRuleSuggestion> {
    const reviewer = await this.savedReviewer(reviewerId);
    return addRuleSuggestion(this.ctx, reviewer, ruleId, "settings", { announce: true });
  }

  /** `POST …/rules/:rule/dismiss`: drop a suggested rule. */
  async dismissRuleSuggestion(reviewerId: string, ruleId: string): Promise<SlackRuleSuggestion> {
    await this.savedReviewer(reviewerId);
    return dismissRuleSuggestion(this.ctx, reviewerId, ruleId, "settings");
  }

  start(intervalMs = TICK_MS): void {
    if (this.timer) return;
    this.intervalMs = intervalMs;
    // Nothing is reviewing yet in this process: any clone on disk is left over from the last run.
    void sweepReviewCheckouts(this.checkoutsDir, { maxAgeMs: 0 }).catch(() => undefined);
    void this.restore().catch(() => undefined);
    this.unsubscribe = this.deps.slack.onChannelMessage?.((event) => this.onMessageEvent(event));
    this.unsubscribeActions = this.deps.slack.onReviewerAction?.(
      (event) => void this.handleAction(event).catch(() => undefined),
    );
    this.unsubscribeSlash = this.deps.slack.onReviewerSlash?.(
      (event) => void this.handleSlash(event).catch(() => undefined),
    );
    this.unsubscribeHome = this.deps.slack.onAppHomeOpened?.(
      (userId) => void this.publishHome(userId).catch(() => undefined),
    );
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unsubscribeActions?.();
    this.unsubscribeActions = undefined;
    this.unsubscribeSlash?.();
    this.unsubscribeSlash = undefined;
    this.unsubscribeHome?.();
    this.unsubscribeHome = undefined;
  }

  /**
   * A click on one of the final reply's buttons (Socket Mode `block_actions`): vote, dismiss, fix,
   * explain, re-review or stop watching. See `reviewerActions.ts`.
   */
  handleAction(event: SlackReviewerActionEvent): Promise<boolean> {
    return handleReviewerAction(this.ctx, event);
  }

  /** `/review <PR link>`: queue a review in the reviewer's channel. Returns the ephemeral answer. */
  handleSlash(event: SlackReviewerSlashEvent): Promise<string> {
    return handleSlashReview(this.ctx, event);
  }

  /** The Home tab view for one Slack user. */
  homeView(userId: string): ReturnType<typeof slackReviewerHomeView> {
    return slackReviewerHomeView(this.ctx, userId);
  }

  /** Publish one Slack user's Home tab (on `app_home_opened`). */
  async publishHome(userId: string): Promise<void> {
    if (!this.deps.slack.publishHome) return;
    await this.deps.slack.publishHome(userId, await this.homeView(userId));
  }

  /**
   * After a restart: put back the runs Recent reviews showed, and queue again the reviews that
   * were waiting or running when the process stopped (their Slack cursor had already moved on).
   */
  async restore(): Promise<number> {
    const state = await this.loadState();
    if (state.runs?.length && !this.recent.length)
      this.recent = state.runs.slice(0, MAX_RECENT_RUNS);
    const queued = state.queue ?? [];
    state.queue = [];
    const questions = state.answers ?? [];
    delete state.answers;
    if (!queued.length && !questions.length) return 0;
    const config = await this.store.loadConfig();
    let replayed = await this.restoreAnswers(questions, config);
    for (const row of queued) {
      if (this.now() - Date.parse(row.at) > QUEUE_REPLAY_MAX_AGE_MS) continue;
      const reviewer = activeSlackReviewers(config.slackReviewers).find(
        (item) => item.id === row.reviewerId && item.channelId === row.channelId,
      );
      const pr = parsePullUrl(row.url);
      if (!reviewer || !pr) continue;
      const replays = (row.replays ?? 0) + 1;
      if (replays > MAX_QUEUE_REPLAYS) {
        await this.postText(
          { reviewer, channelId: row.channelId, messageTs: row.messageTs },
          `:warning: The server restarted ${reviewPlural(replays, "time")} while ${slackReviewPullLabel(pr)} was waiting or under review, so it isn't being tried again. Post the link again to review it.`,
        );
        continue;
      }
      void this.enqueue({
        replays,
        reviewer,
        pr,
        url: row.url,
        channelId: row.channelId,
        messageTs: row.messageTs,
        ...(row.requestTs ? { requestTs: row.requestTs } : {}),
        ...(row.rereview ? { rereview: true } : {}),
        ...(row.retry ? { retry: true } : {}),
        ...(row.fullRereview ? { fullRereview: true } : {}),
        ...(row.options ? { options: row.options } : {}),
        ...(row.force ? { force: true } : {}),
      });
      replayed++;
    }
    await this.saveState().catch(() => undefined);
    return replayed;
  }

  /**
   * Put back the thread questions that were waiting or being answered when the process stopped,
   * with the same age and replay limits as reviews. Returns how many were queued again.
   */
  private async restoreAnswers(rows: QueuedAnswer[], config: LocusConfig): Promise<number> {
    let replayed = 0;
    for (const row of rows) {
      if (this.now() - Date.parse(row.at) > QUEUE_REPLAY_MAX_AGE_MS) continue;
      const reviewer = activeSlackReviewers(config.slackReviewers).find(
        (item) => item.id === row.reviewerId && item.channelId === row.channelId,
      );
      const pr = parsePullUrl(row.url);
      if (!reviewer || !pr) continue;
      const replays = (row.replays ?? 0) + 1;
      if (replays > MAX_QUEUE_REPLAYS) {
        await this.postText(
          { reviewer, channelId: row.channelId, messageTs: row.threadTs },
          `:warning: The server restarted ${reviewPlural(replays, "time")} before this question was answered, so it isn't being tried again. Ask again in this thread.`,
        );
        continue;
      }
      this.enqueueAnswer({
        reviewer,
        pr,
        url: row.url,
        channelId: row.channelId,
        threadTs: row.threadTs,
        question: row.question,
        ...(row.asker ? { asker: row.asker } : {}),
        ...(row.fromApp ? { fromApp: true } : {}),
        queueId: row.id,
        replays,
      });
      replayed++;
    }
    return replayed;
  }

  /** Socket Mode saw a message: look at that channel or thread now instead of at the next poll. */
  private onMessageEvent(event: {
    channelId: string;
    ts: string;
    threadTs?: string;
    text?: string;
  }): void {
    this.lastEventAt = this.now();
    if (event.threadTs && event.threadTs !== event.ts) {
      this.threadsPoked.add(`${event.channelId}:${event.threadTs}`);
      // `message` and `app_mention` both arrive for a tagged reply; keep one, preferring text.
      const key = `${event.channelId}:${event.ts}`;
      if (!this.mentionsPoked.get(key)?.text) {
        this.mentionsPoked.set(key, {
          channelId: event.channelId,
          threadTs: event.threadTs,
          ts: event.ts,
          ...(event.text !== undefined ? { text: event.text } : {}),
        });
      }
    } else {
      this.channelsPoked.add(event.channelId);
    }
    void this.tick();
  }

  /** Whether Socket Mode has delivered message events lately, so polling can slow down. */
  private eventsLive(): boolean {
    return this.lastEventAt > 0 && this.now() - this.lastEventAt < EVENTS_FRESH_MS;
  }

  /** Slack said "ratelimited": stop reading for a while, longer each time it repeats. */
  private noteSlackError(err: unknown): boolean {
    if (!/ratelimit|rate limit|\b429\b/i.test(errorText(err))) return false;
    this.backoffMs = Math.min(
      RATE_LIMIT_BACKOFF_MAX_MS,
      this.backoffMs ? this.backoffMs * 2 : RATE_LIMIT_BACKOFF_MS,
    );
    this.backoffUntil = this.now() + this.backoffMs;
    return true;
  }

  /** Resolves when every queued review has finished, including ones queued while waiting. */
  async idle(): Promise<void> {
    while (this.tasks.size) await Promise.all([...this.tasks]);
  }

  /** Slack and forge calls with `seq` above `after`, oldest first, for Live logs. */
  apiLogs(after = 0): SlackReviewerApiLogResponse {
    return this.apiLog.list(after);
  }

  recentRuns(): SlackReviewRun[] {
    return [...this.recent];
  }

  /** Reviews and answers queued or running now, oldest first. */
  activeRuns(): SlackReviewActive[] {
    return [...this.active.values()].map((row) => ({ ...row }));
  }

  /**
   * Recent runs with the current 👍 / 👎 on their final message, per-reviewer totals, what is
   * queued or running, and the review chats still watched.
   */
  async runsWithFeedback(): Promise<
    SlackReviewRunsResponse & { feedback: Record<string, SlackReviewerFeedback> }
  > {
    const state = await this.loadState();
    if (!this.recent.length && state.runs?.length)
      this.recent = state.runs.slice(0, MAX_RECENT_RUNS);
    const runs = this.recent.map((run) => {
      const entry = run.resultTs
        ? state.reviewers[run.reviewerId]?.feedback?.[run.resultTs]
        : undefined;
      return {
        ...run,
        conversationId: reviewConversationId(run),
        ...(entry ? { votes: { up: entry.up, down: entry.down } } : {}),
      };
    });
    const feedback: Record<string, SlackReviewerFeedback> = {};
    for (const [id, rs] of Object.entries(state.reviewers)) {
      const rows = Object.values(rs.feedback ?? {});
      if (!rows.length) continue;
      feedback[id] = {
        up: rows.reduce((sum, row) => sum + row.up, 0),
        down: rows.reduce((sum, row) => sum + row.down, 0),
        reviews: rows.length,
      };
    }
    const cutoff = this.now() - THREAD_WATCH_MS;
    const threads: SlackReviewThread[] = [];
    for (const [id, rs] of Object.entries(state.reviewers)) {
      if (!rs.channelId) continue;
      for (const [key, thread] of Object.entries(rs.threads ?? {})) {
        if (Date.parse(thread.at) < cutoff) continue;
        const pr = parsePullUrl(thread.url);
        threads.push({
          reviewerId: id,
          pr: pr ? slackReviewPullLabel(pr) : key,
          url: thread.url,
          channelId: rs.channelId,
          threadTs: thread.ts,
          at: thread.at,
          ...(thread.answers ? { answers: thread.answers } : {}),
        });
      }
    }
    threads.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const stats: Record<string, SlackReviewerStats> = {};
    const today: Record<string, SlackReviewerToday> = {};
    const slackChanges: NonNullable<SlackReviewRunsResponse["slackChanges"]> = {};
    for (const [id, rs] of Object.entries(state.reviewers)) {
      if (rs.slackChanges?.length) slackChanges[id] = rs.slackChanges;
      if (rs.stats?.length) {
        stats[id] = summarizeSlackReviewStats(rs.stats, {
          days: SLACK_REVIEW_STATS_DEFAULT_DAYS,
          now: this.now(),
        });
        const day = summarizeSlackReviewStats(rs.stats, { days: 1, now: this.now() });
        if (day.reviews || day.failed || day.usd !== undefined) {
          today[id] = {
            reviews: day.reviews,
            failed: day.failed,
            ...(day.usd !== undefined ? { usd: day.usd } : {}),
          };
        }
      }
    }
    const polling = await this.pollStatus().catch(() => undefined);
    return {
      runs,
      feedback,
      active: this.activeRuns(),
      threads,
      stats,
      today,
      ...(Object.keys(slackChanges).length ? { slackChanges } : {}),
      ...(polling ? { polling } : {}),
    };
  }

  /** A reviewer's accuracy over the last `days` days (1–90), from its daily ledger. */
  /** Features worth turning on for this reviewer, from the signals its reviews saw. */
  async recommendations(
    reviewerId: string,
    stats?: SlackReviewerStats,
  ): Promise<SlackReviewerRecommendation[]> {
    const config = await this.store.loadConfig();
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId);
    if (!reviewer) return [];
    return slackReviewerRecommendations(reviewer, stats ?? (await this.reviewerStats(reviewerId)));
  }

  /**
   * Open findings as SARIF 2.1.0: one PR (by URL), or every PR reviewed in the last 30 days.
   * Undefined for an unknown reviewer, or a PR it hasn't reviewed.
   */
  async sarif(reviewerId: string, pr?: string): Promise<Record<string, unknown> | undefined> {
    const config = await this.store.loadConfig();
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId);
    if (!reviewer) return undefined;
    const rs = reviewerStateFor(await this.loadState(), reviewer);
    return slackReviewerSarif(rs, { ...(pr ? { pr } : {}), now: this.now() });
  }

  async reviewerStats(
    reviewerId: string,
    days = SLACK_REVIEW_STATS_DEFAULT_DAYS,
  ): Promise<SlackReviewerStats> {
    const state = await this.loadState();
    return summarizeSlackReviewStats(state.reviewers[reviewerId]?.stats, { days, now: this.now() });
  }

  /** Add to today's bucket of a reviewer's accuracy ledger (the caller saves). */
  private recordStats(rs: ReviewerState, delta: SlackReviewStatsDelta): void {
    recordReviewerStats(rs, delta, this.now());
  }

  /** Count a finished run (review, failure or answer) in its reviewer's ledger. */
  private recordRunStats(state: StateFile, run: SlackReviewRun): void {
    const rs = state.reviewers[run.reviewerId];
    const delta = rs ? slackReviewStatsFromRun(run) : undefined;
    if (rs && delta) this.recordStats(rs, delta);
  }

  /** Messages that tagged a reviewer and what it did with each, newest first, for Settings. */
  async mentions(reviewerId: string): Promise<SlackReviewerMention[]> {
    const state = await this.loadState();
    return (state.reviewers[reviewerId]?.mentions ?? []).map((row) => ({ ...row }));
  }

  /** Findings a reviewer remembers as dismissed, per repo, for Settings. */
  async repoNotes(reviewerId: string): Promise<Record<string, SlackRepoNote[]>> {
    return reviewerRepoNotes(this.ctx, reviewerId);
  }

  /** Findings a reviewer remembers as fixed after a review, per repo, for Settings. */
  async repoFixes(reviewerId: string): Promise<Record<string, SlackRepoFix[]>> {
    return reviewerRepoFixes(this.ctx, reviewerId);
  }

  /** People's comments the reviews missed, per repo, for Settings. */
  async repoMisses(reviewerId: string): Promise<Record<string, SlackRepoMiss[]>> {
    return reviewerRepoMisses(this.ctx, reviewerId);
  }

  /** Forget remembered misses (see `forgetReviewerRepoMisses`). Returns how many were removed. */
  async forgetRepoMisses(reviewerId: string, repo?: string, index?: number): Promise<number> {
    return forgetReviewerRepoMisses(this.ctx, reviewerId, repo, index);
  }

  /** Forget remembered fixes (see `forgetReviewerRepoFixes`). Returns how many were removed. */
  async forgetRepoFixes(reviewerId: string, repo?: string, index?: number): Promise<number> {
    return forgetReviewerRepoFixes(this.ctx, reviewerId, repo, index);
  }

  /** Forget remembered dismissals (see `forgetReviewerRepoNotes`). Returns how many were removed. */
  async forgetRepoNotes(reviewerId: string, repo?: string, index?: number): Promise<number> {
    return forgetReviewerRepoNotes(this.ctx, reviewerId, repo, index);
  }

  /** Open a PR adding a repo's remembered dismissals to its `REVIEW.md` (see `proposeReviewerRepoNotes`). */
  async proposeRepoNotes(
    reviewerId: string,
    repo: string,
  ): Promise<{ url: string; number: number; branch: string; notes: number; misses: number }> {
    return proposeReviewerRepoNotes(this.ctx, reviewerId, repo);
  }

  /** Review clones live here, not in the OS temp folder, so a sweep only ever sees its own. */
  private get checkoutsDir(): string {
    return join(this.store.dataDir, "slack-reviewers", "checkouts");
  }

  private get tracesDir(): string {
    return join(this.store.dataDir, "slack-reviewers", "traces");
  }

  /** Benchmark, preview and shadow replays, so a sweep never prunes a real review's trace. */
  private get replayTracesDir(): string {
    return join(this.store.dataDir, "slack-reviewers", "replay-traces");
  }

  /**
   * A run's trace: the model's prompt, reasoning, tool calls with their output, and reply. Live
   * (still growing) while the run is going, from disk after. Undefined when unknown or pruned.
   */
  async trace(id: string): Promise<SlackReviewTrace | undefined> {
    const live = this.liveTraces.get(id);
    if (live) return { ...live.trace, steps: [...live.trace.steps], live: true };
    return (
      (await loadSlackReviewTrace(this.tracesDir, id)) ??
      (await loadSlackReviewTrace(this.replayTracesDir, id))
    );
  }

  /** Every kept run, grouped for Reviews → Chats. Seeded once with the runs already in the state. */
  private async conversationStore(): Promise<ReviewConversationStore> {
    if (this.conversationsCache) return this.conversationsCache;
    const { runs } = await this.loadState();
    if (!this.conversationsCache) {
      const store = new ReviewConversationStore(join(this.store.dataDir, "slack-reviewers"));
      store.seed(runs ?? []);
      this.conversationsCache = store;
    }
    return this.conversationsCache;
  }

  /** Review conversations, newest first (`GET /api/slack/reviewers/conversations`). */
  async conversations(
    opts: { limit?: number; reviewerId?: string; query?: string } = {},
  ): Promise<SlackReviewConversationList> {
    const store = await this.conversationStore();
    return store.list(this.activeRuns(), { ...opts, limit: opts.limit ?? SLACK_REVIEW_CHAT_PAGE });
  }

  /** One conversation with all its runs, and why it can't take a question when it can't. */
  async conversation(id: string): Promise<SlackReviewConversation | undefined> {
    const store = await this.conversationStore();
    const found = store.get(id, this.activeRuns());
    if (!found) return undefined;
    const target = await this.replyTarget(found);
    return "blocked" in target ? { ...found, replyBlocked: target.blocked } : found;
  }

  /** Who would answer a question in this conversation, or why nobody can. */
  private async replyTarget(
    row: Pick<SlackReviewConversation, "reviewerId" | "url" | "channelId" | "threadTs">,
  ): Promise<
    | { reviewer: SlackReviewer; pr: ParsedPullUrl; channelId: string; threadTs: string }
    | { blocked: string }
  > {
    if (!row.channelId || !row.threadTs)
      return { blocked: "This review has no Slack thread, so the reviewer can't answer in it." };
    const pr = parsePullUrl(row.url);
    if (!pr) return { blocked: "This review isn't of a pull request." };
    const { slackReviewers } = await this.store.loadConfig();
    const reviewer = activeSlackReviewers(slackReviewers).find(
      (item) => item.id === row.reviewerId && item.channelId === row.channelId,
    );
    if (!reviewer)
      return { blocked: "This reviewer is off, removed, or now watches another channel." };
    if (!reviewer.answerQuestions)
      return { blocked: "Turn on answering questions for this reviewer to ask about its reviews." };
    return { reviewer, pr, channelId: row.channelId, threadTs: row.threadTs };
  }

  /**
   * Ask the reviewer a question from Reviews → Chats. It is answered like one asked in Slack, and
   * the answer is posted in the review's thread under the question. Throws when it can't be asked.
   */
  async askInConversation(id: string, text: string): Promise<void> {
    const question = text.trim();
    if (!question) throw new Error("Write a question first");
    if (question.length > SLACK_REVIEW_CHAT_QUESTION_MAX)
      throw new Error(`Keep the question under ${SLACK_REVIEW_CHAT_QUESTION_MAX} characters`);
    const found = (await this.conversationStore()).get(id, this.activeRuns());
    if (!found) throw new Error("No such review conversation");
    const target = await this.replyTarget(found);
    if ("blocked" in target) throw new Error(target.blocked);
    this.enqueueAnswer({ ...target, url: found.url, question, fromApp: true });
  }

  /** Start a run's trace and show it on its "In progress" row. */
  private openTrace(
    row: { reviewerId: string; pr: string; kind: "review" | "answer" },
    tracked: { start: (traceId?: string) => void },
  ): SlackReviewTraceRecorder {
    const trace = new SlackReviewTraceRecorder(row, () => this.now());
    this.liveTraces.set(trace.id, trace);
    tracked.start(trace.id);
    return trace;
  }

  /**
   * Save a run's trace and stamp its id on the run. Also called from `finally` with no run, so a
   * run that threw still keeps what was traced. A failed save leaves the run without a trace id.
   */
  private async closeTrace(
    trace: SlackReviewTraceRecorder,
    run?: SlackReviewRun,
    replay = false,
  ): Promise<SlackReviewRun | undefined> {
    if (!this.liveTraces.has(trace.id)) return run;
    if (run?.model) trace.setModel(run.model);
    this.liveTraces.delete(trace.id);
    // Skips and failures before the model call have nothing to show: keep the disk for real ones.
    if (!trace.trace.steps.length) return run;
    const saved = await saveSlackReviewTrace(
      replay ? this.replayTracesDir : this.tracesDir,
      trace.finish(),
      replay ? SLACK_REVIEW_TRACE_LIMITS.maxReplayFiles : SLACK_REVIEW_TRACE_LIMITS.maxFiles,
    ).then(
      () => true,
      () => false,
    );
    return run && saved ? { ...run, traceId: trace.id } : run;
  }

  /** `state.sqlite` (with a one-time import of an older `state.json`) in the reviewers' folder. */
  private get stateStore(): ReviewerStateStore {
    this.stateStoreCache ??= new ReviewerStateStore(join(this.store.dataDir, "slack-reviewers"));
    return this.stateStoreCache;
  }

  private async loadState(): Promise<StateFile> {
    if (this.state) return this.state;
    this.state = await this.stateStore.load();
    return this.state;
  }

  /**
   * Saves are chained, so two never write at once. Only rows that changed since the last save are
   * written. A save asked for while one is still waiting to start joins it: it will see the same
   * in-memory state.
   */
  private saveState(): Promise<void> {
    if (this.pendingSave) return this.pendingSave;
    const run = this.saving.then(async () => {
      this.pendingSave = undefined;
      if (!this.state) return;
      try {
        await this.stateStore.save(this.state);
        this.stateSaves.okAt = this.now();
      } catch (err) {
        // Most callers carry on without the save; counted here so Health and metrics show it.
        this.stateSaves.failures += 1;
        this.stateSaves.lastError = { at: this.now(), message: errorText(err) };
        throw err;
      }
    });
    this.pendingSave = run;
    this.saving = run.catch(() => undefined);
    return run;
  }

  /** One poll of every enabled reviewer. Safe to call concurrently (later calls no-op). */
  async tick(): Promise<void> {
    if (this.currentPoll) return;
    if (this.now() < this.backoffUntil) return;
    await this.startPoll();
  }

  /** Check one reviewer's configured sources immediately, using the usual review queue. */
  async runNow(reviewerId: string): Promise<void> {
    while (this.currentPoll) await this.currentPoll.catch(() => undefined);
    if (this.now() < this.backoffUntil) {
      throw new Error("Slack is rate limiting reviewers. Try again shortly.");
    }
    await this.startPoll(reviewerId);
  }

  private startPoll(reviewerId?: string): Promise<void> {
    this.currentPoll = this.poll(reviewerId).finally(() => {
      this.currentPoll = undefined;
    });
    return this.currentPoll;
  }

  private async poll(reviewerId?: string): Promise<void> {
    const manual = reviewerId !== undefined;
    let dirty = false;
    try {
      const config = await this.store.loadConfig();
      let reviewers = activeSlackReviewers(config.slackReviewers);
      if (manual) {
        reviewers = reviewers.filter((reviewer) => reviewer.id === reviewerId);
        if (!reviewers.length) throw new Error("Choose an enabled reviewer with a Slack channel");
      }
      if (!reviewers.length) return;
      const state = await this.loadState();
      let limited = false;
      const live = this.eventsLive();
      const polling = this.polling(config);
      // With events arriving, a channel is read when an event says so, plus a slow sweep in case
      // one was missed. Without them, each reviewer on its own cadence (Settings → Polling).
      const eventSweep =
        !manual && live && this.now() - this.lastChannelPoll >= EVENT_FALLBACK_CHANNEL_POLL_MS;
      if (eventSweep) this.lastChannelPoll = this.now();
      const poked = manual ? undefined : new Set(this.channelsPoked);
      if (poked) this.channelsPoked.clear();
      for (const reviewer of reviewers) {
        const due = manual || (live ? eventSweep : this.pollDue(polling, reviewer, "channel"));
        if (!due && !poked?.has(reviewer.channelId)) continue;
        const before = reviewerStateFor(state, reviewer).cursor;
        try {
          dirty =
            (await this.apiLog.scope("channel", reviewer.id, () =>
              scanChannel(this.ctx, reviewer, state, config),
            )) || dirty;
        } catch (err) {
          // Slack signed out, channel not allowed, or a network blip: try again next tick.
          limited = this.noteSlackError(err);
          if (manual) throw err;
          if (limited) break;
        }
        // A new message (not the first look that primes the cursor) means people are around.
        const after = reviewerStateFor(state, reviewer).cursor;
        this.pollRan(polling, reviewer, "channel", before !== undefined && after !== before);
      }
      // Threads are polled less often than the channel: one API call per watched thread.
      const threadSweep =
        !manual && live && this.now() - this.lastThreadPoll >= EVENT_FALLBACK_THREAD_POLL_MS;
      const threadsPoked = manual ? undefined : new Set(this.threadsPoked);
      // Threads with a fix loop waiting for the agent's push are read on the loop's clock.
      if (
        threadsPoked &&
        !limited &&
        this.now() - this.lastFixLoopPoll >= fixLoopPollMs(this.ctx)
      ) {
        this.lastFixLoopPoll = this.now();
        for (const key of fixLoopThreads(state, reviewers)) threadsPoked.add(key);
      }
      if (threadsPoked) this.threadsPoked.clear();
      if (!limited) {
        if (threadSweep) this.lastThreadPoll = this.now();
        for (const reviewer of reviewers) {
          if (!slackReviewerWatchesThreads(reviewer)) continue;
          const sweep = manual || (live ? threadSweep : this.pollDue(polling, reviewer, "threads"));
          if (!sweep && !threadsPoked?.size) continue;
          const before = threadFingerprint(state.reviewers[reviewer.id] ?? {});
          try {
            dirty =
              (await this.apiLog.scope("threads", reviewer.id, () =>
                scanThreads(this.ctx, reviewer, state, config, sweep ? undefined : threadsPoked),
              )) || dirty;
          } catch (err) {
            // Slack signed out or a blip: try again next poll.
            limited = this.noteSlackError(err);
            if (manual) throw err;
            if (limited) break;
          }
          if (sweep && !live) {
            const after = threadFingerprint(state.reviewers[reviewer.id] ?? {});
            this.pollRan(polling, reviewer, "threads", after !== before);
          }
        }
      }
      const mentions = manual ? [] : [...this.mentionsPoked.values()];
      if (!manual) this.mentionsPoked.clear();
      if (!limited && mentions.length) {
        for (const reviewer of reviewers) {
          try {
            // A tagged reply is a thread read: logged with the thread poll.
            dirty =
              (await this.apiLog.scope("threads", reviewer.id, () =>
                scanMentions(this.ctx, reviewer, state, config, mentions, this.mentionsHandled),
              )) || dirty;
          } catch (err) {
            if (this.noteSlackError(err)) {
              limited = true;
              break;
            }
          }
        }
      }
      if (!limited) {
        for (const reviewer of reviewers) {
          const pokedByWebhook = this.autoPoked.delete(reviewer.id);
          const pollMs = manual || pokedByWebhook ? 0 : this.autoReviewWait(polling, reviewer);
          const lastBefore = this.lastAutoPoll.get(reviewer.id);
          const before = autoReviewFingerprint(state.reviewers[reviewer.id] ?? {});
          // Forge errors are per repo inside; anything else waits for the next poll.
          const forgePoll = this.apiLog.scope("autoReview", reviewer.id, () =>
            pollAutoReview(this.ctx, reviewer, state, config, pollMs),
          );
          dirty = (await (manual ? forgePoll : forgePoll.catch(() => false))) || dirty;
          if (this.lastAutoPoll.get(reviewer.id) !== lastBefore) {
            const after = autoReviewFingerprint(state.reviewers[reviewer.id] ?? {});
            this.pollRan(polling, reviewer, "autoReview", after !== before);
          }
        }
      }
      if (!manual) dirty = (await this.pollAccuracyWatch(reviewers, state)) || dirty;
      if (!limited && !manual) dirty = (await this.pollOutcomes(reviewers, state, config)) || dirty;
      if (!limited && !manual) dirty = (await this.pollDigests(reviewers, state, config)) || dirty;
      if (!limited) this.backoffMs = 0;
    } finally {
      if (dirty) {
        const save = this.saveState();
        await (manual ? save : save.catch(() => undefined));
      }
    }
  }

  /**
   * Accuracy watch: start a benchmark run when one is due, record finished ones and post drops.
   * Runs in the background; a poll only starts or reads them.
   */
  private async pollAccuracyWatch(reviewers: SlackReviewer[], state: StateFile): Promise<boolean> {
    let dirty = false;
    const host = {
      benchmarks: this.benchmarks,
      postToChannel: (reviewer: SlackReviewer, text: string) => this.postToChannel(reviewer, text),
      now: () => this.now(),
    };
    for (const reviewer of reviewers) {
      const rs = reviewerStateFor(state, reviewer);
      if (reviewer.accuracyWatch.cadence === "off" && !rs.accuracyWatch?.pending) continue;
      dirty = (await tickAccuracyWatch(host, reviewer, rs).catch(() => false)) || dirty;
    }
    return dirty;
  }

  /**
   * Outcome watch: check merged PRs the reviewers reviewed for reverts, fixes and new Sentry
   * issues, a few per poll (see `reviewerOutcomes.ts`). Forge reads count as thread reads.
   */
  private async pollOutcomes(
    reviewers: SlackReviewer[],
    state: StateFile,
    config: LocusConfig,
  ): Promise<boolean> {
    let dirty = false;
    const host = {
      forge: this.ctx.forge,
      readPull: (pr: ParsedPullUrl) => this.readPull(pr),
      forgeAccount: (cfg: LocusConfig, pr: ParsedPullUrl) => this.forgeAccount(cfg, pr),
      postInThread: (reviewer: SlackReviewer, threadTs: string, text: string) =>
        this.ctx.postInThread(reviewer, threadTs, text),
      benchmarks: this.benchmarks,
      ...(this.deps.fetch ? { fetchFn: this.deps.fetch } : {}),
      now: () => this.now(),
    };
    for (const reviewer of reviewers) {
      const rs = state.reviewers[reviewer.id];
      if (!rs?.outcomeWatch?.length) continue;
      dirty =
        (await this.apiLog
          .scope("threads", reviewer.id, () => pollOutcomeWatch(host, reviewer, rs, config))
          .catch(() => false)) || dirty;
    }
    return dirty;
  }

  /** `GET …/accuracy-watch`: the watch's settings and recent results, newest first. */
  async accuracyWatch(reviewerId: string): Promise<SlackAccuracyWatchResponse | undefined> {
    const config = await this.store.loadConfig();
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId);
    if (!reviewer) return undefined;
    const watch = (await this.loadState()).reviewers[reviewerId]?.accuracyWatch;
    return {
      settings: reviewer.accuracyWatch,
      results: [...(watch?.results ?? [])].reverse(),
      ...(watch?.pending ? { running: watch.pending } : {}),
      ...(watch?.changedAt ? { changedAt: watch.changedAt } : {}),
      ...(watch?.scheduledAt ? { scheduledAt: watch.scheduledAt } : {}),
    };
  }

  /**
   * The daily digest and the weekly impact post when due, and stale-PR nudges at most every 10
   * minutes per reviewer. No model call; forge reads are bounded per pass (see
   * `reviewerDigest.ts`; the impact post reads only the state, see `reviewerImpact.ts`).
   */
  private async pollDigests(
    reviewers: SlackReviewer[],
    state: StateFile,
    config: LocusConfig,
  ): Promise<boolean> {
    let dirty = false;
    for (const reviewer of reviewers) {
      if (
        !reviewer.digest.enabled &&
        !reviewer.staleNudge.enabled &&
        !reviewer.impactReport.enabled
      ) {
        continue;
      }
      try {
        dirty =
          (await this.apiLog.scope("digest", reviewer.id, async () => {
            let changed = await pollSlackDigest(this.ctx, reviewer, state, config);
            changed = (await pollSlackImpactReport(this.ctx, reviewer, state)) || changed;
            const last = this.lastNudgePoll.get(reviewer.id);
            if (
              reviewer.staleNudge.enabled &&
              (last === undefined || this.now() - last >= SLACK_STALE_NUDGE_POLL_MS)
            ) {
              this.lastNudgePoll.set(reviewer.id, this.now());
              changed =
                (await pollStaleNudges(this.ctx, reviewer, state, this.nudgeChecks)) || changed;
            }
            return changed;
          })) || dirty;
      } catch (err) {
        if (this.noteSlackError(err)) break;
      }
    }
    return dirty;
  }

  /**
   * Post a reviewer's digest now, whatever the time and whether today's went out (Settings →
   * Send digest now). Doesn't count as today's digest. Nothing is posted when no PR is open.
   */
  async sendDigestNow(reviewerId: string): Promise<SlackDigestResult> {
    const config = await this.store.loadConfig();
    const reviewer = activeSlackReviewers(config.slackReviewers).find(
      (row) => row.id === reviewerId,
    );
    if (!reviewer) throw new Error("Choose an enabled reviewer with a Slack channel");
    if (this.now() < this.backoffUntil) {
      throw new Error("Slack is rate limiting reviewers. Try again shortly.");
    }
    const state = await this.loadState();
    const result = await this.apiLog.scope("digest", reviewer.id, () =>
      postSlackDigest(this.ctx, reviewer, state, config, false),
    );
    if (result.posted) await this.saveState();
    return result;
  }

  /**
   * Post a reviewer's weekly impact post now, whatever the day (Settings → Send now). Doesn't
   * count as the week's post. Nothing is posted when no review ran to the end in the last 7 days.
   */
  async sendImpactNow(reviewerId: string): Promise<SlackImpactResult> {
    const config = await this.store.loadConfig();
    const reviewer = activeSlackReviewers(config.slackReviewers).find(
      (row) => row.id === reviewerId,
    );
    if (!reviewer) throw new Error("Choose an enabled reviewer with a Slack channel");
    if (this.now() < this.backoffUntil) {
      throw new Error("Slack is rate limiting reviewers. Try again shortly.");
    }
    const state = await this.loadState();
    const result = await this.apiLog.scope("digest", reviewer.id, () =>
      postSlackImpactReport(this.ctx, reviewer, state, false),
    );
    if (result.posted) await this.saveState();
    return result;
  }

  /** The last merge gate status and code scanning upload the forge refused, for the health check. */
  private async gateErrorFor(reviewerId: string) {
    const state = await this.loadState().catch(() => undefined);
    const gateError = state?.reviewers[reviewerId]?.gateError;
    const codeScanningError = state?.reviewers[reviewerId]?.codeScanningError;
    return {
      ...(gateError ? { gateError } : {}),
      ...(codeScanningError ? { codeScanningError } : {}),
    };
  }

  /** Setup health check for one reviewer (enabled or not). No model call. */
  async health(reviewerId: string): Promise<SlackReviewerHealthReport | undefined> {
    const config = await this.store.loadConfig();
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId);
    if (!reviewer) return undefined;
    const slack = this.deps.slack;
    const polling = this.polling(config);
    return runSlackReviewerHealth(reviewer, {
      config,
      now: () => this.now(),
      ...(slack.status ? { slackStatus: () => slack.status!() } : {}),
      ...(slack.reviewerProbe
        ? { slackProbe: (channelId: string) => slack.reviewerProbe!(channelId) }
        : {}),
      eventsLive: this.eventsLive(),
      benchmarkCases: async () =>
        (await this.benchmarks.listSets(reviewer.id)).reduce((sum, row) => sum + row.cases, 0),
      ...(await this.gateErrorFor(reviewer.id)),
      ...(this.stateSaveFailing()
        ? {
            stateSaveError: {
              at: new Date(this.stateSaves.lastError!.at).toISOString(),
              message: this.stateSaves.lastError!.message,
              failures: this.stateSaves.failures,
            },
          }
        : {}),
      channelPollSec: Math.round((this.deps.channelPollMs ?? polling.channelSec * 1000) / 1000),
      forge: this.forge,
      cliSandboxProblem: (provider) => {
        try {
          reviewCliSpawner({
            provider,
            workspace: this.checkoutsDir,
            locusHome: this.store.dataDir,
            ...(this.deps.cliSandbox?.env
              ? {}
              : { env: cliSandboxEnv(config.advanced.cliSandbox) }),
            ...this.deps.cliSandbox,
          });
          return undefined;
        } catch (err) {
          return errorText(err);
        }
      },
    });
  }

  /** Settings → Polling, with defaults. */
  private polling(config: LocusConfig): SlackReviewerPolling {
    return config.slackReviewerPolling ?? parseSlackReviewerPolling(undefined);
  }

  /** Test overrides for the base interval of each read. */
  private pollOverride(kind: SlackReviewerPollKind): number | undefined {
    if (kind === "channel") return this.deps.channelPollMs;
    if (kind === "threads") return this.deps.threadPollMs;
    return this.deps.autoReviewPollMs;
  }

  /** Smart polling: a review or answer queued, running, or ended a few minutes ago. */
  private reviewerBusy(reviewerId: string): boolean {
    if ((this.inFlight.get(reviewerId) ?? 0) > 0) return true;
    const ended = this.lastWorkAt.get(reviewerId);
    return ended !== undefined && this.now() - ended < SLACK_POLL_BUSY_GRACE_MS;
  }

  private pollSignals(reviewer: SlackReviewer, kind: SlackReviewerPollKind) {
    const override = this.pollOverride(kind);
    return {
      now: this.now(),
      busy: this.reviewerBusy(reviewer.id),
      ...(override !== undefined ? { overrideMs: override } : {}),
    };
  }

  private pollDue(
    polling: SlackReviewerPolling,
    reviewer: SlackReviewer,
    kind: SlackReviewerPollKind,
  ): boolean {
    const cadence = this.cadence.get(`${reviewer.id}:${kind}`);
    return slackPollDue(polling, kind, cadence, this.pollSignals(reviewer, kind));
  }

  private pollWait(
    polling: SlackReviewerPolling,
    reviewer: SlackReviewer,
    kind: SlackReviewerPollKind,
  ): number {
    const cadence = this.cadence.get(`${reviewer.id}:${kind}`);
    return slackPollWaitMs(polling, kind, cadence, this.pollSignals(reviewer, kind));
  }

  /** A read ran: speed up if it found something, else let adaptive and smart modes slow down. */
  private pollRan(
    polling: SlackReviewerPolling,
    reviewer: SlackReviewer,
    kind: SlackReviewerPollKind,
    activity: boolean,
  ): void {
    const key = `${reviewer.id}:${kind}`;
    this.cadence.set(
      key,
      nextSlackPollCadence(polling, kind, this.cadence.get(key), {
        ...this.pollSignals(reviewer, kind),
        activity,
      }),
    );
  }

  /**
   * A forge webhook named `repo`: every enabled `autoReview` reviewer covering it reads its repos
   * on the next tick, through the same planner as a poll (so nothing is reviewed twice). Returns
   * the ids woken. Polling carries on, slowed to a fallback while webhooks keep arriving.
   */
  async wakeFromWebhook(repo: string): Promise<string[]> {
    const config = await this.store.loadConfig();
    const woken = slackReviewersForWebhookRepo(activeSlackReviewers(config.slackReviewers), repo);
    for (const reviewer of woken) {
      this.autoPoked.add(reviewer.id);
      this.webhookAt.set(reviewer.id, this.now());
    }
    if (woken.length) {
      // Tracked like a review, so `idle()` waits for it; a poll already running leaves the poke
      // for the next tick.
      const wake: Promise<void> = this.tick()
        .catch(() => undefined)
        .finally(() => this.tasks.delete(wake));
      this.tasks.add(wake);
    }
    return woken.map((reviewer) => reviewer.id);
  }

  /** Count a finished live run for the metrics endpoint. */
  private observeRun(reviewerId: string, run: SlackReviewRun, seconds?: number): void {
    let counters = this.metricCounters.get(reviewerId);
    if (!counters) {
      counters = emptySlackReviewerMetricCounters();
      this.metricCounters.set(reviewerId, counters);
    }
    observeSlackReviewRun(counters, run, seconds);
  }

  /** Every reviewer's metrics in the Prometheus text format. */
  async metricsText(): Promise<string> {
    const config = await this.store.loadConfig();
    const state = await this.loadState().catch(() => undefined);
    const jobs = [...this.active.values()];
    return formatSlackReviewerMetrics(
      (config.slackReviewers ?? []).map((reviewer) => {
        const ledger = state?.reviewers[reviewer.id]?.stats;
        const counters = this.metricCounters.get(reviewer.id);
        return {
          id: reviewer.id,
          ...(reviewer.name ? { name: reviewer.name } : {}),
          enabled: reviewer.enabled,
          ...(counters ? { counters } : {}),
          queued: jobs.filter((row) => row.reviewerId === reviewer.id && row.status === "queued")
            .length,
          running: jobs.filter((row) => row.reviewerId === reviewer.id && row.status === "running")
            .length,
          ...(ledger ? { stats: summarizeSlackReviewStats(ledger, { now: this.now() }) } : {}),
          webhooksLive: this.webhooksLive(reviewer.id),
        };
      }),
      { stateSaveFailures: this.stateSaves.failures },
    );
  }

  /** The last state save failed, and none has worked since. */
  private stateSaveFailing(): boolean {
    const last = this.stateSaves.lastError;
    return Boolean(last && (this.stateSaves.okAt === undefined || this.stateSaves.okAt < last.at));
  }

  /** Webhooks reached this reviewer within the last hour. */
  private webhooksLive(reviewerId: string): boolean {
    const at = this.webhookAt.get(reviewerId);
    return at !== undefined && this.now() - at < SLACK_REVIEWER_WEBHOOK_LIVE_MS;
  }

  /** The `autoReview` wait: Settings → Polling, or the slow fallback while webhooks are live. */
  private autoReviewWait(polling: SlackReviewerPolling, reviewer: SlackReviewer): number {
    const wait = this.pollWait(polling, reviewer, "autoReview");
    return this.webhooksLive(reviewer.id)
      ? Math.max(wait, SLACK_REVIEWER_WEBHOOK_FALLBACK_POLL_MS)
      : wait;
  }

  /** What each enabled reviewer polls at now, for Settings → Reviewers → Polling. */
  async pollStatus(): Promise<Record<string, SlackReviewerPollStatus>> {
    const config = await this.store.loadConfig();
    const polling = this.polling(config);
    const live = this.eventsLive();
    const quiet =
      polling.mode === "smart" &&
      !inSlackReviewerActiveHours(polling.activeHours, new Date(this.now()));
    const out: Record<string, SlackReviewerPollStatus> = {};
    for (const reviewer of activeSlackReviewers(config.slackReviewers)) {
      const busy = polling.mode === "smart" && this.reviewerBusy(reviewer.id);
      const offHours =
        quiet && !busy && Boolean(this.cadence.get(`${reviewer.id}:channel`)?.offHours);
      out[reviewer.id] = {
        events: live,
        channelMs: live
          ? EVENT_FALLBACK_CHANNEL_POLL_MS
          : this.pollWait(polling, reviewer, "channel"),
        ...(slackReviewerWatchesThreads(reviewer)
          ? {
              threadsMs: live
                ? EVENT_FALLBACK_THREAD_POLL_MS
                : this.pollWait(polling, reviewer, "threads"),
            }
          : {}),
        ...(reviewer.autoReview && reviewer.repos.length
          ? { autoReviewMs: this.autoReviewWait(polling, reviewer) }
          : {}),
        ...(this.webhooksLive(reviewer.id) ? { webhooks: true } : {}),
        ...(busy ? { busy: true } : {}),
        ...(offHours ? { offHours: true } : {}),
      };
    }
    return out;
  }

  /** The PR, or undefined when it can't be read (keep watching and try again later). */
  private async readPull(
    pr: ParsedPullUrl,
  ): Promise<Awaited<ReturnType<SlackReviewerForge["getPull"]>> | undefined> {
    try {
      const config = await this.store.loadConfig();
      const account = await this.forgeAccount(config, pr);
      return await this.forge.getPull(account, pr.owner, pr.repo, pr.number);
    } catch {
      return undefined;
    }
  }

  private async forgeAccount(
    config: LocusConfig,
    pr: Pick<ParsedPullUrl, "host" | "repoUrl">,
  ): Promise<GitForgeAccount> {
    const resolved = resolveForgeAccount(config.forges, { url: pr.repoUrl });
    if (!resolved) throw new Error(`no forge account for ${pr.host}`);
    return this.deps.freshForgeToken
      ? await this.deps.freshForgeToken(resolved)
      : await withFreshForgeToken(this.store, resolved, this.deps.fetch ?? fetch);
  }

  /**
   * Review one PR now (Settings "Try it", HTTP route). Replies go to `threadTs` when given. A dry
   * run posts nothing to the PR or Slack, records nothing, and reviews even an already-reviewed
   * commit; the run carries the findings. `fullRereview` reviews the full PR diff in a live run.
   */
  async reviewNow(
    reviewerId: string,
    url: string,
    threadTs?: string,
    opts: {
      dryRun?: boolean;
      fullRereview?: boolean;
      /** Review these commits instead of the PR's head (a benchmark case). Dry runs only. */
      pin?: SlackReviewPin;
      /** Settings to change for this run only. Dry runs only. */
      override?: SlackBenchmarkOverride;
      /** A shadow run: in the reviewer's shadow lane. Pinned dry runs only. */
      shadowId?: string;
    } = {},
  ): Promise<SlackReviewRun> {
    const config = await this.store.loadConfig();
    const saved = (config.slackReviewers ?? []).find((row) => row.id === reviewerId);
    if (!saved) throw new Error(`No Slack reviewer ${reviewerId}`);
    if (saved.hostedElsewhere && !opts.dryRun)
      throw new Error(
        `${saved.name} runs on ${saved.hostedElsewhere.host} now. Use a dry run here, or import it on this machine to move it back.`,
      );
    if ((opts.pin || opts.override) && !opts.dryRun)
      throw new Error("A pinned commit or settings override needs a dry run");
    let reviewer = opts.dryRun ? applySlackBenchmarkOverride(saved, opts.override) : saved;
    // A benchmark replay reviews old commits, but the other repos' default branches have moved
    // on: cross-repo impact stays off unless the run's override turns it on.
    if (opts.pin && !opts.shadowId && opts.override?.crossRepoImpact === undefined) {
      reviewer = { ...reviewer, crossRepoImpact: { ...reviewer.crossRepoImpact, enabled: false } };
    }
    if (threadTs && !reviewer.channelId && !opts.dryRun)
      throw new Error("Pick a Slack channel for this reviewer first");
    const pr = parsePullUrl(url);
    if (!pr) throw new Error("Not a pull request URL");
    let run: SlackReviewRun | undefined;
    await this.enqueue(
      opts.dryRun
        ? {
            reviewer,
            pr,
            url,
            channelId: reviewer.channelId,
            dryRun: true,
            ...(opts.pin ? { pin: opts.pin } : {}),
            ...(opts.pin && opts.shadowId ? { shadowId: opts.shadowId } : {}),
          }
        : {
            reviewer,
            pr,
            url,
            channelId: reviewer.channelId,
            messageTs: threadTs,
            fullRereview: opts.fullRereview,
          },
      (result) => {
        run = result;
      },
    );
    if (!run) throw new Error("Review is already queued for this pull request");
    return run;
  }

  /** Review a local branch before its PR exists (`POST …/local-review`). See `reviewLocal.ts`. */
  reviewLocal(reviewerId: string, body: unknown): Promise<SlackLocalReviewResult> {
    return reviewLocalBranch(this.localReviewHost(), reviewerId, body);
  }

  /** Dismiss findings of a branch's last local review (`POST …/local-review/dismiss`). */
  dismissLocal(reviewerId: string, body: unknown): ReturnType<typeof dismissLocalFindings> {
    return dismissLocalFindings(this.localReviewHost(), reviewerId, body);
  }

  private localReviewHost(): SlackLocalReviewHost {
    return {
      loadConfig: () => this.store.loadConfig(),
      loadState: () => this.loadState(),
      saveState: () => this.saveState(),
      now: () => this.now(),
      run: async (job) => {
        let run: SlackReviewRun | undefined;
        await this.enqueue(job, (result) => {
          run = result;
        });
        if (!run) throw new Error("The local review failed; see the server log");
        return run;
      },
    };
  }

  /**
   * Run `task` once one of the reviewer's `limit` slots is free and nothing else for the same `key`
   * (a PR) is running. Waiting tasks start in order, but one whose PR is busy lets later ones
   * pass. Returns when it is done.
   */
  private chain(
    slot: { reviewerId: string; key?: string; limit?: number },
    task: () => Promise<void>,
  ): Promise<void> {
    const { reviewerId, key, limit = 1 } = slot;
    this.inFlight.set(reviewerId, (this.inFlight.get(reviewerId) ?? 0) + 1);
    let lane = this.lanes.get(reviewerId);
    if (!lane) {
      lane = { limit, running: 0, busy: new Set(), waiting: [] };
      this.lanes.set(reviewerId, lane);
    }
    const slots = lane;
    slots.limit = Math.max(1, limit);
    const next: Promise<void> = new Promise<void>((resolve) => {
      slots.waiting.push({ key, start: resolve });
      pumpReviewLane(slots);
    })
      // A job queued from inside a poll is still the review's own work in Live logs.
      .then(() => this.apiLog.scope("review", reviewerId, task))
      .catch(() => undefined)
      .finally(() => {
        slots.running -= 1;
        if (key) slots.busy.delete(key);
        const left = (this.inFlight.get(reviewerId) ?? 1) - 1;
        if (left > 0) this.inFlight.set(reviewerId, left);
        else this.inFlight.delete(reviewerId);
        this.lastWorkAt.set(reviewerId, this.now());
        this.tasks.delete(next);
        pumpReviewLane(slots);
        if (!slots.running && !slots.waiting.length && this.lanes.get(reviewerId) === slots)
          this.lanes.delete(reviewerId);
        // Shadow runs start only once the reviewer's live work is done.
        if (
          !reviewerId.endsWith(SHADOW_LANE) &&
          !reviewerId.endsWith(BENCHMARK_LANE) &&
          !this.lanes.has(reviewerId)
        )
          this.shadowService?.pump(reviewerId);
      });
    this.tasks.add(next);
    return next;
  }

  /** Whether a new run for PR `key` would have to wait for a slot or for that PR. */
  private wouldWait(reviewerId: string, key: string, limit: number): boolean {
    const lane = this.lanes.get(reviewerId);
    if (!lane) return false;
    return (
      lane.running + lane.waiting.length >= Math.max(1, limit) ||
      lane.busy.has(key) ||
      lane.waiting.some((row) => row.key === key)
    );
  }

  /** Track a queued job for the "In progress" list. Returns start and finish callbacks. */
  private track(row: Omit<SlackReviewActive, "status" | "since">): {
    start: (traceId?: string) => void;
    finish: () => void;
  } {
    const id = ++this.activeSeq;
    this.active.set(id, {
      ...row,
      ...(row.replay ? {} : { conversationId: reviewConversationId(row) }),
      status: "queued",
      since: new Date(this.now()).toISOString(),
    });
    return {
      start: (traceId?: string) => {
        const entry = this.active.get(id);
        if (entry) {
          entry.status = "running";
          if (traceId) entry.traceId = traceId;
        }
      },
      finish: () => {
        this.active.delete(id);
      },
    };
  }

  private enqueue(job: ReviewJob, done?: (run: SlackReviewRun) => void): Promise<void> {
    const key = `${job.reviewer.id}:${slackReviewPullKey(job.pr)}${job.dryRun ? ":dry" : ""}${job.pin ? `@${job.pin.headSha}` : ""}${job.shadowId ? `#${job.shadowId}` : ""}${job.local ? `~${job.local.id}` : ""}`;
    if (this.pending.has(key)) return this.pendingRuns.get(key) ?? Promise.resolve();
    // Kept by the retry, so a retried post can find the review an earlier attempt left.
    job.postKey ??= randomUUID();
    const prKey = slackReviewPullKey(job.pr);
    // Shadow runs have a lane of their own, one at a time, so a live review never waits for one.
    // Benchmark replays too, so a sweep of cases never holds up a PR someone is waiting on.
    const lane = job.shadowId
      ? `${job.reviewer.id}${SHADOW_LANE}`
      : job.pin
        ? `${job.reviewer.id}${BENCHMARK_LANE}`
        : job.reviewer.id;
    const limit = job.shadowId ? 1 : job.reviewer.maxConcurrentReviews;
    this.pending.add(key);
    const tracked = this.track({
      reviewerId: job.reviewer.id,
      pr: slackReviewPullLabel(job.pr),
      url: job.url,
      kind: "review",
      ...(job.messageTs && !job.dryRun
        ? { channelId: job.channelId, threadTs: job.messageTs }
        : {}),
      ...(job.dryRun ? { dryRun: true } : {}),
      ...(job.pin ? { replay: true } : {}),
    });
    const saved = this.saveQueued(job);
    const ahead = this.inFlight.get(job.reviewer.id) ?? 0;
    const waits = ahead > 0 && this.wouldWait(job.reviewer.id, prKey, limit);
    if (waits && job.messageTs && !job.dryRun) {
      void this.say(job, "queued", {
        ahead: reviewPlural(ahead, "review"),
        sha: undefined,
      });
    }
    const run = this.chain({ reviewerId: lane, key: prKey, limit }, async () => {
      const trace = this.openTrace(
        { reviewerId: job.reviewer.id, pr: slackReviewPullLabel(job.pr), kind: "review" },
        tracked,
      );
      try {
        const wasSaved = await saved;
        const started = this.now();
        const reviewed = await this.reviewWithRetry(job, trace);
        if (!job.dryRun && !job.pin && !job.shadowId) {
          this.observeRun(job.reviewer.id, reviewed, (this.now() - started) / 1000);
        }
        const run = withThread(
          (await this.closeTrace(trace, reviewed, Boolean(job.pin))) ?? reviewed,
          job.channelId,
          job.messageTs,
        );
        // Benchmark replays keep their own record, not a place in Recent reviews.
        if (!job.pin) await this.remember(run, wasSaved ? job : undefined);
        done?.(run);
        void this.afterLiveRun(job, run);
      } finally {
        await this.closeTrace(trace, undefined, Boolean(job.pin));
        this.pending.delete(key);
        this.pendingRuns.delete(key);
        tracked.finish();
      }
    });
    this.pendingRuns.set(key, run);
    return run;
  }

  /**
   * Save a channel or thread review in the state's queue before it runs, so a restart replays it.
   * Dry runs and HTTP runs with no thread aren't saved. Resolves to whether it was saved.
   */
  private async saveQueued(job: ReviewJob): Promise<boolean> {
    if (job.dryRun || !job.messageTs) return false;
    const state = await this.loadState();
    const queue = (state.queue ??= []);
    const same = (row: QueuedJob) =>
      row.reviewerId === job.reviewer.id && row.url === job.url && row.messageTs === job.messageTs;
    if (!queue.some(same)) {
      queue.push({
        reviewerId: job.reviewer.id,
        url: job.url,
        channelId: job.channelId,
        messageTs: job.messageTs,
        ...(job.requestTs ? { requestTs: job.requestTs } : {}),
        ...(job.rereview ? { rereview: true } : {}),
        ...(job.retry ? { retry: true } : {}),
        ...(job.fullRereview ? { fullRereview: true } : {}),
        ...(job.options ? { options: job.options } : {}),
        ...(job.force ? { force: true } : {}),
        ...(job.replays ? { replays: job.replays } : {}),
        at: new Date(this.now()).toISOString(),
      });
    }
    await this.saveState().catch(() => undefined);
    return true;
  }

  /** Save a thread question in the state's `answers` queue before it runs, so a restart asks it again. */
  private async saveQueuedAnswer(job: AnswerJob): Promise<void> {
    job.queueId ??= randomUUID();
    try {
      const state = await this.loadState();
      const answers = (state.answers ??= []);
      if (!answers.some((row) => row.id === job.queueId)) {
        answers.push({
          id: job.queueId,
          reviewerId: job.reviewer.id,
          url: job.url,
          channelId: job.channelId,
          threadTs: job.threadTs,
          question: job.question,
          ...(job.asker ? { asker: job.asker } : {}),
          ...(job.fromApp ? { fromApp: true } : {}),
          ...(job.replays ? { replays: job.replays } : {}),
          at: new Date(this.now()).toISOString(),
        });
      }
      await this.saveState();
    } catch {
      /* Only a restart's replay is lost: the question is still answered now. */
    }
  }

  /** The question was answered (or failed): it leaves the `answers` queue. */
  private async dropQueuedAnswer(id: string | undefined): Promise<void> {
    if (!id) return;
    try {
      const state = await this.loadState();
      if (!state.answers?.some((row) => row.id === id)) return;
      state.answers = state.answers.filter((row) => row.id !== id);
      if (!state.answers.length) delete state.answers;
      await this.saveState();
    } catch {
      /* A stale entry is replayed at most `MAX_QUEUE_REPLAYS` times. */
    }
  }

  /**
   * Run a review, and once more after `retryDelayMs` when it failed on an error that usually
   * passes (rate limit, overload, timeout, dropped connection). The thread hears about the retry.
   */
  private async reviewWithRetry(
    job: ReviewJob,
    trace?: SlackReviewTraceRecorder,
  ): Promise<SlackReviewRun> {
    const first = await runReview(this.pipeline, job, trace);
    if (first.outcome !== "failed" || job.dryRun || !first.reason || !first.retryable) {
      return first;
    }
    const label = slackReviewPullLabel(job.pr);
    const hint = first.retryAfterMs;
    if (hint && hint > MAX_SCHEDULED_RETRY_MS) {
      // Hours away (a plan quota): a retry before then would only fail again.
      trace?.note(`Not retrying: the provider asked to wait ${formatWait(hint)}`);
      await this.postText(
        job,
        `:hourglass: The provider asked to wait ${formatWait(hint)} before the next try. Reply *retry* in this thread after that.`,
      );
      return first;
    }
    if (hint && hint > MAX_INLINE_RETRY_WAIT_MS) {
      // Minutes away: free the slot for other PRs and come back when the provider is ready.
      const at = new Date(this.now() + hint).toISOString().slice(11, 16);
      trace?.note(`Retrying at ${at} UTC, when the provider asked`);
      await this.postText(
        job,
        `:repeat: That looked temporary, but the provider asked to wait ${formatWait(hint)}. Trying ${label} again at ${at} UTC.`,
      );
      this.retryLater(hint, { ...job, retry: true });
      return first;
    }
    const delay = Math.max(this.deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS, hint ?? 0);
    await this.postText(
      job,
      `:repeat: That looked temporary. Trying ${label} once more in ${Math.round(delay / 1000)}s.`,
    );
    await (this.deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(delay);
    trace?.note(`Retrying after a temporary failure: ${first.reason}`);
    const second = await runReview(this.pipeline, { ...job, retry: true }, trace);
    if (second.outcome === "failed") {
      await this.postText(job, `Reply *retry* in this thread to try again later.`);
    }
    return second;
  }

  /** Queue `job` again after `ms` (the provider's wait). Lost on restart, like any timer. */
  private retryLater(ms: number, job: ReviewJob): void {
    const run = () => void this.enqueue(job).catch(() => undefined);
    if (this.deps.later) {
      this.deps.later(ms, run);
      return;
    }
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      run();
    }, ms);
    timer.unref?.();
    this.retryTimers.add(timer);
  }

  private enqueueAnswer(job: AnswerJob): void {
    const tracked = this.track({
      reviewerId: job.reviewer.id,
      pr: slackReviewPullLabel(job.pr),
      url: job.url,
      kind: "answer",
      channelId: job.channelId,
      threadTs: job.threadTs,
      question: job.question,
      ...(job.asker ? { asker: job.asker } : {}),
      ...(job.fromApp ? { fromApp: true } : {}),
    });
    const slot = {
      reviewerId: job.reviewer.id,
      key: slackReviewPullKey(job.pr),
      limit: job.reviewer.maxConcurrentReviews,
    };
    const saved = this.saveQueuedAnswer(job);
    void this.chain(slot, async () => {
      const trace = this.openTrace(
        { reviewerId: job.reviewer.id, pr: slackReviewPullLabel(job.pr), kind: "answer" },
        tracked,
      );
      try {
        await saved;
        const answered = await answerQuestion(this.ctx, job, trace);
        this.observeRun(job.reviewer.id, answered);
        const run = (await this.closeTrace(trace, answered)) ?? answered;
        await this.remember(withThread(run, job.channelId, job.threadTs));
      } finally {
        await this.closeTrace(trace);
        await this.dropQueuedAnswer(job.queueId);
        tracked.finish();
      }
    });
  }

  /** A top-level post in the reviewer's channel as its `postAs` identity. Returns its ts. */
  private async postToChannel(reviewer: SlackReviewer, text: string): Promise<string | undefined> {
    try {
      const posted = await this.deps.slack.post(
        reviewer.channelId,
        reviewerMessage(reviewer, text),
        undefined,
        undefined,
        reviewer.postAs,
        undefined,
        undefined,
        LOCUS_REVIEWER_METADATA,
      );
      if (!posted?.ts) return undefined;
      this.ownPosts.add(posted.ts);
      if (this.ownPosts.size > MAX_OWN_POSTS) {
        this.ownPosts.delete(this.ownPosts.values().next().value!);
      }
      return posted.ts;
    } catch {
      return undefined;
    }
  }

  /** Keep a run for Recent reviews (saved, so it survives a restart) and drop its queue entry. */
  private async remember(run: SlackReviewRun, job?: ReviewJob): Promise<void> {
    const { retryable: _drop, retryAfterMs: _wait, ...row } = run;
    // Opened before the run joins the state, so a first seed doesn't add it twice.
    const conversations = await this.conversationStore().catch(() => undefined);
    this.recent.unshift(row);
    try {
      conversations?.add(row);
    } catch {
      /* Only Reviews → Chats misses this run. */
    }
    this.recent.length = Math.min(this.recent.length, MAX_RECENT_RUNS);
    if (run.dryRun && !job) return;
    const state = await this.loadState();
    this.recordRunStats(state, run);
    state.runs = this.recent.filter((item) => !item.dryRun);
    if (job && state.queue) {
      state.queue = state.queue.filter(
        (item) =>
          !(
            item.reviewerId === job.reviewer.id &&
            item.url === job.url &&
            item.messageTs === job.messageTs
          ),
      );
    }
    await this.saveState().catch(() => undefined);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Post one status line in the job's thread. Returns the posted message's ts. */
  private async say(
    job: ReviewJob,
    template: keyof SlackReviewerStatusTemplates,
    vars: Record<string, string | number | undefined>,
    prefix = "",
    /** Block Kit for the rendered text (the final reply's buttons); text only when undefined. */
    blocksFor?: (text: string) => unknown[] | undefined,
  ): Promise<string | undefined> {
    if (!job.messageTs || job.dryRun) return undefined;
    const source = job.reviewer.status[template];
    let text = renderSlackReviewerStatus(
      source,
      { url: job.url, label: slackReviewPullLabel(job.pr) },
      vars,
    );
    // A failure line has no usage line of its own: the provider's usage goes under it.
    const quota = typeof vars.providerUsage === "string" ? vars.providerUsage.trim() : "";
    if (
      template === "failed" &&
      quota &&
      !source.includes("{providerUsage}") &&
      !source.includes("{usage}")
    ) {
      text += `\n_${quota}_`;
    }
    return this.postText(job, `${prefix}${text}`, blocksFor);
  }

  private async postText(
    job: Pick<ReviewJob, "reviewer" | "channelId" | "messageTs" | "dryRun">,
    text: string,
    blocksFor?: (text: string) => unknown[] | undefined,
  ): Promise<string | undefined> {
    if (!job.messageTs || job.dryRun) return undefined;
    const message = reviewerMessage(job.reviewer, text);
    const blocks = blocksFor?.(message) ?? slackLongTextBlocks(message);
    const send = (withBlocks?: unknown[]) =>
      this.deps.slack.post(
        job.channelId,
        message,
        job.messageTs,
        undefined,
        job.reviewer.postAs,
        undefined,
        withBlocks,
        LOCUS_REVIEWER_METADATA,
      );
    try {
      // Slack refusing the blocks (invalid_blocks, a missing scope) must not lose the reply.
      const posted = blocks?.length ? await send(blocks).catch(() => send()) : await send();
      if (posted?.ts) {
        this.ownPosts.add(posted.ts);
        if (this.ownPosts.size > MAX_OWN_POSTS) {
          this.ownPosts.delete(this.ownPosts.values().next().value!);
        }
      }
      return posted?.ts;
    } catch {
      // A failed status line must not abort or repeat the review.
      return undefined;
    }
  }
}

/** Changes when a watched thread gets a reply, a reaction change, or a new or finished watch. */
function threadFingerprint(rs: { threads?: Record<string, ThreadEntry> }): string {
  return Object.entries(rs.threads ?? {})
    .map(([key, row]) => `${key}@${row.cursor ?? ""}#${JSON.stringify(row.addressed ?? null)}`)
    .sort()
    .join("|");
}

/** Changes when `autoReview` sees a new, newly ready, updated or closed PR. */
function autoReviewFingerprint(rs: {
  autoReview?: { pulls: Record<string, { ready: boolean; updatedAt?: string }> };
}): string {
  return Object.entries(rs.autoReview?.pulls ?? {})
    .map(([key, row]) => `${key}:${row.ready ? 1 : 0}:${row.updatedAt ?? ""}`)
    .sort()
    .join("|");
}

/** "45s", "12 min", "2 h 5 min". */
function formatWait(ms: number): string {
  if (ms < 90_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
