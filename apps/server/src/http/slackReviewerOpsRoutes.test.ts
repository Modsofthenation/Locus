import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { SlackReviewerHealthReport } from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import type { SlackGateway } from "../slack/slackGateway.js";
import type { SlackOauth } from "../slack/slackOauth.js";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import { registerSlackRoutes } from "./slackRoutes.js";

const report: SlackReviewerHealthReport = {
  reviewerId: "r1",
  at: "2026-12-02T10:00:00.000Z",
  status: "warn",
  checks: [
    {
      id: "socket-mode",
      status: "warn",
      title: "Socket Mode",
      detail: "Off",
      fix: "Add an app-level token.",
    },
  ],
};

function app(withReviewers = true): { hono: Hono; sent: string[] } {
  const hono = new Hono();
  const sent: string[] = [];
  const reviewers = {
    sendDigestNow: async (id: string) => {
      if (id !== "r1") throw new Error("Choose an enabled reviewer with a Slack channel");
      sent.push(id);
      return { posted: true, ts: "1.0", pulls: 2, text: "digest" };
    },
    sendImpactNow: async (id: string) => {
      if (id !== "r1") throw new Error("Choose an enabled reviewer with a Slack channel");
      sent.push(`impact:${id}`);
      return { posted: false, reviews: 0, reason: "No reviews in the last 7 days" };
    },
    health: async (id: string) => (id === "r1" ? report : undefined),
  } as unknown as SlackReviewerService;
  registerSlackRoutes(
    hono,
    {} as SlackGateway,
    {} as SlackOauth,
    {} as JsonStore,
    withReviewers ? reviewers : undefined,
  );
  return { hono, sent };
}

describe("reviewer ops routes", () => {
  it("posts the digest now", async () => {
    const { hono, sent } = app();
    const res = await hono.request("/api/slack/reviewers/r1/digest", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ posted: true, ts: "1.0", pulls: 2, text: "digest" });
    expect(sent).toEqual(["r1"]);
    const bad = await hono.request("/api/slack/reviewers/nope/digest", { method: "POST" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "Choose an enabled reviewer with a Slack channel" });
  });

  it("posts the impact post now", async () => {
    const { hono, sent } = app();
    const res = await hono.request("/api/slack/reviewers/r1/impact", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      posted: false,
      reviews: 0,
      reason: "No reviews in the last 7 days",
    });
    expect(sent).toEqual(["impact:r1"]);
    const bad = await hono.request("/api/slack/reviewers/nope/impact", { method: "POST" });
    expect(bad.status).toBe(400);
  });

  it("runs the health check", async () => {
    const { hono } = app();
    const res = await hono.request("/api/slack/reviewers/r1/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(report);
    const missing = await hono.request("/api/slack/reviewers/nope/health");
    expect(missing.status).toBe(404);
  });

  it("answers 503 when reviewers aren't running", async () => {
    const { hono } = app(false);
    expect((await hono.request("/api/slack/reviewers/r1/health")).status).toBe(503);
    expect((await hono.request("/api/slack/reviewers/r1/digest", { method: "POST" })).status).toBe(
      503,
    );
  });
});
