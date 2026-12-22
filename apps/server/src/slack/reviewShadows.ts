/**
 * Shadow mode for Slack PR reviewers. After a live review that ran to the end, each of the
 * reviewer's `shadows` (sampled by `sampleRate`) reviews the same PR at the same head as a pinned
 * dry run with its `override`: the benchmark's machinery, so nothing is posted or recorded in
 * Recent reviews or the accuracy ledger. Spend goes to the daily budget ledger like any review.
 *
 * Shadow runs wait in a small in-memory backlog per reviewer and start one at a time, only while
 * none of the reviewer's live reviews or answers is queued or running, so a live review never
 * waits for one. A run is skipped (and recorded as skipped) when the backlog is full, when it
 * waited longer than `SHADOW_MAX_WAIT_MS`, when the shadow's own `maxUsdPerDay` or a global daily
 * cap is reached, or when the PR's base commit can't be read. A restart drops the backlog.
 *
 * Results go in the reviewer's state (`shadowRecords`, bounded); later outcomes of the live
 * findings are added by `noteSlackShadowOutcome` where they happen, and people's inline comments
 * are read back from the forge while the reviewer is idle (`refreshComments`). Scoring is
 * `summarizeSlackShadows` in `@locus/shared`.
 */
import { randomBytes } from "node:crypto";
import {
  isLocusReviewComment,
  isSlackBenchmarkBot,
  parsePullUrl,
  pruneSlackShadowRecords,
  slackReviewPullKey,
  slackReviewPullLabel,
  slackShadowCommentWindow,
  slackShadowFindings,
  slackShadowRecentRows,
  slackShadowSpentToday,
  summarizeSlackShadows,
  slackAccuracyWatchSignature,
  SLACK_SHADOW_COMMENTS_MAX,
  SLACK_SHADOW_WINDOWS,
  type GitForgeAccount,
  type LocusConfig,
  type ParsedPullUrl,
  type SlackReviewer,
  type SlackReviewerOverride,
  type SlackReviewRun,
  type SlackShadowComment,
  type SlackShadowRecord,
  type SlackShadowSide,
  type SlackShadowsResponse,
} from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import type { SlackReviewerDeps, SlackReviewerForge } from "./reviewerDeps.js";
import type { ReviewerState, SlackReviewPin, StateFile } from "./reviewerState.js";
import { errorText } from "./reviewerHelpers.js";

/** Shadow runs waiting per reviewer; more are skipped. */
export const SHADOW_BACKLOG_MAX = 10;
/** A shadow run that couldn't start for this long is skipped. */
export const SHADOW_MAX_WAIT_MS = 6 * 60 * 60 * 1000;
/** Re-read a record's PR comments at most this often, and only for this long after the review. */
const COMMENTS_EVERY_MS = 24 * 60 * 60 * 1000;
const COMMENTS_FOR_MS = 14 * 24 * 60 * 60 * 1000;
/** PRs whose comments one idle moment may re-read, and how often per reviewer. */
const COMMENT_PRS_PER_PASS = 2;
const COMMENT_PASS_EVERY_MS = 10 * 60 * 1000;

const LIVE_OUTCOMES = new Set<SlackReviewRun["outcome"]>([
  "approved",
  "commented",
  "changesRequested",
  "clean",
]);

/** What shadow mode needs from `SlackReviewerService`. */
export interface SlackReviewShadowHost {
  store: JsonStore;
  forge: SlackReviewerForge;
  forgeAccount(
    config: LocusConfig,
    pr: Pick<ParsedPullUrl, "host" | "repoUrl">,
  ): Promise<GitForgeAccount>;
  loadState(): Promise<StateFile>;
  saveState(): Promise<void>;
  /** Whether the reviewer has live reviews or answers queued or running. */
  laneBusy(reviewerId: string): boolean;
  /** A pinned dry run with `override`, in the shadow lane. */
  review(
    reviewerId: string,
    url: string,
    pin: SlackReviewPin,
    override: SlackReviewerOverride,
    shadowId: string,
  ): Promise<SlackReviewRun>;
  budgets?: SlackReviewerDeps["budgets"];
  now(): number;
  /** 0 ≤ n < 1, for `sampleRate`. Tests swap this. */
  random?(): number;
}

interface BacklogItem {
  reviewerId: string;
  shadowId: string;
  recordId: string;
  url: string;
  pr: string;
  headSha: string;
  since: number;
}

export class SlackReviewShadows {
  private readonly backlog = new Map<string, BacklogItem[]>();
  private readonly running = new Set<string>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly lastCommentPass = new Map<string, number>();

  constructor(private readonly host: SlackReviewShadowHost) {}

  private stamp(ms = this.host.now()): string {
    return new Date(ms).toISOString();
  }

