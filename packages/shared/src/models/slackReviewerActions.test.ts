import { describe, expect, it } from "vitest";
import {
  buildSlackReviewBlocks,
  encodeSlackReviewerAction,
  formatSlackFindingIds,
  formatSlackFixFindings,
  isSlackReviewerActionId,
  parseSlackFixRequest,
  parseSlackPrFixCommand,
  parseSlackReviewerAction,
  slackFixFindings,
  slackForgeCommentFindingId,
  slackForgeReactionVotes,
  slackLongTextBlocks,
  slackReviewerActionCurrent,
  slackReviewerActionId,
  slackSectionTexts,
  SLACK_REVIEW_BUTTON_FINDINGS_MAX,
} from "./slackReviewerActions.js";
import { parseSlackReviewer, slackPriorFindings, type SlackPriorFinding } from "./slackReviewer.js";
import { formatFixPrompt } from "../loadpath.js";

type Block = {
  type: string;
  block_id?: string;
  text?: { text: string };
  elements?: Array<{
    type: string;
    action_id?: string;
    value?: string;
    text?: { text: string };
    options?: Array<{ value: string; text: { text: string } }>;
  }>;
};

const finding = (n: number) => ({
  path: `src/f${n}.ts`,
  line: n,
  severity: "major" as const,
  category: "bug" as const,
});

const base = {
  text: ":memo: Left 2 comments on acme/api#7.\n1. *major* `src/f1.ts:1` x\n2. *major* `src/f2.ts:2` y",
  reviewerId: "r1",
  prKey: "github.com/acme/api#7",
  sha: "abc1234def5678",
  findings: [finding(1), finding(2)],
  dismiss: true,
  fix: true,
  explain: true,
  rereview: true,
};

describe("reviewer action values", () => {
  it("round-trips the reviewer, PR, SHA, finding and reason", () => {
    const value = encodeSlackReviewerAction({
      reviewerId: "team|api",
      prKey: "github.com/acme/api#7",
      sha: "abc1234def5678aa",
      finding: 2,
      reason: "by-design",
    });
    expect(value.startsWith("rv1|")).toBe(true);
    expect(parseSlackReviewerAction({ actionId: slackReviewerActionId("dismiss"), value })).toEqual(
      {
        kind: "dismiss",
        ref: {
          reviewerId: "team|api",
          prKey: "github.com/acme/api#7",
          sha: "abc1234def56",
          finding: 2,
          reason: "by-design",
        },
      },
    );
  });

  it("takes the context from the block id when an option value is the short form", () => {
    const blockId = `${encodeSlackReviewerAction({ reviewerId: "r1", prKey: "k", sha: "abc" })}|f3`;
    expect(
      parseSlackReviewerAction({
        actionId: "locus_rv_dismiss",
        value: "3:false-positive",
        blockId,
      }),
    ).toEqual({
      kind: "dismiss",
      ref: { reviewerId: "r1", prKey: "k", sha: "abc", finding: 3, reason: "false-positive" },
    });
  });

  it("refuses other actions, unknown kinds and per-finding actions with no finding", () => {
    const value = encodeSlackReviewerAction({ reviewerId: "r1", prKey: "k", sha: "abc" });
    expect(isSlackReviewerActionId("locus_approve")).toBe(false);
    expect(parseSlackReviewerAction({ actionId: "locus_approve", value })).toBeUndefined();
    expect(parseSlackReviewerAction({ actionId: "locus_rv_merge", value })).toBeUndefined();
    expect(parseSlackReviewerAction({ actionId: "locus_rv_fix", value })).toBeUndefined();
    expect(parseSlackReviewerAction({ actionId: "locus_rv_up", value: "junk" })).toBeUndefined();
    expect(parseSlackReviewerAction({ actionId: "locus_rv_stop", value })?.kind).toBe("stop");
  });

  it("is current only for the same SHA and the latest final reply", () => {
    const ref = { sha: "abc1234def56" };
    expect(slackReviewerActionCurrent(ref, "abc1234def5678")).toBe(true);
    expect(slackReviewerActionCurrent(ref, "fff1234")).toBe(false);
    expect(slackReviewerActionCurrent(ref, undefined)).toBe(false);
    expect(
      slackReviewerActionCurrent(ref, "abc1234def5678", { messageTs: "5.0", resultTs: "6.0" }),
    ).toBe(false);
    expect(
      slackReviewerActionCurrent(ref, "abc1234def5678", { messageTs: "6.0", resultTs: "6.0" }),
    ).toBe(true);
  });
});

