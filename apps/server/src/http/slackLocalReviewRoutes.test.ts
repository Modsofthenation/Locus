import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { SlackLocalReviewError } from "../slack/reviewLocal.js";
import { registerSlackLocalReviewRoutes } from "./slackLocalReviewRoutes.js";

describe("local review routes", () => {
  it("reviews and dismisses through the service, mapping errors to statuses", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const hono = new Hono();
    registerSlackLocalReviewRoutes(hono, {
      reviewLocal: async (id, body) => {
        calls.push(["review", id, body]);
        if (id === "nope") throw new SlackLocalReviewError("No Slack reviewer nope", 404);
        return {
          reviewerId: id,
          repo: "github.com/acme/api",
          outcome: "commented",
          findings: [],
          traceId: "t1",
          dismissed: 0,
        };
      },
      dismissLocal: async (id, body) => {
        calls.push(["dismiss", id, body]);
        throw new SlackLocalReviewError("branch is required");
      },
    });
    const body = { repo: "github.com/acme/api", base: "abc", head: "def" };
    const ok = await hono.request("/api/slack/reviewers/r1/local-review", {
      method: "POST",
      body: JSON.stringify(body),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ outcome: "commented", traceId: "t1" });
    const missing = await hono.request("/api/slack/reviewers/nope/local-review", {
      method: "POST",
      body: "{}",
    });
    expect(missing.status).toBe(404);
    const bad = await hono.request("/api/slack/reviewers/r1/local-review/dismiss", {
      method: "POST",
      body: JSON.stringify({ ids: [1] }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "branch is required" });
    expect(calls.map((row) => row.slice(0, 2))).toEqual([
      ["review", "r1"],
      ["review", "nope"],
      ["dismiss", "r1"],
    ]);
    expect(calls[0]![2]).toEqual(body);
  });

  it("answers 503 when reviewers are not running", async () => {
    const hono = new Hono();
    registerSlackLocalReviewRoutes(hono, undefined);
    const res = await hono.request("/api/slack/reviewers/r1/local-review", { method: "POST" });
    expect(res.status).toBe(503);
  });
});