  /**
   * After a live review: keep a record of it and queue the shadow runs sampled for it. Only
   * reviews that ran to the end, of reviewers with shadows. The caller passes the saved reviewer.
   */
  async afterLive(reviewer: SlackReviewer, run: SlackReviewRun): Promise<void> {
    if (run.partial || !reviewer.shadows.length || run.dryRun || !LIVE_OUTCOMES.has(run.outcome))
      return;
    const pr = parsePullUrl(run.url);
    if (!pr) return;
    const state = await this.host.loadState();
    const rs = state.reviewers[reviewer.id];
    const prKey = slackReviewPullKey(pr);
    const headSha = rs?.reviewed[prKey]?.reviewedSha;
    if (!rs || !headSha) return;
    const record: SlackShadowRecord = {
      id: randomBytes(6).toString("hex"),
      pr: prKey,
      label: slackReviewPullLabel(pr),
      url: run.url,
      headSha,
      at: run.at,
      live: liveSide(run),
      version: slackAccuracyWatchSignature(reviewer),
      shadows: {},
    };
    const queue = this.backlog.get(reviewer.id) ?? [];
    const random = this.host.random ?? Math.random;
    for (const shadow of reviewer.shadows) {
      if (random() >= shadow.sampleRate) {
        record.shadows[shadow.id] = { status: "skipped", reason: "not sampled" };
      } else if (queue.length >= SHADOW_BACKLOG_MAX) {
        record.shadows[shadow.id] = { status: "skipped", reason: "shadow backlog full" };
      } else {
        queue.push({
          reviewerId: reviewer.id,
          shadowId: shadow.id,
          recordId: record.id,
          url: run.url,
          pr: record.label,
          headSha,
          since: this.host.now(),
        });
      }
    }
    if (queue.length) this.backlog.set(reviewer.id, queue);
    rs.shadowRecords = pruneSlackShadowRecords(
      [...(rs.shadowRecords ?? []), record],
      this.host.now(),
    );
    await this.host.saveState().catch(() => undefined);
    this.pump(reviewer.id);
  }

