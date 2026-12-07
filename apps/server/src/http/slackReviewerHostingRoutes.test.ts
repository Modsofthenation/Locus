import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { activeSlackReviewers, parseSlackReviewer } from "@locus/shared";
import { prepareSavedConfig } from "../core/configSave.js";
import { JsonStore } from "../core/store.js";
import { registerSlackReviewerHostingRoutes } from "./slackReviewerHostingRoutes.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "locus-reviewer-hosting-"));
  dirs.push(dir);
  const store = new JsonStore(dir);
  await store.init();
  const config = await store.loadConfig();
  await store.saveConfig({
    ...config,
    slackReviewers: [
      parseSlackReviewer({ id: "r1", name: "API", channelId: "C1" })!,
      parseSlackReviewer({ id: "r2", name: "Web", channelId: "C2" })!,
    ],
  });
  const app = new Hono();
  registerSlackReviewerHostingRoutes(app, store);
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  return { dir, store, post };
}

describe("reviewer hosting routes", () => {
  it("export marks the picked reviewers, and a Settings save can't undo it", async () => {
    const { dir, store, post } = await setup();
    const res = await post("/api/slack/reviewers/export", { ids: ["r1"], host: "review-vm" });
    expect(res.status).toBe(200);
    const file = (await res.json()) as { reviewers: Array<{ id: string }>; secrets: string[] };
    expect(file.reviewers.map((row) => row.id)).toEqual(["r1"]);
    expect(file.secrets).toContain("LOCUS_SLACK_USER_TOKEN");

    const after = await store.loadConfig();
    expect(after.slackReviewers?.[0]).toMatchObject({
      enabled: false,
      hostedElsewhere: { host: "review-vm" },
    });
    expect(activeSlackReviewers(after.slackReviewers).map((row) => row.id)).toEqual(["r2"]);

    // A desktop window opened before the export saves its stale copy, reviewer turned on.
    const stale = {
      ...after,
      slackReviewers: [parseSlackReviewer({ id: "r1", name: "API", channelId: "C1" })!],
    };
    const saved = prepareSavedConfig(after, stale, dir);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.config.slackReviewers?.[0]?.hostedElsewhere?.host).toBe("review-vm");
    expect(activeSlackReviewers(saved.config.slackReviewers)).toEqual([]);
  });

  it("export with keepRunning changes nothing", async () => {
    const { store, post } = await setup();
    const res = await post("/api/slack/reviewers/export", { keepRunning: true });
    expect(((await res.json()) as { reviewers: unknown[] }).reviewers).toHaveLength(2);
    expect(activeSlackReviewers((await store.loadConfig()).slackReviewers)).toHaveLength(2);
  });

  it("import clears the mark and rejects bad files", async () => {
    const { store, post } = await setup();
    const file = await (await post("/api/slack/reviewers/export", { ids: ["r1"] })).json();
    const res = await post("/api/slack/reviewers/import", file);
    expect(await res.json()).toEqual({ added: [], replaced: ["API"], notes: [] });
    const after = await store.loadConfig();
    expect(after.slackReviewers?.[0]).not.toHaveProperty("hostedElsewhere");
    expect(activeSlackReviewers(after.slackReviewers)).toHaveLength(2);

    const bad = await post("/api/slack/reviewers/import", { nope: true });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "Not a reviewers export file" });
  });

  it("export of an unknown reviewer is a 400", async () => {
    const { post } = await setup();
    const res = await post("/api/slack/reviewers/export", { ids: ["missing"] });
    expect(res.status).toBe(400);
  });
});
