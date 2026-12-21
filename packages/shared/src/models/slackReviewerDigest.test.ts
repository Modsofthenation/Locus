import { describe, expect, it } from "vitest";
import {
  formatSlackDigest,
  formatSlackDigestAge,
  formatSlackStaleNudge,
  parseSlackDigestTime,
  parseSlackReviewerDigest,
  parseSlackReviewerStaleNudge,
  slackDigestDue,
  slackDigestUrgency,
  slackDigestWaitingOn,
  slackLocalDate,
  slackStaleNudgeDue,
  sortSlackDigestPulls,
  type SlackDigestPull,
} from "./slackReviewerDigest.js";
import { parseSlackReviewer } from "./slackReviewer.js";
import { parseSlackRepoReviewConfig } from "./slackReviewerEffective.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 2, 10, 30).getTime(); // Wednesday 10:30 local

function pull(over: Partial<SlackDigestPull> = {}): SlackDigestPull {
  return {
    key: "github.com/acme/api#1",
    url: "https://github.com/acme/api/pull/1",
    label: "acme/api#1",
    title: "Add parser",
    author: "alice",
    createdAt: new Date(NOW - 2 * DAY).toISOString(),
    outcome: "commented",
    blockers: 0,
    majors: 0,
    open: 0,
    ciFailing: false,
    newCommits: false,
    ...over,
  };
}

describe("digest and nudge config", () => {
  it("defaults off, and clamps and normalizes what it is given", () => {
    const reviewer = parseSlackReviewer({ id: "r", channelId: "C1" })!;
    expect(reviewer.digest).toEqual({
      enabled: false,
      time: "09:00",
      weekdaysOnly: true,
      spotChecks: 2,
    });
    expect(reviewer.staleNudge).toEqual({ enabled: false, afterHours: 48, maxPerPr: 2 });
    expect(parseSlackReviewerDigest({ enabled: true, time: "7:5", weekdaysOnly: false })).toEqual({
      enabled: true,
      time: "07:05",
      weekdaysOnly: false,
      spotChecks: 2,
    });
    expect(parseSlackReviewerDigest({ spotChecks: 9 }).spotChecks).toBe(5);
    expect(parseSlackReviewerDigest({ spotChecks: "0" }).spotChecks).toBe(0);
    expect(parseSlackReviewerDigest({ time: "25:00" }).time).toBe("09:00");
    expect(parseSlackDigestTime("23:59")).toBe("23:59");
    expect(parseSlackDigestTime("noon")).toBeUndefined();
    expect(parseSlackReviewerStaleNudge({ enabled: true, afterHours: 1, maxPerPr: 99 })).toEqual({
      enabled: true,
      afterHours: 4,
      maxPerPr: 10,
    });
    expect(parseSlackReviewerStaleNudge({ afterHours: "72" }).afterHours).toBe(72);
  });

  it("can't be set from .locus/review.yml", () => {
    const parsed = parseSlackRepoReviewConfig(
      ".locus/review.yml",
      JSON.stringify({ digest: { enabled: true }, staleNudge: { enabled: true } }),
    );
    expect(parsed.config?.ignoredKeys).toEqual(["digest", "staleNudge"]);
  });
});

describe("digest timing", () => {
  const digest = { enabled: true, time: "09:00", weekdaysOnly: true, spotChecks: 2 };

  it("is due once per local day, after its time, on weekdays", () => {
    const at = (h: number, m = 0, day = 2) => new Date(2026, 11, day, h, m);
    expect(slackDigestDue(digest, at(8, 59), undefined)).toBe(false);
    expect(slackDigestDue(digest, at(9, 0), undefined)).toBe(true);
    expect(slackDigestDue(digest, at(18), "2026-12-01")).toBe(true);
    expect(slackDigestDue(digest, at(18), slackLocalDate(at(9)))).toBe(false);
    // Saturday 5 December.
    expect(slackDigestDue(digest, at(10, 0, 5), undefined)).toBe(false);
    expect(slackDigestDue({ ...digest, weekdaysOnly: false }, at(10, 0, 5), undefined)).toBe(true);
    expect(slackDigestDue({ ...digest, enabled: false }, at(10), undefined)).toBe(false);
  });
});

