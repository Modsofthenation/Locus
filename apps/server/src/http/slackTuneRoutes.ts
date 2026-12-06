import type { Context, Hono } from "hono";
import { SlackTuneError } from "../slack/reviewerAutoTune.js";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import { errorMessage } from "./sessionJson.js";

/**
 * A Slack reviewer's shadows (`GET …/shadows`) and its accuracy tuning: apply one Accuracy hint
 * (`POST …/tune/apply`) and revert a logged change (`POST …/tune/revert`). The change log and
 * open hints come with `GET …/stats` as `tuning`. See docs/slack-pr-reviewer.md#shadow-mode and
 * #accuracy.
 */
export function registerSlackTuneRoutes(app: Hono, reviewers?: SlackReviewerService): void {
  const base = "/api/slack/reviewers/:id";

  const handle = async (c: Context, task: () => Promise<unknown>) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    try {
      return c.json(await task());
    } catch (err) {
      const status = err instanceof SlackTuneError ? err.status : 400;
      return c.json({ error: errorMessage(err) }, status);
    }
  };
  const body = async (c: Context): Promise<Record<string, unknown>> => {
    const raw: unknown = await c.req.json().catch(() => ({}));
    return raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  };

  /**
   * `{ shadows, windows, recent, pending }`: the reviewer's shadows, live vs each shadow over the
   * last 7 and 30 days, the newest compared PRs, and shadow runs waiting to start.
   */
  app.get(`${base}/shadows`, (c) => handle(c, () => reviewers!.shadowSummary(c.req.param("id"))));

  /** `{ kind, value }`: apply one of the reviewer's Accuracy hints. Returns `{ entry, patch }`. */
  app.post(`${base}/tune/apply`, (c) =>
    handle(c, async () => reviewers!.tuner.apply(c.req.param("id"), await body(c))),
  );

  /** `{ entryId }`: undo a logged change. Returns `{ entry, patch }`. */
  app.post(`${base}/tune/revert`, (c) =>
    handle(c, async () => {
      const entryId = (await body(c)).entryId;
      if (typeof entryId !== "string" || !entryId) throw new SlackTuneError("entryId is required");
      return reviewers!.tuner.revert(c.req.param("id"), entryId);
    }),
  );
}