  /** Start the next shadow run when the reviewer is idle; else re-read comments now and then. */
  pump(reviewerId: string): void {
    if (this.running.has(reviewerId) || this.host.laneBusy(reviewerId)) return;
    const queue = this.backlog.get(reviewerId);
    const item = queue?.shift();
    if (queue && !queue.length) this.backlog.delete(reviewerId);
    const last = this.lastCommentPass.get(reviewerId) ?? 0;
    if (!item && this.host.now() - last < COMMENT_PASS_EVERY_MS) return;
    if (!item) this.lastCommentPass.set(reviewerId, this.host.now());
    this.running.add(reviewerId);
    const work: Promise<unknown> = item ? this.runOne(item) : this.refreshComments(reviewerId);
    const task: Promise<void> = work
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.running.delete(reviewerId);
        this.tasks.delete(task);
        if (item) this.pump(reviewerId);
      });
    this.tasks.add(task);
  }

  /** Resolves when no shadow run or comment pass is going (tests). */
  async idle(): Promise<void> {
    while (this.tasks.size) await Promise.all([...this.tasks]);
  }

  /** `GET /api/slack/reviewers/:id/shadows`. */
  async summary(reviewer: SlackReviewer): Promise<SlackShadowsResponse> {
    const state = await this.host.loadState();
    const records = state.reviewers[reviewer.id]?.shadowRecords ?? [];
    const now = this.host.now();
    return {
      shadows: reviewer.shadows,
      windows: SLACK_SHADOW_WINDOWS.map((days) =>
        summarizeSlackShadows(records, reviewer.shadows, { days, now }),
      ),
      recent: slackShadowRecentRows(records),
      pending: (this.backlog.get(reviewer.id) ?? []).map((row) => ({
        shadowId: row.shadowId,
        pr: row.pr,
        since: this.stamp(row.since),
      })),
    };
  }

  /** Put a shadow side on its record and save. */
  private async settle(item: BacklogItem, side: SlackShadowSide): Promise<void> {
    const state = await this.host.loadState();
    const record = state.reviewers[item.reviewerId]?.shadowRecords?.find(
      (row) => row.id === item.recordId,
    );
    if (!record) return;
    record.shadows[item.shadowId] = side;
    await this.host.saveState().catch(() => undefined);
  }

  private async runOne(item: BacklogItem): Promise<void> {
    const skip = (reason: string) => this.settle(item, { status: "skipped", reason });
    const config = await this.host.store.loadConfig();
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === item.reviewerId);
    const shadow = reviewer?.shadows.find((row) => row.id === item.shadowId);
    if (!reviewer || !shadow) return skip("shadow removed");
    if (this.host.now() - item.since > SHADOW_MAX_WAIT_MS) {
      return skip("the reviewer stayed busy");
    }
    const state = await this.host.loadState();
    const records = state.reviewers[item.reviewerId]?.shadowRecords;
    const spent = slackShadowSpentToday(records, shadow.id, this.host.now());
    if (spent >= shadow.maxUsdPerDay) {
      return skip(
        `daily shadow budget reached ($${spent.toFixed(2)} / $${shadow.maxUsdPerDay.toFixed(2)})`,
      );
    }
    const capped = await this.budgetStop(config);
    if (capped) return skip(capped);
    const pr = parsePullUrl(item.url);
    if (!pr) return skip("not a pull request URL");
    let baseSha: string | undefined;
    try {
      const account = await this.host.forgeAccount(config, pr);
      const pull = await this.host.forge.getPull(account, pr.owner, pr.repo, pr.number);
      baseSha = pull.commits[0]?.parents?.[0];
    } catch (err) {
      return skip(`couldn't read the PR (${errorText(err)})`);
    }
    if (!baseSha) return skip("the forge doesn't report the PR's base commit");
    const started = this.stamp();
    let run: SlackReviewRun;
    try {
      run = await this.host.review(
        item.reviewerId,
        item.url,
        { baseSha, headSha: item.headSha },
        shadow.override,
        shadow.id,
      );
    } catch (err) {
      return this.settle(item, { status: "failed", reason: errorText(err), at: started });
    }
    const ran = !run.partial && LIVE_OUTCOMES.has(run.outcome);
    await this.settle(item, {
      ...liveSide(run),
      status: ran ? "done" : "failed",
      ...(ran ? {} : { reason: `${run.outcome}${run.reason ? `: ${run.reason}` : ""}` }),
      at: started,
    });
  }

  /** A daily spend or token cap that is reached (Settings → Advanced → Budgets). */
  private async budgetStop(config: LocusConfig): Promise<string | undefined> {
    const status = this.host.budgets?.status;
    if (!status) return undefined;
    const today = await status.call(this.host.budgets, config).catch(() => undefined);
    if (!today || today.overridden) return undefined;
    if (today.capUsd !== undefined && today.capUsd !== null && today.spentUsd >= today.capUsd) {
      return "daily spend cap reached";
    }
    if (
      today.capTokens !== undefined &&
      today.capTokens !== null &&
      today.spentTokens >= today.capTokens
    ) {
      return "daily token cap reached";
    }
    return undefined;
  }

  /**
   * Read people's inline comments on PRs with recent records, at most `COMMENT_PRS_PER_PASS` PRs a
   * pass, each record at most once a day (`force`: whenever) and for two weeks after its review.
   */
  async refreshComments(reviewerId: string, opts: { force?: boolean } = {}): Promise<number> {
    const state = await this.host.loadState();
    const rs: ReviewerState | undefined = state.reviewers[reviewerId];
    const records = rs?.shadowRecords ?? [];
    const now = this.host.now();
    const due = records.filter(
      (row) =>
        now - Date.parse(row.at) < COMMENTS_FOR_MS &&
        (opts.force ||
          !row.commentsCheckedAt ||
          now - Date.parse(row.commentsCheckedAt) >= COMMENTS_EVERY_MS),
    );
    const prs = [...new Set(due.map((row) => row.pr))].slice(0, COMMENT_PRS_PER_PASS);
    if (!prs.length) return 0;
    const config = await this.host.store.loadConfig();
    let read = 0;
    for (const key of prs) {
      const sample = due.find((row) => row.pr === key)!;
      const pr = parsePullUrl(sample.url);
      if (!pr) continue;
      let account: GitForgeAccount;
      let pull: Awaited<ReturnType<SlackReviewerForge["getPull"]>>;
      try {
        account = await this.host.forgeAccount(config, pr);
        pull = await this.host.forge.getPull(account, pr.owner, pr.repo, pr.number);
      } catch {
        continue;
      }
      read += 1;
      const skip = new Set(
        [pull.author, account.username].filter(Boolean).map((row) => row!.toLowerCase()),
      );
      const human = pull.comments.filter(
        (row) =>
          row.path &&
          row.side !== "LEFT" &&
          !isSlackBenchmarkBot(row.author) &&
          !skip.has(row.author!.toLowerCase()) &&
          !isLocusReviewComment(row.body),
      );
      for (const record of records.filter((row) => row.pr === key)) {
        const window = slackShadowCommentWindow(records, record);
        const comments: SlackShadowComment[] = human
          .filter((row) => {
            const at = Date.parse(row.createdAt);
            return at > window.from && (window.to === undefined || at < window.to);
          })
          .slice(0, SLACK_SHADOW_COMMENTS_MAX)
          .map((row) => {
            const line =
              row.commitId === record.headSha ? (row.originalLine ?? row.line) : row.line;
            return {
              path: row.path!,
              ...(line && line > 0 ? { line } : {}),
              ...(row.author ? { author: row.author } : {}),
              at: row.createdAt,
            };
          });
        record.comments = comments;
        record.commentsCheckedAt = this.stamp(now);
      }
    }
    await this.host.saveState().catch(() => undefined);
    return read;
  }
}

/** A run as one side of a record. */
function liveSide(run: SlackReviewRun): SlackShadowSide {
  return {
    status: "done",
    findings: slackShadowFindings(run.findings),
    ...(typeof run.usd === "number" ? { usd: run.usd } : {}),
    ...(run.model ? { model: run.model } : {}),
    ...(run.usage
      ? { inputTokens: run.usage.inputTokens, outputTokens: run.usage.outputTokens }
      : {}),
    ...(run.traceId ? { traceId: run.traceId } : {}),
  };
}
