import { createHmac, timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import {
  parseSlackReviewerWebhook,
  SLACK_REVIEWER_WEBHOOK_MAX_BYTES,
  type LocusConfig,
} from "@locus/shared";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import { secretsEqual } from "../automations/automationWebhook.js";

/**
 * `POST /api/hooks/slack-reviewers`: one URL for every forge webhook, signed with Settings →
 * Advanced → Reviewer webhook secret. A relevant delivery (PR opened, ready, pushed to, or
 * commented on) wakes the reviewers whose `autoReview` repos include it; they read the repo at once
 * instead of at the next poll. See docs/slack-pr-reviewer/when-it-reviews.md#forge-webhooks.
 */
export function registerSlackReviewerWebhookRoutes(
  app: Hono,
  reviewers: SlackReviewerService | undefined,
  loadConfig: () => Promise<LocusConfig>,
): void {
  app.post("/api/hooks/slack-reviewers", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    const declared = Number(c.req.header("content-length") ?? NaN);
    if (Number.isFinite(declared) && declared > SLACK_REVIEWER_WEBHOOK_MAX_BYTES) {
      return c.json({ error: "Webhook payload is too large" }, 413);
    }
    const raw = await readCapped(c.req.raw, SLACK_REVIEWER_WEBHOOK_MAX_BYTES);
    if (raw === undefined) return c.json({ error: "Webhook payload is too large" }, 413);
    const secret = (await loadConfig()).advanced.reviewerWebhookSecret?.trim();
    if (!secret) {
      return c.json(
        { error: "Set Settings → Advanced → Reviewer webhook secret before adding the webhook" },
        503,
      );
    }
    const headers = c.req.header();
    if (!slackReviewerWebhookAuthorized(secret, raw, headers, c.req.query("secret"))) {
      return c.json({ error: "Bad webhook signature" }, 401);
    }
    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return c.json({ error: "Webhook body must be JSON" }, 400);
    }
    const event = parseSlackReviewerWebhook(headers, body);
    if (!event)
      return c.json({ error: "Not a GitHub, GitLab, Gitea, Forgejo or Bitbucket webhook" }, 400);
    if (event.ping) return c.json({ ok: true, ping: true });
    if (!event.relevant || !event.repo) return c.json({ ok: true, ignored: event.event });
    const woken = await reviewers.wakeFromWebhook(event.repo);
    return c.json({ ok: true, repo: event.repo, reviewers: woken }, woken.length ? 202 : 200);
  });
}

/**
 * GitHub, Gitea, Forgejo and Bitbucket Cloud sign the body (`X-Hub-Signature-256` or
 * `X-Hub-Signature`, `sha256=<hex>`; Gitea and Forgejo also send bare hex in their own header).
 * GitLab sends the secret as `X-Gitlab-Token`; forges without signing can pass `?secret=`.
 */
export function slackReviewerWebhookAuthorized(
  secret: string,
  raw: string,
  headers: Record<string, string | undefined>,
  querySecret?: string,
): boolean {
  const h = (name: string) => headers[name] ?? headers[name.toLowerCase()];
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  const signed = [h("x-hub-signature-256"), h("x-hub-signature")]
    .filter((row): row is string => Boolean(row?.startsWith("sha256=")))
    .map((row) => row.slice("sha256=".length));
  for (const bare of [h("x-gitea-signature"), h("x-forgejo-signature")])
    if (bare) signed.push(bare);
  if (signed.some((got) => hexEqual(expected, got))) return true;
  const token = h("x-gitlab-token") ?? querySecret;
  return Boolean(token) && secretsEqual(token!, secret);
}

function hexEqual(expected: string, got: string): boolean {
  if (!/^[0-9a-f]+$/i.test(got)) return false;
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(got, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readCapped(req: Request, maxBytes: number): Promise<string | undefined> {
  const body = req.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
