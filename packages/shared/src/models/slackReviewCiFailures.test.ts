import { describe, expect, it } from "vitest";
import { condenseCiLog, type CiFailure } from "../ciLog.js";
import {
  buildSlackReviewCiFailures,
  formatSlackCiFailureLines,
  formatSlackCiFailuresNote,
  parseSlackReviewCiFailures,
  rankSlackCiFailures,
  slackCiFailureCause,
  slackCiFailureRow,
  slackCiFlaky,
  SLACK_REVIEW_CI_FAILURES_DEFAULT,
} from "./slackReviewCiFailures.js";
import { parseSlackReviewer } from "./slackReviewerConfig.js";

const VITEST_LOG = [
  "2026-11-14T10:00:00.0000000Z ##[group]Run npm test",
  ...Array.from(
    { length: 400 },
    (_, i) => `2026-11-14T10:00:00.0000000Z ✓ src/ok${i}.test.ts (3 tests) 4ms`,
  ),
  "2026-11-14T10:00:01.0000000Z  FAIL  src/cart.test.ts > cart > applies discount",
  "2026-11-14T10:00:01.0000000Z AssertionError: expected 90 to be 80",
  "2026-11-14T10:00:01.0000000Z  ❯ src/cart.ts:42:10",
  "2026-11-14T10:00:02.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");

function failure(name: string, log?: string, extra: Partial<CiFailure> = {}): CiFailure {
  return {
    name,
    status: "failure",
    source: "actions",
    logAvailable: true,
    ...(log ? { log: condenseCiLog(log, { maxChars: 1_500 }) } : {}),
    ...extra,
  };
}

describe("ciFailures config", () => {
  it("is off by default and clamps its limits", () => {
    expect(parseSlackReviewer({ id: "r", channelId: "C1" })!.ciFailures).toEqual(
      SLACK_REVIEW_CI_FAILURES_DEFAULT,
    );
    expect(SLACK_REVIEW_CI_FAILURES_DEFAULT.enabled).toBe(false);
    expect(parseSlackReviewCiFailures(true)).toEqual({
      ...SLACK_REVIEW_CI_FAILURES_DEFAULT,
      enabled: true,
    });
    expect(
      parseSlackReviewCiFailures({ enabled: true, maxJobs: 40, maxLogChars: 10, flaky: false }),
    ).toEqual({ enabled: true, maxJobs: 5, maxLogChars: 800, flaky: false });
    expect(parseSlackReviewCiFailures({ maxJobs: "3", maxLogChars: 99_999 })).toMatchObject({
      enabled: false,
      maxJobs: 3,
      maxLogChars: 12_000,
      flaky: true,
    });
  });
});

describe("flaky detection", () => {
  it("marks a check that failed and passed on the same commit", () => {
    const head = [
      { name: "unit", status: "failure" as const, at: "2026-12-01T10:00:00Z" },
      { name: "Unit", status: "success" as const, at: "2026-12-01T09:00:00Z" },
      { name: "lint", status: "failure" as const },
    ];
    expect(slackCiFlaky("unit", head, undefined)).toBe("rerun");
    expect(slackCiFlaky("lint", head, undefined)).toBeUndefined();
  });

  it("marks a check whose newest run on the base branch failed", () => {
    const base = [
      { name: "e2e", status: "success" as const, at: "2026-12-01T08:00:00Z" },
      { name: "e2e", status: "failure" as const, at: "2026-12-01T09:00:00Z" },
      { name: "lint", status: "failure" as const, at: "2026-12-01T08:00:00Z" },
      { name: "lint", status: "success" as const, at: "2026-12-01T09:00:00Z" },
    ];
    expect(slackCiFlaky("e2e", [], base)).toBe("base");
    // Fixed on base since: not pre-existing.
    expect(slackCiFlaky("lint", [], base)).toBeUndefined();
    expect(slackCiFlaky("unit", undefined, undefined)).toBeUndefined();
  });
});

