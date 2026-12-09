import { describe, expect, it } from "vitest";
import {
  addSlackOutcomeWatch,
  dueSlackOutcomeWatches,
  expireSlackOutcomeWatches,
  formatSlackOutcome,
  mergeSlackEscapedExpected,
  mergeSlackOutcomes,
  parseSlackOutcomeSentryIssues,
  slackEscapedBugCase,
  slackOutcomeFindings,
  slackOutcomeFromBug,
  slackOutcomeFromSentry,
  slackOutcomeMatch,
  slackOutcomeSentrySearches,
  slackOutcomeStatsDelta,
  slackOutcomeWatchEntry,
  SLACK_OUTCOME_CHECK_MS,
  SLACK_OUTCOME_WATCH_MAX,
  type SlackOutcomeWatchEntry,
} from "./slackReviewOutcomes.js";
import { addSlackReviewStats, summarizeSlackReviewStats } from "./slackReviewStats.js";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const PATCH =
  "@@ -10,2 +10,4 @@\n ctx\n+  if (session.expired) return;\n+  await refreshToken(session);\n ctx";

function entry(over: Partial<SlackOutcomeWatchEntry> = {}): SlackOutcomeWatchEntry {
  return {
    key: "github.com/acme/api#482",
    url: "https://github.com/acme/api/pull/482",
    pr: "acme/api#482",
    title: "Refresh tokens",
    threadTs: "1.1",
    mergedAt: new Date(NOW - 3 * DAY).toISOString(),
    baseRef: "main",
    until: new Date(NOW + 11 * DAY).toISOString(),
    nextCheck: new Date(NOW - 1).toISOString(),
    findings: [{ n: 1, path: "src/auth/refresh.ts", line: 12, severity: "major" }],
    seen: [],
    ...over,
  };
}

describe("watch entries", () => {
  it("numbers findings and appends dismissed ones", () => {
    const rows = slackOutcomeFindings({
      findings: [{ path: "a.ts", line: 3, severity: "major", body: "x" }],
      dismissed: [{ path: "b.ts", line: 9, severity: "minor", body: "y" }],
    });
    expect(rows).toEqual([
      { n: 1, path: "a.ts", line: 3, severity: "major" },
      { path: "b.ts", line: 9, severity: "minor", dismissed: true },
    ]);
  });

  it("starts a watch only for a merged PR inside its window", () => {
    const base = {
      key: "k",
      url: "u",
      pr: "acme/api#1",
      title: "t",
      baseRef: "main",
      findings: [],
      days: 14,
      now: NOW,
    };
    const made = slackOutcomeWatchEntry({ ...base, mergedAt: new Date(NOW).toISOString() });
    expect(made?.until).toBe(new Date(NOW + 14 * DAY).toISOString());
    expect(made?.nextCheck).toBe(new Date(NOW + SLACK_OUTCOME_CHECK_MS).toISOString());
    expect(slackOutcomeWatchEntry({ ...base })).toBeUndefined();
    expect(
      slackOutcomeWatchEntry({ ...base, mergedAt: new Date(NOW - 20 * DAY).toISOString() }),
    ).toBeUndefined();
  });

  it("bounds, schedules and expires", () => {
    let list: SlackOutcomeWatchEntry[] = [];
    for (let i = 0; i < SLACK_OUTCOME_WATCH_MAX + 5; i++) {
      list = addSlackOutcomeWatch(list, entry({ key: `k${i}` }));
    }
    expect(list).toHaveLength(SLACK_OUTCOME_WATCH_MAX);
    expect(list[0]!.key).toBe("k5");
    const later = entry({ key: "later", nextCheck: new Date(NOW + 1000).toISOString() });
    expect(dueSlackOutcomeWatches([later, entry()], NOW).map((row) => row.key)).toEqual([
      "github.com/acme/api#482",
    ]);
    const over = entry({ key: "over", until: new Date(NOW - 1).toISOString() });
    expect(expireSlackOutcomeWatches([over, entry()], NOW)).toHaveLength(1);
  });
});

describe("caught or missed", () => {
  it("matches within 5 lines on the same file, numbered findings first", () => {
    const findings = [
      { path: "a.ts", line: 40, severity: "minor", dismissed: true as const },
      { n: 2, path: "a.ts", line: 44, severity: "major" },
    ];
    expect(slackOutcomeMatch([{ path: "a.ts", line: 41 }], findings)?.n).toBe(2);
    expect(slackOutcomeMatch([{ path: "a.ts", line: 36 }], findings)?.dismissed).toBe(true);
    expect(slackOutcomeMatch([{ path: "a.ts", line: 60 }], findings)).toBeUndefined();
    expect(slackOutcomeMatch([{ path: "a.ts" }], findings)?.n).toBe(2);
  });

  it("builds a fix outcome against the PR's added lines", () => {
    const row = slackOutcomeFromBug({
      entry: entry(),
      hit: {
        sha: "abcdef1234",
        message: "Fix refresh after logout\n\nbody",
        kind: "fix",
        files: [{ path: "src/auth/refresh.ts", lines: [{ line: 11, text: "x" }] }],
      },
      prFiles: [{ path: "src/auth/refresh.ts", patch: PATCH }],
      committedAt: new Date(NOW - 1 * DAY).toISOString(),
      now: NOW,
    });
    expect(row).toMatchObject({
      kind: "fix",
      ref: "abcdef1",
      subject: "Fix refresh after logout",
      daysAfterMerge: 2,
      verdict: "caught",
      finding: 1,
      path: "src/auth/refresh.ts",
      line: 11,
    });
    expect(formatSlackOutcome(row)).toContain("flagged this as #1 (caught)");
  });

  it("reports a revert the review missed", () => {
    const row = slackOutcomeFromBug({
      entry: entry({ findings: [] }),
      hit: { sha: "1234567890", message: 'Revert "Refresh tokens"', kind: "revert" },
      prFiles: [{ path: "src/auth/refresh.ts", patch: PATCH }],
      now: NOW,
    });
    expect(row.verdict).toBe("missed");
    expect(formatSlackOutcome(row)).toMatch(
      /acme\/api#482 was reverted 3 days after merge.*missed/,
    );
  });

  it("matches a Sentry issue by file", () => {
    const row = slackOutcomeFromSentry({
      entry: entry(),
      issue: {
        shortId: "API-9",
        title: "TypeError: session is null",
        events: 4,
        users: 2,
        file: "src/auth/refresh.ts",
        firstSeen: new Date(NOW - 2 * DAY).toISOString(),
        permalink: "https://sentry.io/i/9",
      },
      now: NOW,
    });
    expect(row).toMatchObject({ kind: "sentry", verdict: "caught", daysAfterMerge: 1 });
    expect(formatSlackOutcome(row)).toContain("<https://sentry.io/i/9|API-9>");
  });
});

