/**
 * Accuracy hints applied to a reviewer's settings: by hand from Settings (`apply`), or by
 * auto-tune after a live review when the reviewer has `autoTune: "apply"` (`maybeTune`). Every
 * change is logged in the reviewer's state (`tuneLog`, newest first, bounded) with who, when, what
 * and the evidence, and can be reverted (`revert`). The rules (hysteresis, weekly limit, never
 * `bug` / `security`) are `planSlackReviewAutoTune` in `@locus/shared`.
 *
 * Changes are written to the saved config (`store.saveConfig`), the same file `PUT /api/config`
 * writes; the reviewer service reads it at each poll.
 */
import { randomBytes } from "node:crypto";
import {
  addSlackReviewTuneEntry,
  planSlackReviewAutoTune,
  slackReviewAccuracyHintList,
  slackReviewHintPatch,
  slackReviewTuneEntry,
  slackReviewTuneRevertPatch,
  summarizeSlackReviewStats,
  SLACK_REVIEW_STATS_DEFAULT_DAYS,
  type SlackReviewAccuracyHint,
  type SlackReviewer,
  type SlackReviewTuneEntry,
  type SlackReviewTuning,
} from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import type { StateFile } from "./reviewerState.js";

/** A 4xx for the HTTP layer. */
export class SlackTuneError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export interface SlackReviewAutoTuneHost {
  store: JsonStore;
  loadState(): Promise<StateFile>;
  saveState(): Promise<void>;
  now(): number;
}

type TunePatch = Partial<Pick<SlackReviewer, "skipCategories" | "minConfidence">>;

export class SlackReviewAutoTuner {
  /** One change at a time, so two applies can't both read the old config. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly host: SlackReviewAutoTuneHost) {}

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(task);
    this.chain = next;
    return next;
  }

  private async reviewer(reviewerId: string): Promise<SlackReviewer> {
    const config = await this.host.store.loadConfig();
    const row = (config.slackReviewers ?? []).find((item) => item.id === reviewerId);
    if (!row) throw new SlackTuneError(`No Slack reviewer ${reviewerId}`, 404);
    return row;
  }

  /** Write a patch to one reviewer in the saved config. Returns the reviewer as saved. */
  private async patchConfig(reviewerId: string, patch: TunePatch): Promise<SlackReviewer> {
    const config = await this.host.store.loadConfig();
    let saved: SlackReviewer | undefined;
    config.slackReviewers = (config.slackReviewers ?? []).map((row) => {
      if (row.id !== reviewerId) return row;
      saved = { ...row, ...patch };
      return saved;
    });
    if (!saved) throw new SlackTuneError(`No Slack reviewer ${reviewerId}`, 404);
    await this.host.store.saveConfig(config);
    return saved;
  }

  private stats(state: StateFile, reviewerId: string) {
    return summarizeSlackReviewStats(state.reviewers[reviewerId]?.stats, {
      days: SLACK_REVIEW_STATS_DEFAULT_DAYS,
      now: this.host.now(),
    });
  }

  /** The mode, the change log, the open hints and what auto-tune would do now. */
  async tuning(reviewerId: string): Promise<SlackReviewTuning> {
    const reviewer = await this.reviewer(reviewerId);
    const state = await this.host.loadState();
    const stats = this.stats(state, reviewerId);
    const log = state.reviewers[reviewerId]?.tuneLog ?? [];
    return {
      mode: reviewer.autoTune,
      log,
      hints: slackReviewAccuracyHintList(stats, reviewer),
      plan: planSlackReviewAutoTune({ reviewer, stats, log, now: this.host.now() }),
    };
  }

  private async record(reviewerId: string, entry: SlackReviewTuneEntry): Promise<void> {
    const state = await this.host.loadState();
    const rs = state.reviewers[reviewerId];
    if (!rs) return;
    rs.tuneLog = addSlackReviewTuneEntry(rs.tuneLog, entry);
    await this.host.saveState().catch(() => undefined);
  }

  /**
   * Apply one of the reviewer's current hints (`kind` + `value`) by hand. Returns the log entry
   * and the patch. 404 when no such hint is open, 409 when the reviewer already follows it.
   */
  async apply(
    reviewerId: string,
    input: { kind?: unknown; value?: unknown },
    by = "settings",
  ): Promise<{ entry: SlackReviewTuneEntry; patch: TunePatch }> {
    return this.serial(async () => {
      const reviewer = await this.reviewer(reviewerId);
      const state = await this.host.loadState();
      const hint = slackReviewAccuracyHintList(this.stats(state, reviewerId)).find(
        (row) => row.kind === input.kind && row.value === input.value,
      );
      if (!hint) throw new SlackTuneError("No such Accuracy hint for this reviewer", 404);
      return this.applyHint(reviewer, hint, by);
    });
  }

  private async applyHint(
    reviewer: SlackReviewer,
    hint: SlackReviewAccuracyHint,
    by: string,
  ): Promise<{ entry: SlackReviewTuneEntry; patch: TunePatch }> {
    const patch = slackReviewHintPatch(reviewer, hint);
    const entry = slackReviewTuneEntry(reviewer, hint, {
      id: randomBytes(6).toString("hex"),
      at: new Date(this.host.now()).toISOString(),
      by,
    });
    if (!entry || !Object.keys(patch).length) {
      throw new SlackTuneError("The reviewer already follows that hint", 409);
    }
    await this.patchConfig(reviewer.id, patch);
    await this.record(reviewer.id, entry);
    return { entry, patch };
  }

  /**
   * After a live review: with `autoTune: "apply"`, apply the hint `planSlackReviewAutoTune` picks,
   * unless the weekly limit or a recent revert holds it back. Returns the entry when it changed
   * something.
   */
  async maybeTune(reviewerId: string): Promise<SlackReviewTuneEntry | undefined> {
    return this.serial(async () => {
      const reviewer = await this.reviewer(reviewerId).catch(() => undefined);
      if (!reviewer || reviewer.autoTune !== "apply") return undefined;
      const state = await this.host.loadState();
      if (!state.reviewers[reviewerId]) return undefined;
      const plan = planSlackReviewAutoTune({
        reviewer,
        stats: this.stats(state, reviewerId),
        log: state.reviewers[reviewerId]?.tuneLog,
        now: this.host.now(),
      });
      if (!plan.hint || plan.held) return undefined;
      return (await this.applyHint(reviewer, plan.hint, "auto-tune")).entry;
    });
  }

  /**
   * Undo a logged change. 404 for an unknown entry, 409 when it was reverted already or the
   * setting has changed since. Returns the entry and the patch that undid it.
   */
  async revert(
    reviewerId: string,
    entryId: string,
    by = "settings",
  ): Promise<{ entry: SlackReviewTuneEntry; patch: TunePatch }> {
    return this.serial(async () => {
      const reviewer = await this.reviewer(reviewerId);
      const state = await this.host.loadState();
      const entry = state.reviewers[reviewerId]?.tuneLog?.find((row) => row.id === entryId);
      if (!entry) throw new SlackTuneError("No such change", 404);
      if (entry.revertedAt) throw new SlackTuneError("That change was already reverted", 409);
      const patch = slackReviewTuneRevertPatch(reviewer, entry);
      if (typeof patch === "string") throw new SlackTuneError(`Can't revert: ${patch}`, 409);
      await this.patchConfig(reviewerId, patch);
      entry.revertedAt = new Date(this.host.now()).toISOString();
      entry.revertedBy = by;
      await this.host.saveState().catch(() => undefined);
      return { entry, patch };
    });
  }
}
