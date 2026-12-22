import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { SlackReviewTrace } from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import type { SlackGateway } from "../slack/slackGateway.js";
import type { SlackOauth } from "../slack/slackOauth.js";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import { registerSlackRoutes } from "./slackRoutes.js";

const ID = "3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
const trace: SlackReviewTrace = {
  id: ID,
  reviewerId: "r1",
  pr: "acme/api#7",
  kind: "review",
  startedAt: "2026-11-21T10:00:00.000Z",
  finishedAt: "2026-11-21T10:01:00.000Z",
  steps: [{ kind: "text", text: "done", at: "2026-11-21T10:00:30.000Z" }],
};

function app(withReviewers = true): Hono {
  const hono = new Hono();
  const reviewers = {
    trace: async (id: string) => (id === ID ? trace : undefined),
    conversations: async (opts: unknown) => ({ conversations: [], total: 0, opts }),
    conversation: async (id: string) => (id === "c1" ? { id } : undefined),
    askInConversation: async (_id: string, text: string) => {
      if (!text) throw new Error("Write a question first");
    },
  } as unknown as SlackReviewerService;
  registerSlackRoutes(
    hono,
    {} as SlackGateway,
    {} as SlackOauth,
    {} as JsonStore,
    withReviewers ? reviewers : undefined,
  );
  return hono;
}

describe("trace export route", () => {
  it("sends Markdown by default as an attachment", async () => {
    const res = await app().request(`/api/slack/reviewers/traces/${ID}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="slack-review-acme-api-7-20261121-1000.md"',
    );
    expect(await res.text()).toContain("# Review trace: acme/api#7");
  });

  it("sends JSON, and refuses unknown formats and traces", async () => {
    const json = await app().request(`/api/slack/reviewers/traces/${ID}/export?format=json`);
    expect(json.headers.get("content-type")).toContain("application/json");
    expect(await json.json()).toEqual(trace);
    const bad = await app().request(`/api/slack/reviewers/traces/${ID}/export?format=pdf`);
    expect(bad.status).toBe(400);
    const missing = await app().request("/api/slack/reviewers/traces/nope/export");
    expect(missing.status).toBe(404);
    const off = await app(false).request(`/api/slack/reviewers/traces/${ID}/export`);
    expect(off.status).toBe(404);
  });
});

describe("review conversation routes", () => {
  const base = "/api/slack/reviewers/conversations";
  const ask = (body: unknown, on = true) =>
    app(on).request(`${base}/c1/ask`, { method: "POST", body: JSON.stringify(body) });

  it("lists with a bounded limit and filters", async () => {
    const res = await app().request(`${base}?limit=99999&reviewer=r1&q=api`);
    expect(await res.json()).toMatchObject({
      opts: { limit: 1000, reviewerId: "r1", query: "api" },
    });
    const plain = (await (await app().request(`${base}?limit=x`)).json()) as { opts: object };
    expect(plain.opts).not.toHaveProperty("limit");
  });

  it("reads one, and takes a question or says why not", async () => {
    expect((await app().request(`${base}/c1`)).status).toBe(200);
    expect((await app().request(`${base}/nope`)).status).toBe(404);
    expect((await ask({ text: "Why?" })).status).toBe(200);
    const bad = await ask({ text: 5 });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "Write a question first" });
    expect((await ask({ text: "Why?" }, false)).status).toBe(503);
  });
});