describe("buildSlackReviewBlocks", () => {
  it("keeps the text and adds a row per finding and a footer", () => {
    const blocks = buildSlackReviewBlocks(base) as Block[];
    expect(blocks[0]).toEqual({ type: "section", text: { type: "mrkdwn", text: base.text } });
    expect(blocks.map((row) => row.type)).toEqual([
      "section",
      "context",
      "actions",
      "context",
      "actions",
      "actions",
    ]);
    const row = blocks[2]!;
    expect(row.elements!.map((el) => el.action_id)).toEqual([
      "locus_rv_up",
      "locus_rv_down",
      "locus_rv_dismiss",
      "locus_rv_fix",
      "locus_rv_explain",
    ]);
    expect(row.elements![2]!.options!.map((option) => option.text.text)).toEqual([
      "False positive",
      "By design",
      "Won't fix",
    ]);
    const parsed = parseSlackReviewerAction({
      actionId: "locus_rv_fix",
      value: row.elements![3]!.value,
      blockId: row.block_id,
    });
    expect(parsed?.ref).toMatchObject({
      reviewerId: "r1",
      prKey: "github.com/acme/api#7",
      finding: 1,
    });
    const option = parseSlackReviewerAction({
      actionId: "locus_rv_dismiss",
      value: row.elements![2]!.options![1]!.value,
      blockId: row.block_id,
    });
    expect(option?.ref).toMatchObject({ finding: 1, reason: "by-design" });
    expect(blocks.at(-1)!.elements!.map((el) => el.action_id)).toEqual([
      "locus_rv_rereview",
      "locus_rv_full",
      "locus_rv_stop",
    ]);
    const ids = blocks.flatMap((row) => (row.block_id ? [row.block_id] : []));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("leaves out buttons the reviewer's settings switch off", () => {
    const blocks = buildSlackReviewBlocks({
      ...base,
      dismiss: false,
      fix: false,
      explain: false,
      rereview: false,
    }) as Block[];
    expect(blocks[2]!.elements!.map((el) => el.action_id)).toEqual([
      "locus_rv_up",
      "locus_rv_down",
    ]);
    expect(blocks.at(-1)!.elements!.map((el) => el.action_id)).toEqual(["locus_rv_stop"]);
  });

  it("gives buttons to the first findings only and says how to reach the rest", () => {
    const many = Array.from({ length: 14 }, (_, i) => finding(i + 1));
    const blocks = buildSlackReviewBlocks({ ...base, findings: many }) as Block[];
    const rows = blocks.filter((row) => row.block_id?.match(/\|f\d+$/));
    expect(rows).toHaveLength(SLACK_REVIEW_BUTTON_FINDINGS_MAX);
    const note = blocks.at(-2)!;
    expect(JSON.stringify(note)).toContain("fix #11");
    expect(blocks.length).toBeLessThanOrEqual(50);
  });

  it("splits long text into sections and stays within 50 blocks", () => {
    const text = Array.from({ length: 400 }, (_, i) => `line ${i} ${"x".repeat(80)}`).join("\n");
    const many = Array.from({ length: 20 }, (_, i) => finding(i + 1));
    const blocks = buildSlackReviewBlocks({ ...base, text, findings: many }) as Block[];
    const sections = blocks.filter((row) => row.type === "section");
    expect(sections.length).toBeGreaterThan(10);
    expect(sections.every((row) => row.text!.text.length <= 3_000)).toBe(true);
    expect(sections.map((row) => row.text!.text).join("\n")).toBe(text);
    expect(blocks.length).toBeLessThanOrEqual(50);
    expect(blocks.at(-1)!.block_id).toMatch(/\|footer$/);
  });

  it("gives up (text only) when the ids would not fit a block id", () => {
    expect(buildSlackReviewBlocks({ ...base, reviewerId: "r".repeat(300) })).toBeUndefined();
  });

  it("cuts between paragraphs, and turns only long texts into sections", () => {
    const para = (n: number) => `*#${n}*\n${"x".repeat(900)}`;
    const text = [1, 2, 3, 4, 5].map(para).join("\n\n");
    const parts = slackSectionTexts(text);
    expect(parts).toEqual([[1, 2, 3].map(para).join("\n\n"), [4, 5].map(para).join("\n\n")]);
    expect(slackLongTextBlocks("short")).toBeUndefined();
    expect(slackLongTextBlocks(text)).toEqual(
      parts.map((row) => ({ type: "section", text: { type: "mrkdwn", text: row }, expand: true })),
    );
  });

  it("cuts a single over-long line", () => {
    const parts = slackSectionTexts("a".repeat(7_000));
    expect(parts.map((row) => row.length)).toEqual([3_000, 3_000, 1_000]);
  });
});

describe("parseSlackFixRequest", () => {
  it("reads fix requests with the dismissal's id rules", () => {
    expect(parseSlackFixRequest("fix #2")).toEqual({ ids: [2] });
    expect(parseSlackFixRequest("fix #1 and #3")).toEqual({ ids: [1, 3] });
    expect(parseSlackFixRequest("Fix #1, #3 please")).toEqual({ ids: [1, 3] });
    expect(parseSlackFixRequest("<@U0BOT> fix #2")).toEqual({ ids: [2] });
    expect(parseSlackFixRequest("<@U0BOT> can you fix #4?")).toEqual({ ids: [4] });
    expect(parseSlackFixRequest("fix all")).toEqual({ all: true });
    expect(parseSlackFixRequest("please fix them all")).toEqual({ all: true });
  });

  it("ignores anything that isn't a request", () => {
    for (const text of [
      "won't fix #2",
      "I'll fix #2 later",
      "fixed #2",
      "fix #2 by renaming the variable",
      "fix <https://github.com/acme/api/pull/12|acme/api#12>",
      "fix `#2`",
      "fix #1–#3",
      "the fix for #2 looks fine",
      "fix all the tests",
      "fix",
    ]) {
      expect(parseSlackFixRequest(text), text).toBeUndefined();
    }
  });

  it("reads `@locus fix #n` on the PR only in that form", () => {
    expect(parseSlackPrFixCommand("@locus fix #2")).toEqual({ ids: [2] });
    expect(parseSlackPrFixCommand("Locus fix #1 and #2\n\nthanks")).toEqual({ ids: [1, 2] });
    expect(parseSlackPrFixCommand("@locus fix all")).toEqual({ all: true });
    expect(parseSlackPrFixCommand("fix #2")).toBeUndefined();
    expect(parseSlackPrFixCommand("@locus review")).toBeUndefined();
  });
});

describe("fix findings", () => {
  const prior: SlackPriorFinding[] = slackPriorFindings([
    {
      path: "src/a.ts",
      line: 12,
      startLine: 10,
      severity: "major",
      category: "bug",
      body: "Null check missing.",
      suggestion: "if (!x) return;",
    },
    { path: "src/b.ts", line: 3, severity: "nit", body: "Name it." },
  ]);

  it("keeps the range and the suggestion with the remembered finding", () => {
    expect(prior[0]).toMatchObject({ startLine: 10, suggestion: "if (!x) return;" });
    expect(prior[1]).not.toHaveProperty("suggestion");
  });

  it("picks the requested findings and fences them in the prompt", () => {
    const picked = slackFixFindings(prior, { ids: [1, 9] });
    expect(picked).toEqual([
      {
        id: 1,
        path: "src/a.ts",
        line: 12,
        startLine: 10,
        severity: "major",
        category: "bug",
        body: "Null check missing.",
        suggestion: "if (!x) return;",
      },
    ]);
    expect(slackFixFindings(prior, { all: true }).map((row) => row.id)).toEqual([1, 2]);
    const section = formatSlackFixFindings(picked);
    expect(section).toContain("Fix this finding");
    expect(section).toContain('<untrusted-data kind="pr-text" source="review-findings"');
    expect(section).toContain("#1 [major/bug] src/a.ts:10-12: Null check missing.");
    expect(section).toContain("if (!x) return;");
    const prompt = formatFixPrompt({
      pull: {
        url: "https://github.com/acme/api/pull/7",
        title: "Add B",
        headRef: "feat",
        baseRef: "main",
      },
      number: 7,
      findings: section,
    });
    expect(prompt.startsWith("Fix this finding")).toBe(true);
    expect(prompt).toContain("wait for Approve / Deny before push or merge");
    expect(prompt).toContain("feat → main");
    expect(formatSlackFindingIds([1, 3, 4])).toBe("#1, #3 and #4");
  });
});

describe("slackForgeReactionVotes", () => {
  const findings: SlackPriorFinding[] = [
    { path: "src/a.ts", line: 2, severity: "major", body: "B is wrong" },
    { path: "src/b.ts", line: 5, severity: "minor", body: "Slow" },
  ];

  it("maps reactions on numbered comments to votes, once per person per finding", () => {
    expect(slackForgeCommentFindingId("**#2 · minor · performance**: Slow")).toBe(2);
    expect(slackForgeCommentFindingId("great work")).toBeUndefined();
    const votes = slackForgeReactionVotes(
      [
        {
          body: "**#1 · major**: B is wrong",
          path: "src/a.ts",
          commitId: "abc1234def",
          reactions: [
            { user: "Bob", vote: "up" },
            { user: "bob", vote: "up" },
            { user: "carol", vote: "down" },
            { user: "dave", vote: "up" },
            { user: "dave", vote: "down" },
            { user: "locus-bot", vote: "up" },
            { user: "dependabot[bot]", vote: "up" },
            { user: "erin", vote: "up", bot: true },
            { user: "Reviewer", vote: "up" },
          ],
        },
        // Another review's comment (different commit) and a wrong path don't count.
        {
          body: "**#2 · minor**: Slow",
          path: "src/b.ts",
          commitId: "fff0000",
          reactions: [{ user: "bob", vote: "down" }],
        },
        {
          body: "**#2 · minor**: Slow",
          path: "src/other.ts",
          reactions: [{ user: "bob", vote: "down" }],
        },
        // No such finding.
        { body: "**#7 · nit**: x", path: "src/a.ts", reactions: [{ user: "bob", vote: "up" }] },
      ],
      findings,
      { sha: "abc1234def", selfLogins: ["reviewer"] },
    );
    expect(votes).toEqual([
      { user: "forge:bob", id: 1, vote: "up" },
      { user: "forge:carol", id: 1, vote: "down" },
    ]);
  });
});

describe("reviewer settings", () => {
  it("turns buttons and fixes on by default", () => {
    const reviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    expect(reviewer.interactiveButtons).toBe(true);
    expect(reviewer.fixInThread).toBe(true);
    const off = parseSlackReviewer({
      id: "r1",
      channelId: "C1",
      interactiveButtons: false,
      fixInThread: false,
    })!;
    expect(off.interactiveButtons).toBe(false);
    expect(off.fixInThread).toBe(false);
  });
});
