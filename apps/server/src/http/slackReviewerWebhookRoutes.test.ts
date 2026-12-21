import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { LocusConfig } from "@locus/shared";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import {
  registerSlackReviewerWebhookRoutes,
  slackReviewerWebhookAuthorized,
} from "./slackReviewerWebhookRoutes.js";

const SECRET = "s3cret";

function app(secret: string | undefined = SECRET) {
  const hono = new Hono();
  const woke: string[] = [];
  const reviewers = {
    wakeFromWebhook: async (repo: string) => {
      woke.push(repo);
      return repo === "acme/api" ? ["r1"] : [];
    },
  } as unknown as SlackReviewerService;
  registerSlackReviewerWebhookRoutes(
    hono,
    reviewers,
    async () => ({ advanced: { reviewerWebhookSecret: secret } }) as unknown as LocusConfig,
  );
  return { hono, woke };
}

function sign(body: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
}

const prOpened = JSON.stringify({ action: "opened", repository: { full_name: "acme/api" } });

describe("POST /api/hooks/slack-reviewers", () => {
  it("wakes the reviewers for a signed GitHub PR event", async () => {
    const { hono, woke } = app();
    const res = await hono.request("/api/hooks/slack-reviewers", {
      method: "POST",
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": sign(prOpened) },
      body: prOpened,
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, repo: "acme/api", reviewers: ["r1"] });
    expect(woke).toEqual(["acme/api"]);
  });

  it("rejects a bad signature and wakes nothing", async () => {
    const { hono, woke } = app();
    const res = await hono.request("/api/hooks/slack-reviewers", {
      method: "POST",
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": "sha256=00" },
      body: prOpened,
    });
    expect(res.status).toBe(401);
    expect(woke).toEqual([]);
  });

  it("refuses every delivery until a secret is set", async () => {
    const { hono } = app("");
    const res = await hono.request("/api/hooks/slack-reviewers", {
      method: "POST",
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": sign(prOpened) },
      body: prOpened,
    });
    expect(res.status).toBe(503);
  });

  it("answers pings and ignores irrelevant events", async () => {
    const { hono, woke } = app();
    const ping = JSON.stringify({ zen: "hi", repository: { full_name: "acme/api" } });
    const pong = await hono.request("/api/hooks/slack-reviewers", {
      method: "POST",
      headers: { "x-github-event": "ping", "x-hub-signature-256": sign(ping) },
      body: ping,
    });
    expect(await pong.json()).toEqual({ ok: true, ping: true });
    const push = JSON.stringify({ repository: { full_name: "acme/api" } });
    const res = await hono.request("/api/hooks/slack-reviewers", {
      method: "POST",
      headers: { "x-github-event": "push", "x-hub-signature-256": sign(push) },
      body: push,
    });
    expect(await res.json()).toEqual({ ok: true, ignored: "push" });
    expect(woke).toEqual([]);
  });

  it("accepts GitLab's token header", async () => {
    const { hono, woke } = app();
    const body = JSON.stringify({
      project: { path_with_namespace: "acme/api" },
      object_attributes: { action: "open" },
    });
    const res = await hono.request("/api/hooks/slack-reviewers", {
      method: "POST",
      headers: { "x-gitlab-event": "Merge Request Hook", "x-gitlab-token": SECRET },
      body,
    });
    expect(res.status).toBe(202);
    expect(woke).toEqual(["acme/api"]);
  });
});

describe("slackReviewerWebhookAuthorized", () => {
  it("accepts Gitea's bare hex signature and the query secret, and nothing else", () => {
    const hex = createHmac("sha256", SECRET).update("{}").digest("hex");
    expect(slackReviewerWebhookAuthorized(SECRET, "{}", { "x-gitea-signature": hex })).toBe(true);
    expect(slackReviewerWebhookAuthorized(SECRET, "{}", {}, SECRET)).toBe(true);
    expect(slackReviewerWebhookAuthorized(SECRET, "{}", {}, "wrong")).toBe(false);
    expect(slackReviewerWebhookAuthorized(SECRET, "{}", { "x-gitea-signature": "zz" })).toBe(false);
  });
});
