import { describe, expect, it } from "vitest";
import {
  findSlackReviewStack,
  formatSlackStackLine,
  mergeSlackStackDismissals,
  slackReviewStackNote,
  slackStackLayerFingerprint,
  slackStackRetargetSkip,
  SLACK_REVIEW_STACK_DEPTH_MAX,
} from "./slackReviewStack.js";

const pr = (number: number, headRef: string, baseRef: string, state = "open") => ({
  number,
  headRef,
  baseRef,
  state,
});

describe("findSlackReviewStack", () => {
  it("follows base branches down the stack, nearest first", () => {
    const open = [pr(1, "a", "main"), pr(2, "b", "a"), pr(3, "c", "b")];
    expect(
      findSlackReviewStack({ number: 3, baseRef: "b" }, open)?.layers.map((row) => row.number),
    ).toEqual([2, 1]);
  });

  it("is undefined for a PR into the default branch or a fork's same-named branch", () => {
    const open = [pr(1, "main", "main"), pr(2, "feat", "main")];
    expect(findSlackReviewStack({ number: 2, baseRef: "main" }, open)).toBeUndefined();
  });

  it("ignores closed PRs, stops at loops and at the depth limit", () => {
    expect(
      findSlackReviewStack({ number: 2, baseRef: "a" }, [pr(1, "a", "main", "merged")]),
    ).toBeUndefined();
    const loop = [pr(1, "a", "b"), pr(2, "b", "a")];
    expect(findSlackReviewStack({ number: 3, baseRef: "a" }, loop)?.layers).toHaveLength(2);
    const deep = Array.from({ length: 10 }, (_, i) => pr(i + 1, `b${i + 1}`, `b${i}`));
    expect(findSlackReviewStack({ number: 99, baseRef: "b10" }, deep)?.layers).toHaveLength(
      SLACK_REVIEW_STACK_DEPTH_MAX,
    );
  });
});

describe("slackStackLayerFingerprint", () => {
  const file = (patch: string) => [{ path: "src/a.ts", status: "modified", patch }];

  it("ignores hunk positions and context, so a rebase keeps it", () => {
    const a = slackStackLayerFingerprint(file("@@ -1,3 +1,3 @@\n ctx\n-old\n+new"));
    const b = slackStackLayerFingerprint(file("@@ -40,3 +40,3 @@\n other\n-old\n+new"));
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it("changes with the changed lines and ignores file order", () => {
    const one = slackStackLayerFingerprint(file("@@ -1 +1 @@\n-old\n+new"));
    expect(slackStackLayerFingerprint(file("@@ -1 +1 @@\n-old\n+newer"))).not.toBe(one);
    const x = { path: "x.ts", patch: "+x" };
    const y = { path: "y.ts", patch: "+y" };
    expect(slackStackLayerFingerprint([x, y])).toBe(slackStackLayerFingerprint([y, x]));
  });
});

describe("stack text", () => {
  const stack = { layers: [pr(480, "feat/auth-base", "main")] };

  it("formats the Slack line and the prompt note", () => {
    expect(formatSlackStackLine(stack)).toBe(
      "\n:books: Stacked on #480 (`feat/auth-base`); reviewing only this layer.",
    );
    expect(formatSlackStackLine(undefined)).toBe("");
    expect(formatSlackStackLine({ layers: [pr(2, "b", "a"), pr(1, "a", "main")] })).toContain(
      ", 2 PRs deep;",
    );
    expect(formatSlackStackLine({ layers: [pr(2, "<!here>", "a")] })).toContain("&lt;!here&gt;");
    expect(slackReviewStackNote(stack)).toContain("#480 (`feat/auth-base` → `main`)");
    expect(slackReviewStackNote(stack)).toContain("out of scope");
  });
});

describe("mergeSlackStackDismissals", () => {
  it("adds the lower PRs' dismissals once each, own first", () => {
    const own = { path: "a.ts", line: 2, severity: "minor" as const, body: "x" };
    const lower = { path: "b.ts", line: 3, severity: "major" as const, body: "y" };
    expect(mergeSlackStackDismissals([own], [[own, lower], undefined, [lower]])).toEqual([
      own,
      lower,
    ]);
  });
});

describe("slackStackRetargetSkip", () => {
  const memo = { base: "feat", parent: 7, fingerprint: "f1" };

  it("skips only when the base moved and the layer is the same", () => {
    expect(slackStackRetargetSkip(memo, { baseRef: "main" }, "f1", "abcdef123")).toBe(
      "its base moved from `feat` to `main` after #7, but this layer is unchanged since `abcdef1`",
    );
    expect(slackStackRetargetSkip(memo, { baseRef: "feat" }, "f1")).toBeUndefined();
    expect(slackStackRetargetSkip(memo, { baseRef: "main" }, "f2")).toBeUndefined();
    expect(slackStackRetargetSkip(undefined, { baseRef: "main" }, "f1")).toBeUndefined();
  });
});
