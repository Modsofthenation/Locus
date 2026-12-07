import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadFirstRun, loadFirstRunReport, markFirstRunAt } from "./firstRun.js";
import { JsonStore } from "./store.js";

describe("first-run marks", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "locus-first-run-"));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("keeps the first time for each mark", async () => {
    await Promise.all([
      markFirstRunAt(dataDir, "sampleStartedAt", "2026-12-01T00:01:00.000Z"),
      markFirstRunAt(dataDir, "sampleStartedAt", "2026-12-01T00:09:00.000Z"),
    ]);
    await markFirstRunAt(dataDir, "sampleMergedAt", "2026-12-01T00:02:00.000Z");
    expect(await loadFirstRun(dataDir)).toEqual({
      sampleStartedAt: "2026-12-01T00:01:00.000Z",
      sampleMergedAt: "2026-12-01T00:02:00.000Z",
    });
    expect((await loadFirstRunReport(dataDir)).sampleMs).toBe(60_000);
  });

  it("marks a new install once, not a restart", async () => {
    await new JsonStore(dataDir).init();
    const first = (await loadFirstRun(dataDir)).installedAt;
    expect(first).toBeDefined();
    await new JsonStore(dataDir).init();
    expect((await loadFirstRun(dataDir)).installedAt).toBe(first);
  });
});