describe("records and stats", () => {
  it("keeps one record per PR and ref, newest first", () => {
    const base = slackOutcomeFromSentry({
      entry: entry(),
      issue: { shortId: "A", title: "t", events: 1, users: 1 },
      now: NOW,
    });
    const merged = mergeSlackOutcomes(
      [base],
      [
        { ...base, subject: "new" },
        { ...base, ref: "B" },
      ],
    );
    expect(merged.map((row) => [row.ref, row.subject])).toEqual([
      ["B", "t"],
      ["A", "new"],
    ]);
  });

  it("counts caught and missed into the ledger", () => {
    const caught = slackOutcomeFromSentry({
      entry: entry(),
      issue: { shortId: "A", title: "t", events: 1, users: 1, file: "src/auth/refresh.ts" },
      now: NOW,
    });
    const missed = { ...caught, ref: "B", verdict: "missed" as const };
    const delta = slackOutcomeStatsDelta([caught, missed, { ...missed, ref: "C" }]);
    expect(delta).toEqual({ escaped: { caught: 1, missed: 2 } });
    expect(slackOutcomeStatsDelta([])).toEqual({});
    const stats = summarizeSlackReviewStats(addSlackReviewStats([], delta, NOW), { now: NOW });
    expect(stats.escaped).toEqual({ caught: 1, missed: 2 });
  });
});

describe("Sentry", () => {
  it("adds firstSeen to the production searches", () => {
    const searches = slackOutcomeSentrySearches({
      files: ["src/auth/refresh.ts"],
      settings: { sentryProjects: {} },
      repo: { owner: "acme", repo: "api" },
      mergedAt: "2026-12-05T12:00:00.000Z",
      now: NOW,
    });
    expect(searches[0]!.args.query).toBe(
      'is:unresolved stack.filename:"*auth/refresh.*" firstSeen:>2026-12-05T12:00:00',
    );
    expect(searches[0]!.args).toMatchObject({ statsPeriod: "4d", sort: "new" });
  });

  it("keeps attributed issues first seen after the merge", () => {
    const output = JSON.stringify({
      issues: [
        {
          shortId: "NEW",
          title: "boom",
          culprit: "auth/refresh in refresh",
          firstSeen: "2026-12-06T00:00:00Z",
        },
        {
          shortId: "OLD",
          title: "old",
          culprit: "auth/refresh",
          firstSeen: "2026-12-01T00:00:00Z",
        },
      ],
    });
    const issues = parseSlackOutcomeSentryIssues(
      output,
      ["src/auth/refresh.ts", "src/other.ts"],
      "2026-12-05T12:00:00Z",
    );
    expect(issues?.map((row) => row.shortId)).toEqual(["NEW"]);
    expect(parseSlackOutcomeSentryIssues("nope", [], "2026-12-05T12:00:00Z")).toBeUndefined();
  });
});

describe("benchmark case", () => {
  it("expects the later bugs and Sentry files", () => {
    const made = slackEscapedBugCase({
      url: "https://github.com/acme/api/pull/482",
      title: "Refresh tokens",
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      hits: [
        {
          sha: "abcdef1234",
          message: "Fix refresh",
          kind: "fix",
          files: [{ path: "src/auth/refresh.ts", lines: [{ line: 11, text: "x" }] }],
        },
      ],
      sentry: [{ path: "src/http/retry.ts", ref: "API-9", subject: "boom" }],
      prFiles: [{ path: "src/auth/refresh.ts", patch: PATCH }],
    });
    expect(made?.expected).toMatchObject([
      { id: "e1", path: "src/auth/refresh.ts", line: 11, source: "later-bug", fixedBy: "abcdef1" },
      { id: "e2", path: "src/http/retry.ts", source: "later-bug" },
    ]);
    expect(
      slackEscapedBugCase({
        url: "u",
        title: "",
        baseSha: "a",
        headSha: "b",
        hits: [],
        sentry: [],
        prFiles: [],
      }),
    ).toBeUndefined();
  });

  it("merges expected findings without duplicates", () => {
    const one = { id: "e1", path: "a.ts", line: 3, note: "n", source: "later-bug" as const };
    const two = { id: "e1", path: "b.ts", note: "m", source: "later-bug" as const };
    expect(mergeSlackEscapedExpected([one], [one, two]).map((row) => row.id)).toEqual(["e1", "e2"]);
  });
});
