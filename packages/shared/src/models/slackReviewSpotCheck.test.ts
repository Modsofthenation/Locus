import { describe, expect, it } from "vitest";
import type { SlackPriorFinding } from "./slackReviewPrompt.js";
import {
  formatSlackSpotChecks,
  pickSlackSpotChecks,
  slackSpotCheckVoteDelta,
  slackUnacknowledgedFindings,
  slackUnacknowledgedStats,
  type SlackSpotCheckEntry,
} from "./slackReviewSpotCheck.js";

const NOW = Date.parse("2026-12-10T12:00:00Z");

function finding(line: number, extra: Partial<SlackPriorFinding> = {}): SlackPriorFinding {
  return {
    path: "src/a.ts",
    line,
    severity: "major",
    category: "bug",
    body: `Bug on ${line}`,
    ...extra,
  };
}

function entry(extra: Partial<SlackSpotCheckEntry> = {}): SlackSpotCheckEntry {
  return {
    sha: "abc",
    at: new Date(NOW - 60_000).toISOString(),
    findings: [finding(1), finding(2, { severity: "minor" }), finding(3)],
    ...extra,
  };
}

describe("slackUnacknowledgedFindings", () => {
  it("leaves out dismissed and voted findings", () => {
    const row = entry({
      dismissed: [finding(2, { severity: "minor" })],
      feedback: { sha: "abc", votes: { "3:U1": "up" } },
    });
    expect(slackUnacknowledgedFindings(row).map((item) => item.id)).toEqual([1]);
  });

  it("ignores votes made at another head", () => {
    const row = entry({ feedback: { sha: "old", votes: { "1:U1": "down" } } });
    expect(slackUnacknowledgedFindings(row)).toHaveLength(3);
    expect(slackUnacknowledgedFindings(undefined)).toEqual([]);
  });

  it("counts them by severity and category for the ledger", () => {
    const delta = slackUnacknowledgedStats([finding(1), finding(2, { severity: "minor" })]);
    expect(delta.unacknowledged).toEqual({ major: 1, minor: 1 });
    expect(delta.byCategory?.bug).toEqual({ unacknowledged: 2 });
    expect(slackUnacknowledgedStats([])).toEqual({});
  });
});

describe("pickSlackSpotChecks", () => {
  const candidates = ["a", "b", "c", "d"].map((name) => ({
    key: `github.com/acme/api#${name}`,
    label: `acme/api#${name}`,
    url: `https://github.com/acme/api/pull/${name}`,
    entry: entry(),
  }));

  it("picks at most one finding per PR, repeatably for the same seed", () => {
    const first = pickSlackSpotChecks(candidates, { count: 3, seed: "2026-12-10", now: NOW });
    expect(first).toHaveLength(3);
    expect(new Set(first.map((row) => row.key)).size).toBe(3);
    expect(pickSlackSpotChecks(candidates, { count: 3, seed: "2026-12-10", now: NOW })).toEqual(
      first,
    );
    expect(pickSlackSpotChecks(candidates, { count: 0, seed: "x", now: NOW })).toEqual([]);
  });

  it("skips stale reviews and reviews already asked about", () => {
    const stale = { ...candidates[0]!, entry: entry({ at: "2026-11-01T00:00:00Z" }) };
    const asked = {
      ...candidates[1]!,
      entry: entry({ spotCheck: { sha: "abc", ids: [1], at: "2026-12-09T00:00:00Z" } }),
    };
    expect(pickSlackSpotChecks([stale, asked], { count: 5, seed: "s", now: NOW })).toEqual([]);
  });
});

describe("spot check text and votes", () => {
  it("formats picks with an escaped one-line body", () => {
    const text = formatSlackSpotChecks([
      {
        key: "k",
        label: "acme/api#1",
        url: "https://github.com/acme/api/pull/1",
        sha: "abc",
        id: 2,
        finding: finding(7, { body: "Use <T>\n  here" }),
      },
    ]);
    expect(text).toContain("*Spot check.*");
    expect(text).toContain(
      "• <https://github.com/acme/api/pull/1|acme/api#1> #2 (major) `src/a.ts:7`: Use &lt;T&gt; here",
    );
    expect(formatSlackSpotChecks([])).toBe("");
  });

  it("counts a vote only on an asked finding at the asked head", () => {
    const mark = { sha: "abc", ids: [2], at: "2026-12-10T00:00:00Z" };
    expect(slackSpotCheckVoteDelta(mark, "abc", { id: 2, vote: "up" })).toEqual({
      spotChecks: { up: 1 },
    });
    expect(slackSpotCheckVoteDelta(mark, "abc", { id: 2, vote: "down", from: "up" })).toEqual({
      spotChecks: { down: 1, up: -1 },
    });
    expect(slackSpotCheckVoteDelta(mark, "abc", { id: 1, vote: "up" })).toEqual({});
    expect(slackSpotCheckVoteDelta(mark, "def", { id: 2, vote: "up" })).toEqual({});
    expect(slackSpotCheckVoteDelta(undefined, "abc", { id: 2, vote: "up" })).toEqual({});
  });
});
