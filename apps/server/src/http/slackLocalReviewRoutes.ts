import type { Context, Hono } from "hono";
import { SlackLocalReviewError } from "../slack/reviewLocal.js";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import { errorMessage } from "./sessionJson.js";

/**
 * Review before the PR: a dry run of a local branch or diff under
 * `/api/slack/reviewers/:id/local-review`, and dismissing its findings so the branch's PR treats
 * them as dismissed. Nothing is posted to Slack or the forge. See
 * docs/slack-pr-reviewer/when-it-reviews.md#review-before-the-pr.
 */
export function registerSlackLocalReviewRoutes(
  app: Hono,
  reviewers?: Pick<SlackReviewerService, "reviewLocal" | "dismissLocal">,
): void {
  const handle = async (c: Context, task: (body: unknown) => Promise<unknown>) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    try {
      return c.json(await task(await c.req.json().catch(() => ({}))));
    } catch (err) {
      const status = err instanceof SlackLocalReviewError ? err.status : 400;
      return c.json({ error: errorMessage(err) }, status);
    }
  };

  /**
   * `{ repo: "host/owner/repo", base, head?, diff?, branch?, baseBranch?, title?, description? }`:
   * review and return `{ outcome, findings, summary, risk, usage, usd, traceId, … }`.
   */
  app.post("/api/slack/reviewers/:id/local-review", (c) =>
    handle(c, (body) => reviewers!.reviewLocal(c.req.param("id"), body)),
  );

  /** `{ repo, branch, ids: number[] | "all", reason? }`: dismiss findings of the last local review. */
  app.post("/api/slack/reviewers/:id/local-review/dismiss", (c) =>
    handle(c, (body) => reviewers!.dismissLocal(c.req.param("id"), body)),
  );
}