describe("ranking", () => {
  it("puts tests and builds first, deploys after, cancelled and flaky last", () => {
    const rows = [
      { name: "deploy-preview", status: "failure" as const },
      { name: "e2e", status: "failure" as const },
      { name: "build", status: "cancelled" as const },
      { name: "unit", status: "failure" as const },
      { name: "typecheck", status: "error" as const },
    ];
    expect(
      rankSlackCiFailures(rows, new Map([["e2e", "rerun" as const]])).map((r) => r.name),
    ).toEqual(["unit", "typecheck", "deploy-preview", "build", "e2e"]);
  });
});

describe("one-line cause and log trimming", () => {
  it("cuts the log to the error section and names the failing test", () => {
    const row = failure("unit", VITEST_LOG);
    expect(row.log!.truncated).toBe(true);
    expect(row.log!.text).toContain("AssertionError: expected 90 to be 80");
    expect(row.log!.text).not.toContain("src/ok200.test.ts");
    expect(slackCiFailureCause(row)).toBe(
      "failing test: src/cart.test.ts > cart > applies discount",
    );
  });

  it("uses the first telling error line, then the summary, then why there is no log", () => {
    const tsc = failure(
      "typecheck",
      "> tsc --noEmit\nsrc/a.ts(3,1): error TS2304: Cannot find name 'x'.\nnpm ERR! code ELIFECYCLE\nexit code 2",
    );
    expect(slackCiFailureCause(tsc)).toBe("src/a.ts(3,1): error TS2304: Cannot find name 'x'.");
    expect(
      slackCiFailureCause(failure("codecov", undefined, { summary: "60% of diff hit\nmore" })),
    ).toBe("60% of diff hit");
    expect(slackCiFailureCause(failure("ext", undefined, { logAvailable: false }))).toBe(
      "no log available",
    );
  });
});

describe("prompt section", () => {
  it("fences the logs with the instruction and the flaky mark", () => {
    const section = buildSlackReviewCiFailures(
      [
        { failure: failure("unit", VITEST_LOG) },
        { failure: failure("e2e", "Error: timeout"), flaky: "base" },
      ],
      { headSha: "abc1234def", maxLogChars: 1_500 },
    );
    expect(section).toContain("CI failures at the head commit");
    expect(section).toContain('category "bug", or "tests"');
    expect(section).toContain("looks unrelated to the diff");
    expect(section).toContain("## unit: failure");
    expect(section).toContain("AssertionError: expected 90 to be 80");
    expect(section).toContain(
      "Likely flaky / pre-existing: it fails on the base branch's latest commit too. Don't blame this PR.",
    );
    expect(section).toContain("```text");
    expect(buildSlackReviewCiFailures([])).toBe("");
  });
});

describe("Slack line and record", () => {
  it("formats one line per check, ties it to the finding that names it", () => {
    const record = {
      checks: [
        slackCiFailureRow({ failure: failure("unit", VITEST_LOG) }),
        slackCiFailureRow({ failure: failure("e2e", "Error: timeout <30s>"), flaky: "rerun" }),
      ],
      skipped: 1,
    };
    const text = formatSlackCiFailureLines(record, [
      { id: 2, body: "This breaks the `unit` check: discount applied twice." },
    ]);
    expect(text.split("\n")).toEqual([
      "🔴 CI: `unit` failed — failing test: src/cart.test.ts &gt; cart &gt; applies discount (see #2)",
      "🔴 CI: `e2e` failed — likely flaky / pre-existing (passed on a re-run) — timeout &lt;30s&gt;",
      "_…and 1 more failing check_",
    ]);
    expect(formatSlackCiFailureLines(undefined)).toBe("");
    expect(formatSlackCiFailuresNote(record)).toBe(
      "CI failures: read unit, e2e (likely flaky); 1 more not read",
    );
  });
});
