import type { Hono } from "hono";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import { errorMessage } from "./sessionJson.js";

/**
 * Slack reviewer operations: post the digest or the weekly impact post now, the setup health check
 * and the accuracy watch. See docs/slack-pr-reviewer/in-slack.md#digest-and-nudges and #health-check.
 */
export function registerSlackReviewerOpsRoutes(app: Hono, reviewers?: SlackReviewerService): void {
  /** Post the reviewer's digest now. `{ posted, ts?, pulls, text?, reason? }`. */
  app.post("/api/slack/reviewers/:id/digest", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    try {
      return c.json(await reviewers.sendDigestNow(c.req.param("id")));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  /**
   * Post the reviewer's weekly impact post now; doesn't count as the week's post.
   * `{ posted, ts?, reviews, text?, reason? }`.
   */
  app.post("/api/slack/reviewers/:id/impact", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    try {
      return c.json(await reviewers.sendImpactNow(c.req.param("id")));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  /** Cheap setup checks, no model call: `{ reviewerId, at, status, checks }`. */
  app.get("/api/slack/reviewers/:id/health", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    try {
      const report = await reviewers.health(c.req.param("id"));
      if (!report) return c.json({ error: "No such reviewer" }, 404);
      return c.json(report);
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  /**
   * Accuracy watch: `{ settings, results (newest first), running?, changedAt?, scheduledAt? }`.
   * See docs/slack-pr-reviewer/trusting-findings.md#accuracy-watch.
   */
  app.get("/api/slack/reviewers/:id/accuracy-watch", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    try {
      const watch = await reviewers.accuracyWatch(c.req.param("id"));
      if (!watch) return c.json({ error: "No such reviewer" }, 404);
      return c.json(watch);
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });
}