describe("digest composition", () => {
  it("says who each PR waits on", () => {
    expect(slackDigestWaitingOn(pull({ open: 2, majors: 1 }))).toEqual(["author"]);
    expect(slackDigestWaitingOn(pull({ open: 2, newCommits: true }))).toEqual(["rereview"]);
    expect(slackDigestWaitingOn(pull({ outcome: "clean" }))).toEqual(["reviewers"]);
    expect(slackDigestWaitingOn(pull({ outcome: undefined }))).toEqual(["review"]);
    expect(slackDigestWaitingOn(pull({ outcome: "failed" }))).toEqual(["review"]);
    expect(slackDigestWaitingOn(pull({ ciFailing: true, open: 1 }))).toEqual(["ci", "author"]);
  });

  it("ranks blockers, then failing CI, then majors, then age", () => {
    const rows = [
      pull({ key: "old-clean", createdAt: new Date(NOW - 20 * DAY).toISOString() }),
      pull({ key: "major", open: 1, majors: 1 }),
      pull({ key: "ci", ciFailing: true }),
      pull({ key: "blocker", open: 1, blockers: 1 }),
      pull({ key: "new-clean", createdAt: new Date(NOW - HOUR).toISOString() }),
    ];
    expect(sortSlackDigestPulls(rows, NOW).map((row) => row.key)).toEqual([
      "blocker",
      "ci",
      "old-clean",
      "major",
      "new-clean",
    ]);
    // 20 days open + waiting on reviewers (10) beats one major (20 + 2 days).
    expect(slackDigestUrgency(rows[0]!, NOW)).toBe(30);
    expect(slackDigestUrgency(rows[1]!, NOW)).toBe(22);
  });

  it("formats one line per PR, most urgent first, capped with +N more", () => {
    const text = formatSlackDigest(
      [
        pull({ title: "Use <T> & co" }),
        pull({
          key: "b",
          label: "acme/api#2",
          url: "https://github.com/acme/api/pull/2",
          outcome: "changesRequested",
          open: 3,
          blockers: 1,
          majors: 1,
          ciFailing: true,
        }),
        pull({ key: "c", label: "acme/api#3", outcome: undefined, author: undefined }),
      ],
      NOW,
      2,
    )!;
    expect(text.split("\n")).toEqual([
      ":newspaper: *Open PRs* · 3 (1 with blockers, 1 with failing CI), most urgent first",
      "• <https://github.com/acme/api/pull/2|acme/api#2> Add parser · by alice · 2d · changes requested · 1 blocker, 1 major, 1 minor/nit · waiting on CI + author",
      "• <https://github.com/acme/api/pull/1|acme/api#1> Use &lt;T&gt; &amp; co · by alice · 2d · commented · waiting on reviewers",
      "+1 more",
    ]);
    expect(formatSlackDigest([], NOW)).toBeUndefined();
  });

  it("formats ages", () => {
    expect(formatSlackDigestAge(5 * 60_000)).toBe("5m");
    expect(formatSlackDigestAge(5 * HOUR)).toBe("5h");
    expect(formatSlackDigestAge(3 * DAY + HOUR)).toBe("3d");
  });
});

describe("stale nudges", () => {
  const nudge = { enabled: true, afterHours: 48, maxPerPr: 2 };

  it("is due after afterHours of nothing, up to maxPerPr", () => {
    const due = (lastActivity: number, count = 0) =>
      slackStaleNudgeDue({ nudge, now: NOW, lastActivity, count });
    expect(due(NOW - 47 * HOUR)).toBe(false);
    expect(due(NOW - 48 * HOUR)).toBe(true);
    expect(due(NOW - 72 * HOUR, 1)).toBe(true);
    expect(due(NOW - 72 * HOUR, 2)).toBe(false);
    expect(due(Number.NaN)).toBe(false);
    expect(
      slackStaleNudgeDue({
        nudge: { ...nudge, enabled: false },
        now: NOW,
        lastActivity: 0,
        count: 0,
      }),
    ).toBe(false);
  });

  it("mentions the author when mapped and says what is open", () => {
    expect(
      formatSlackStaleNudge({
        url: "https://github.com/acme/api/pull/1",
        label: "acme/api#1",
        mention: "<@U1> ",
        idleMs: 50 * HOUR,
        open: 2,
      }),
    ).toBe(
      ":wave: <@U1> Gentle nudge: <https://github.com/acme/api/pull/1|acme/api#1> has had no new commits or replies here for 2d. 2 findings from the last review are still open: push a fix, or say here which won't be fixed.",
    );
    expect(
      formatSlackStaleNudge({ url: "u", label: "l", mention: "", idleMs: 3 * DAY, open: 0 }),
    ).toBe(
      ":wave: Gentle nudge: <u|l> has had no new commits or replies here for 3d. It is still open and waiting on a human review.",
    );
  });
});
