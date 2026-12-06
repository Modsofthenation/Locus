import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type StateFile, writeReviewerStateFile } from "./reviewerState.js";
import {
  ReviewerStateStore,
  reviewerStateFromRows,
  reviewerStateRows,
} from "./reviewerStateStore.js";

function sample(): StateFile {
  return {
    reviewers: {
      a: {
        channelId: "C1",
        cursor: "1.0",
        reviewed: {
          "github.com/acme/api#1": { sha: "aaa", at: "2026-01-01T00:00:00Z", outcome: "clean" },
          "github.com/acme/api#2": { sha: "bbb", at: "2026-01-02T00:00:00Z", outcome: "commented" },
        },
      },
    },
    queue: [],
    runs: [],
  };
}

describe("reviewer state rows", () => {
  it("round-trips the state through rows", () => {
    const state = sample();
    expect(reviewerStateFromRows(reviewerStateRows(state))).toEqual(state);
  });

  it("drops reviewed rows whose reviewer is gone and rows that don't parse", () => {
    const state = reviewerStateFromRows([
      ["reviewed:x\u001fk", JSON.stringify({ sha: "a", at: "t", outcome: "clean" })],
      ["reviewer:y", "{not json"],
    ]);
    expect(state.reviewers).toEqual({});
  });
});

describe("ReviewerStateStore", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "reviewer-state-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes only the rows that changed", async () => {
    const store = new ReviewerStateStore(dir);
    const state = await store.load();
    expect(state).toEqual({ reviewers: {} });
    const next = sample();
    expect(await store.save(next)).toBe(5);
    expect(await store.save(next)).toBe(0);
    next.reviewers.a!.reviewed["github.com/acme/api#2"]!.outcome = "approved";
    expect(await store.save(next)).toBe(1);
    delete next.reviewers.a!.reviewed["github.com/acme/api#1"];
    expect(await store.save(next)).toBe(1);
    store.close();

    const reopened = new ReviewerStateStore(dir);
    expect(await reopened.load()).toEqual(next);
    reopened.close();
  });

  it("keeps the order reviewed PRs were first saved in", async () => {
    const store = new ReviewerStateStore(dir);
    await store.load();
    const state = sample();
    await store.save(state);
    state.reviewers.a!.reviewed["github.com/acme/api#3"] = {
      sha: "ccc",
      at: "2026-01-03T00:00:00Z",
      outcome: "clean",
    };
    state.reviewers.a!.reviewed["github.com/acme/api#1"]!.sha = "aab";
    await store.save(state);
    store.close();
    const loaded = await new ReviewerStateStore(dir).load();
    expect(Object.keys(loaded.reviewers.a!.reviewed)).toEqual([
      "github.com/acme/api#1",
      "github.com/acme/api#2",
      "github.com/acme/api#3",
    ]);
  });

  it("imports a state.json from an earlier version and sets it aside", async () => {
    const legacy = sample();
    await writeReviewerStateFile(join(dir, "state.json"), legacy);
    const store = new ReviewerStateStore(dir);
    expect(await store.load()).toEqual(legacy);
    expect(existsSync(join(dir, "state.json"))).toBe(false);
    expect(existsSync(join(dir, "state.json.migrated"))).toBe(true);
    store.close();
    expect(await new ReviewerStateStore(dir).load()).toEqual(legacy);
  });
});
