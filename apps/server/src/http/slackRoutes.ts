import type { Hono } from "hono";
import {
  exportSlackReviewTrace,
  SLACK_REVIEW_CHAT_MAX_RUNS,
  gifLookupAllowed,
  parseSlackPostAs,
  slackMediaResponseHeaders,
  SLACK_UPLOAD_MAX_BYTES,
} from "@locus/shared";
import { redactConfig } from "../core/redact.js";
import type { JsonStore } from "../core/store.js";
import type { SlackGateway } from "../slack/slackGateway.js";
import type { SlackOauth } from "../slack/slackOauth.js";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import { errorMessage } from "./sessionJson.js";
import { registerSlackBenchmarkRoutes } from "./slackBenchmarkRoutes.js";
import { registerSlackLocalReviewRoutes } from "./slackLocalReviewRoutes.js";
import { registerSlackReviewerOpsRoutes } from "./slackReviewerOpsRoutes.js";
import { registerSlackReviewerHostingRoutes } from "./slackReviewerHostingRoutes.js";
import { registerSlackReviewerWebhookRoutes } from "./slackReviewerWebhookRoutes.js";
import { registerSlackTuneRoutes } from "./slackTuneRoutes.js";

export function registerSlackRoutes(
  app: Hono,
  slack: SlackGateway,
  slackOauth: SlackOauth,
  store: JsonStore,
  reviewers?: SlackReviewerService,
): void {
  /** Recent runs with 👍 / 👎 on their final Slack message, plus per-reviewer vote totals. */
  app.get("/api/slack/reviewers/runs", async (c) =>
    c.json(
      reviewers
        ? await reviewers.runsWithFeedback()
        : { runs: [], feedback: {}, active: [], threads: [] },
    ),
  );

  /**
   * Live logs: the Slack and forge calls the reviewers made (polls and reviews), with redacted
   * request and response. `after` returns only entries newer than that `seq`.
   */
  app.get("/api/slack/reviewers/logs", (c) => {
    const after = Number(c.req.query("after") ?? 0);
    return c.json(
      reviewers
        ? reviewers.apiLogs(Number.isFinite(after) ? after : 0)
        : { entries: [], lastSeq: 0 },
    );
  });

  /** One run's trace: prompt, model reasoning, tool calls with output, and reply. Live while running. */
  app.get("/api/slack/reviewers/traces/:traceId", async (c) => {
    const trace = reviewers ? await reviewers.trace(c.req.param("traceId")) : undefined;
    return trace ? c.json(trace) : c.json({ error: "No trace for that run" }, 404);
  });

  /**
   * One run's trace as a file to save: `?format=markdown` (default) or `json`. Sent as an
   * attachment, so a browser saves it rather than showing it.
   */
  app.get("/api/slack/reviewers/traces/:traceId/export", async (c) => {
    const raw = c.req.query("format") ?? "markdown";
    const format = raw === "md" ? "markdown" : raw;
    if (format !== "markdown" && format !== "json") {
      return c.json({ error: "format must be markdown or json" }, 400);
    }
    const trace = reviewers ? await reviewers.trace(c.req.param("traceId")) : undefined;
    if (!trace) return c.json({ error: "No trace for that run" }, 404);
    const file = exportSlackReviewTrace(trace, format);
    return c.body(file.contents, 200, {
      "Content-Type": `${file.mime}; charset=utf-8`,
      "Content-Disposition": `attachment; filename="${file.filename}"`,
      "Cache-Control": "no-store",
    });
  });

  /**
   * Review conversations for Reviews → Chats, newest first: one reviewer on one PR in one Slack
   * thread. `?limit=` (default 50), `?reviewer=<id>`, `?q=` matches the PR (`owner/repo#n`).
   */
  app.get("/api/slack/reviewers/conversations", async (c) => {
    if (!reviewers) return c.json({ conversations: [], total: 0 });
    const limit = Math.floor(Number(c.req.query("limit")));
    return c.json(
      await reviewers.conversations({
        ...(limit > 0 ? { limit: Math.min(limit, SLACK_REVIEW_CHAT_MAX_RUNS) } : {}),
        reviewerId: c.req.query("reviewer"),
        query: c.req.query("q"),
      }),
    );
  });

  /** One conversation: its finished runs oldest first, and what is queued or running in it. */
  app.get("/api/slack/reviewers/conversations/:conversationId", async (c) => {
    const found = await reviewers?.conversation(c.req.param("conversationId"));
    return found ? c.json(found) : c.json({ error: "No such review conversation" }, 404);
  });

  /** Ask the reviewer about its review: `{ "text" }`. The answer is posted in the Slack thread. */
  app.post("/api/slack/reviewers/conversations/:conversationId/ask", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
    try {
      await reviewers.askInConversation(
        c.req.param("conversationId"),
        typeof body.text === "string" ? body.text : "",
      );
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/slack/reviewers/:id/run", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    try {
      await reviewers.runNow(c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  /**
   * Run one reviewer on a PR now. `threadTs` posts progress into that Slack thread. `dryRun`
   * posts nothing anywhere and returns the findings. `fullRereview` reviews the full PR diff
   * in a live run, even if the head was already reviewed.
   */
  app.post("/api/slack/reviewers/:id/review", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as {
      url?: string;
      threadTs?: string;
      dryRun?: boolean;
      fullRereview?: boolean;
    };
    const url = body.url?.trim();
    if (!url) return c.json({ error: "url is required" }, 400);
    try {
      return c.json(
        await reviewers.reviewNow(c.req.param("id"), url, body.threadTs?.trim() || undefined, {
          dryRun: body.dryRun === true,
          fullRereview: body.fullRereview === true,
        }),
      );
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  /**
   * A reviewer's accuracy over the last `days` days (default 30, at most 90), with `tuning`: its
   * auto-tune mode, structured hints, change log and what auto-tune would do next.
   */
  app.get("/api/slack/reviewers/:id/stats", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    const raw = Number(c.req.query("days") ?? 30);
    const days = Number.isFinite(raw) ? Math.min(90, Math.max(1, Math.round(raw))) : 30;
    const id = c.req.param("id");
    const stats = await reviewers.reviewerStats(id, days);
    const tuning = await reviewers.tuner.tuning(id).catch(() => undefined);
    const recommendations = await reviewers.recommendations(id, stats).catch(() => []);
    return c.json({
      ...stats,
      ...(tuning ? { tuning } : {}),
      ...(recommendations.length ? { recommendations } : {}),
    });
  });

  /**
   * Prometheus metrics for the Slack reviewers (text format 0.0.4). Needs the operator token like
   * every /api route: scrape with `authorization: { credentials_file: ... }` (sent as Bearer).
   */
  app.get("/api/metrics", async (c) => {
    if (!reviewers) return c.text("", 200, { "content-type": "text/plain; version=0.0.4" });
    return c.text(await reviewers.metricsText(), 200, {
      "content-type": "text/plain; version=0.0.4; charset=utf-8",
    });
  });

  /**
   * Open findings as a SARIF 2.1.0 download (`?pr=<url>` for one PR, else every PR reviewed in the
   * last 30 days), for code scanning tools and CI.
   */
  app.get("/api/slack/reviewers/:id/sarif", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    const pr = c.req.query("pr");
    const sarif = await reviewers.sarif(c.req.param("id"), pr || undefined);
    if (!sarif) {
      return c.json({ error: pr ? "No review of that PR" : "No such reviewer" }, 404);
    }
    c.header("content-disposition", 'attachment; filename="locus-review.sarif"');
    return c.json(sarif);
  });

  /** Messages that tagged a reviewer and what it did with each, newest first. */
  app.get("/api/slack/reviewers/:id/mentions", async (c) =>
    c.json(reviewers ? await reviewers.mentions(c.req.param("id")) : []),
  );

  /**
   * Findings a reviewer remembers as dismissed, by repo (`host/owner/repo`), and, under `fixes`
   * and `misses` when there are any, the findings it remembers as fixed and people's comments its
   * reviews missed, by repo. Repo keys always hold a `/`, so these can't clash with one.
   */
  app.get("/api/slack/reviewers/:id/notes", async (c) => {
    if (!reviewers) return c.json({});
    const id = c.req.param("id");
    const fixes = await reviewers.repoFixes(id);
    const misses = await reviewers.repoMisses(id);
    return c.json({
      ...(await reviewers.repoNotes(id)),
      ...(Object.keys(fixes).length ? { fixes } : {}),
      ...(Object.keys(misses).length ? { misses } : {}),
    });
  });

  /**
   * Forget remembered dismissals: `{ repo, index }` one note, `{ repo }` a repo's, `{}` all of a
   * reviewer's. With `"fixes": true`, the same for remembered fixes, and with `"misses": true` for
   * remembered misses. Returns `{ removed }`.
   */
  app.post("/api/slack/reviewers/:id/notes/forget", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as {
      repo?: unknown;
      index?: unknown;
      fixes?: unknown;
      misses?: unknown;
    };
    const repo = typeof body.repo === "string" && body.repo.trim() ? body.repo.trim() : undefined;
    const index =
      typeof body.index === "number" && Number.isInteger(body.index) && body.index >= 0
        ? body.index
        : undefined;
    if (index !== undefined && !repo) return c.json({ error: "repo is required with index" }, 400);
    const forget =
      body.misses === true
        ? reviewers.forgetRepoMisses(c.req.param("id"), repo, index)
        : body.fixes === true
          ? reviewers.forgetRepoFixes(c.req.param("id"), repo, index)
          : reviewers.forgetRepoNotes(c.req.param("id"), repo, index);
    return c.json({ removed: await forget });
  });

  /**
   * Open a PR adding a repo's remembered dismissals and misses to its REVIEW.md (`{ repo }`, a
   * `host/owner/repo` key). Returns `{ url, number, branch, notes, misses }`. GitHub, GitLab,
   * Bitbucket, Gitea and Forgejo.
   */
  app.post("/api/slack/reviewers/:id/notes/propose", async (c) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { repo?: unknown };
    const repo = typeof body.repo === "string" ? body.repo.trim() : "";
    if (!repo) return c.json({ error: "repo is required" }, 400);
    try {
      return c.json(await reviewers.proposeRepoNotes(c.req.param("id"), repo));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  registerSlackBenchmarkRoutes(app, reviewers);
  registerSlackLocalReviewRoutes(app, reviewers);
  registerSlackReviewerOpsRoutes(app, reviewers);
  registerSlackTuneRoutes(app, reviewers);
  registerSlackReviewerHostingRoutes(app, store);
  registerSlackReviewerWebhookRoutes(app, reviewers, () => store.loadConfig());

  app.post("/api/slack/oauth/start", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        accountId?: string;
        oauthClientId?: string;
        oauthClientSecret?: string;
      };
      const config = await store.loadConfig();
      const accountId =
        body.accountId?.trim() ||
        (config.integrations ?? []).find((row) => row.kind === "slack")?.id;
      if (!accountId)
        return c.json({ error: "Add a Slack account in Settings → Integrations" }, 400);
      return c.json(await slackOauth.start(accountId, body));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Slack sign-in failed" }, 400);
    }
  });

  app.get("/api/slack/oauth/status", async (c) => {
    const accountId = c.req.query("accountId")?.trim();
    const config = await store.loadConfig();
    const id = accountId || (config.integrations ?? []).find((row) => row.kind === "slack")?.id;
    if (!id) return c.json({ status: "idle" });
    return c.json(await slackOauth.status(id));
  });

  app.post("/api/slack/oauth/disconnect", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { accountId?: string };
      const config = await store.loadConfig();
      const id =
        body.accountId?.trim() ||
        (config.integrations ?? []).find((row) => row.kind === "slack")?.id;
      if (!id) return c.json({ error: "Unknown Slack account" }, 400);
      await slackOauth.disconnect(id);
      void slack.restart();
      return c.json({ ok: true, config: redactConfig(await store.loadConfig()) });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Disconnect failed" }, 400);
    }
  });

  app.get("/api/slack/status", async (c) => {
    try {
      await slack.start();
    } catch {
      /* status still useful */
    }
    return c.json(slack.status());
  });

  app.get("/api/slack/conversations", async (c) => {
    try {
      return c.json(await slack.listConversations(c.req.query("refresh") === "1"));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/slack/conversations/:id/star", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { starred?: boolean };
    try {
      return c.json(await slack.setStarred(c.req.param("id"), body.starred !== false));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.get("/api/slack/users", async (c) => {
    try {
      return c.json(await slack.listUsers(c.req.query("refresh") === "1"));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.get("/api/slack/emoji", async (c) => {
    try {
      return c.json(await slack.listEmoji(c.req.query("refresh") === "1"));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/slack/unwatch", async (c) => {
    slack.unwatch();
    return c.json({ ok: true });
  });

  app.get("/api/slack/conversations/:id/history", async (c) => {
    try {
      return c.json(
        await slack.history(c.req.param("id"), {
          oldest: c.req.query("oldest") ?? undefined,
          latest: c.req.query("latest") ?? undefined,
        }),
      );
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.get("/api/slack/conversations/:id/replies", async (c) => {
    const ts = c.req.query("ts")?.trim();
    if (!ts) return c.json({ error: "ts is required" }, 400);
    try {
      return c.json(await slack.replies(c.req.param("id"), ts));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.get("/api/slack/search", async (c) => {
    try {
      return c.json(await slack.search(c.req.query("q") ?? ""));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.get("/api/slack/activity", async (c) => {
    try {
      return c.json(await slack.activity());
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.get("/api/slack/giphy", async (c) => {
    try {
      const config = await store.loadConfig();
      const live = gifLookupAllowed(config.managedPolicy);
      return c.json(await slack.searchGiphy(c.req.query("q") ?? "", { live }));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.get("/api/slack/media", async (c) => {
    const url = c.req.query("url")?.trim() ?? "";
    if (!url) return c.json({ error: "url is required" }, 400);
    try {
      const file = await slack.fetchMedia(url);
      return new Response(file.bytes, {
        headers: slackMediaResponseHeaders(file.mime, {
          preview: c.req.query("preview") === "1",
        }),
      });
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/slack/conversations/:id/messages", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      text?: string;
      threadTs?: string;
      thread_ts?: string;
      gif?: { url?: string; title?: string };
      as?: string;
      replyBroadcast?: boolean;
      reply_broadcast?: boolean;
    };
    const text = body.text?.trim() ?? "";
    const gifUrl = body.gif?.url?.trim();
    const gif = gifUrl ? { url: gifUrl, title: body.gif?.title?.trim() } : undefined;
    if (!text && !gif) return c.json({ error: "text is required" }, 400);
    try {
      return c.json(
        await slack.post(
          c.req.param("id"),
          text,
          body.threadTs?.trim() || body.thread_ts?.trim() || undefined,
          gif,
          body.as === "bot" ? "bot" : "user",
          body.replyBroadcast === true || body.reply_broadcast === true,
        ),
      );
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/slack/conversations/:id/read", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { ts?: string };
    try {
      return c.json(await slack.markRead(c.req.param("id"), body.ts?.trim() || undefined));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.patch("/api/slack/conversations/:id/messages", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      ts?: string;
      text?: string;
      as?: string;
    };
    const ts = body.ts?.trim() ?? "";
    const text = body.text?.trim() ?? "";
    if (!ts || !text) return c.json({ error: "ts and text are required" }, 400);
    try {
      return c.json(
        await slack.update(c.req.param("id"), ts, text, body.as === "bot" ? "bot" : "user"),
      );
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.delete("/api/slack/conversations/:id/messages", async (c) => {
    const ts = c.req.query("ts")?.trim() ?? "";
    if (!ts) return c.json({ error: "ts is required" }, 400);
    try {
      return c.json(
        await slack.deleteMessage(
          c.req.param("id"),
          ts,
          c.req.query("as") === "bot" ? "bot" : "user",
        ),
      );
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/slack/conversations/:id/files", async (c) => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return c.json({ error: "file is required" }, 400);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!bytes.byteLength) return c.json({ error: "file is empty" }, 400);
    if (bytes.byteLength > SLACK_UPLOAD_MAX_BYTES) {
      return c.json({ error: "file is larger than 20 MiB" }, 400);
    }
    const filenameField = form?.get("filename");
    const filename =
      (typeof filenameField === "string" && filenameField.trim()) || file.name || "upload";
    const commentField = form?.get("comment");
    const comment = typeof commentField === "string" ? commentField : "";
    const threadField = form?.get("threadTs") ?? form?.get("thread_ts");
    const asField = form?.get("as");
    try {
      return c.json(
        await slack.upload(c.req.param("id"), {
          filename,
          bytes,
          mime: file.type || undefined,
          comment: comment.trim() || undefined,
          threadTs:
            typeof threadField === "string" && threadField.trim() ? threadField.trim() : undefined,
          as: parseSlackPostAs(typeof asField === "string" ? asField : undefined),
        }),
      );
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/slack/conversations/:id/reactions", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      ts?: string;
      name?: string;
      remove?: boolean;
      threadTs?: string;
      thread_ts?: string;
    };
    const ts = body.ts?.trim() ?? "";
    const name = body.name?.trim() ?? "";
    if (!ts || !name) return c.json({ error: "ts and name are required" }, 400);
    try {
      return c.json(
        await slack.react(c.req.param("id"), ts, name, {
          remove: body.remove,
          threadTs: body.threadTs?.trim() || body.thread_ts?.trim() || undefined,
        }),
      );
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/slack/run", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      channelId?: string;
      threadTs?: string;
      messageTs?: string;
      text?: string;
      userId?: string;
      providerId?: string;
      model?: string;
      recipeId?: string;
      sinceTs?: string;
    };
    if (!body.channelId?.trim() || !body.text?.trim()) {
      return c.json({ error: "channelId and text are required" }, 400);
    }
    try {
      return c.json(
        await slack.run({
          channelId: body.channelId.trim(),
          threadTs: body.threadTs,
          messageTs: body.messageTs,
          text: body.text,
          userId: body.userId,
          providerId: body.providerId?.trim() || undefined,
          model: body.model?.trim() || undefined,
          recipeId: body.recipeId?.trim() || undefined,
          sinceTs: body.sinceTs?.trim() || undefined,
        }),
      );
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });
}
