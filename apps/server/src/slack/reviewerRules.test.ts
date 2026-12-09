import { describe, expect, it, vi } from "vitest";
import {
  parsePullUrl,
  parseSlackReviewer,
  slackReviewPullKey,
  SLACK_RULE_SECTION_HEADING,
  type AiProvider,
  type LocusConfig,
  type SlackMessage,
  type SlackPriorFinding,
  type SlackReviewer,
} from "@locus/shared";
import {
  addRuleSuggestion,
  confirmedRuleEvidence,
  dismissRuleSuggestion,
  handleRuleCommand,
  maybeSuggestRules,
  noteResolvedRuleEvidence,
  reviewerRuleSuggestions,
} from "./reviewerRules.js";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import type { ReviewerState, StateFile } from "./reviewerState.js";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const DAY = 24 * 60 * 60_000;

const provider: AiProvider = {
  id: "anthropic",
  name: "Anthropic",
  kind: "anthropic" as AiProvider["kind"],
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-test",
  models: ["claude-opus-5-5"],
  defaultModel: "claude-opus-5-5",
  enabled: true,
  extraHeaders: {},
};

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({
    id: "r1",
    channelId: "C1",
    providerId: "anthropic",
    slackCommands: "requesters",
    ruleSuggestions: { enabled: true, minOccurrences: 3 },
    ...over,
  })!;
}

const finding = (body: string, path = "src/a.ts"): SlackPriorFinding => ({
  path,
  line: 3,
  severity: "major",
  category: "bug",
  body,
});

const BODIES = [
  "The fetch call has no timeout, so a slow upstream hangs the worker.",
  "This fetch has no timeout and can hang the request forever.",
  "HTTP fetch without a timeout hangs when the upstream is slow.",
];

function harness(opts: { reply?: string; files?: Record<string, string> } = {}) {
  const state: StateFile = { reviewers: { r1: { channelId: "C1", reviewed: {} } } };
  const posts: Array<{ thread?: string; text: string }> = [];
  const commits: Array<{ path: string; content: string; branch: string; expectNew?: boolean }> = [];
  const pulls: Array<{ title: string; body: string; head: string }> = [];
  const config = {
    providers: [provider],
    integrations: [],
    slackReviewers: [reviewer()],
  } as unknown as LocusConfig;
  const complete = vi.fn(async function* () {
    yield {
      type: "text",
      text:
        opts.reply ??
        '{"kind":"review-md","title":"Fetch needs a timeout","rule":"Give every fetch a timeout, so a slow upstream can\'t hang the worker."}',
    };
    yield { type: "usage", inputTokens: 100, outputTokens: 40 };
  });
  const ctx = {
    store: { loadConfig: async () => config, dataDir: "/tmp/x" },
    deps: {},
    now: () => NOW,
    complete,
    loadState: async () => state,
    saveState: async () => undefined,
    noteSlackError: () => false,
    postToChannel: async (_r: SlackReviewer, text: string) => {
      posts.push({ text });
      return "111.000";
    },
    postInThread: async (_r: SlackReviewer, thread: string, text: string) => {
      posts.push({ thread, text });
      return "222.000";
    },
    forgeAccount: async () => ({ id: "gh", kind: "github" }),
    forge: {
      listBranches: async () => ({ defaultBranch: "main", branches: ["main"] }),
      readFile: async (_a: unknown, _o: string, _n: string, path: string) => opts.files?.[path],
      commitFileToNewBranch: async (
        _a: unknown,
        _o: string,
        _n: string,
        input: { path: string; content: string; branch: string; expectNew?: boolean },
      ) => {
        commits.push(input);
      },
      createPull: async (
        _a: unknown,
        _o: string,
        _n: string,
        input: { title: string; body: string; head: string },
      ) => {
        pulls.push(input);
        return { url: "https://github.com/acme/api/pull/99", number: 99 };
      },
    },
  } as unknown as SlackReviewerContext;
  const rs = state.reviewers.r1 as ReviewerState;
  return { ctx, rs, posts, commits, pulls, complete };
}

function seed(rs: ReviewerState) {
  BODIES.forEach((body, i) => {
    const pr = parsePullUrl(`https://github.com/acme/api/pull/${i + 1}`)!;
    noteResolvedRuleEvidence(
      rs,
      reviewer(),
      pr,
      [finding(body, `src/svc${i}.ts`)],
      new Date(NOW - (5 - i) * DAY).toISOString(),
      NOW,
    );
  });
}

describe("rule evidence", () => {
  it("notes fixed findings only when rule suggestions are on", () => {
    const { rs } = harness();
    const pr = parsePullUrl("https://github.com/acme/api/pull/1")!;
    noteResolvedRuleEvidence(
      rs,
      reviewer({ ruleSuggestions: false }),
      pr,
      [finding(BODIES[0]!)],
      new Date(NOW).toISOString(),
      NOW,
    );
    expect(rs.ruleSuggestions).toBeUndefined();
    noteResolvedRuleEvidence(
      rs,
      reviewer(),
      pr,
      [finding(BODIES[0]!)],
      new Date(NOW).toISOString(),
      NOW,
    );
    expect(rs.ruleSuggestions?.evidence).toEqual([
      expect.objectContaining({ repo: "github.com/acme/api", pr: "acme/api#1", how: "fixed" }),
    ]);
  });

  it("reads upvoted, undismissed findings and remembered fixes", () => {
    const { rs } = harness();
    const pr = parsePullUrl("https://github.com/acme/api/pull/7")!;
    rs.reviewed[slackReviewPullKey(pr)] = {
      sha: "abc",
      at: new Date(NOW).toISOString(),
      outcome: "commented",
      findings: [
        finding("Good one here for sure."),
        finding("Voted down here too."),
        finding("Dismissed but liked."),
      ],
      dismissed: [finding("Dismissed but liked.")],
      feedback: { sha: "abc", votes: { "1:U1": "up", "2:U1": "up", "2:U2": "down", "3:U1": "up" } },
    };
    rs.repoFixes = {
      "github.com/acme/api": [
        {
          path: "b.ts",
          severity: "minor",
          body: "Fixed thing.",
          pr: "acme/api#3",
          at: new Date(NOW).toISOString(),
        },
      ],
    };
    const rows = confirmedRuleEvidence(rs);
    expect(rows.map((row) => [row.pr, row.body, row.how])).toEqual([
      ["acme/api#7", "Good one here for sure.", "upvoted"],
      ["acme/api#3", "Fixed thing.", "fixed"],
    ]);
  });
});

describe("maybeSuggestRules", () => {
  it("drafts one rule per recurring cluster, posts it, and runs once a day", async () => {
    const { ctx, rs, posts, complete } = harness();
    seed(rs);
    const added = await maybeSuggestRules(ctx, reviewer());
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      id: "r1",
      kind: "review-md",
      status: "pending",
      prs: 3,
      postTs: "111.000",
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(posts[0]!.text).toContain("Rule suggestion r1");
    // Same day: nothing runs. Forced: the cluster was proposed, so nothing new.
    expect(await maybeSuggestRules(ctx, reviewer())).toEqual([]);
    expect(await maybeSuggestRules(ctx, reviewer(), { force: true })).toEqual([]);
    expect(complete).toHaveBeenCalledTimes(1);
    const listed = await reviewerRuleSuggestions(ctx, reviewer());
    expect(listed).toMatchObject({ enabled: true, evidence: 3 });
    expect(listed.suggestions.map((row) => row.id)).toEqual(["r1"]);
  });

  it("drops an unusable draft and posts nothing without postInChannel", async () => {
    const bad = harness({ reply: "I can't." });
    seed(bad.rs);
    expect(await maybeSuggestRules(bad.ctx, reviewer())).toEqual([]);
    const quiet = harness();
    seed(quiet.rs);
    const r = reviewer({ ruleSuggestions: { enabled: true, postInChannel: false } });
    expect(await maybeSuggestRules(quiet.ctx, r)).toHaveLength(1);
    expect(quiet.posts).toEqual([]);
  });

  it("does nothing when off", async () => {
    const { ctx, rs, complete } = harness();
    seed(rs);
    expect(await maybeSuggestRules(ctx, reviewer({ ruleSuggestions: false }))).toEqual([]);
    expect(complete).not.toHaveBeenCalled();
  });
});

describe("adding and dismissing", () => {
  it("opens a PR adding the bullet to REVIEW.md and refuses a second add", async () => {
    const { ctx, rs, commits, pulls, posts } = harness({ files: { "REVIEW.md": "# Guide\n" } });
    seed(rs);
    await maybeSuggestRules(ctx, reviewer());
    const added = await addRuleSuggestion(ctx, reviewer(), "r1", "settings", { announce: true });
    expect(added).toMatchObject({
      status: "added",
      decidedBy: "settings",
      pull: { number: 99, branch: "locus/review-rule-fetch-needs-a-timeout" },
    });
    expect(commits[0]!.path).toBe("REVIEW.md");
    expect(commits[0]!.content).toContain(SLACK_RULE_SECTION_HEADING);
    expect(commits[0]!.content).toContain("- Give every fetch a timeout");
    expect(commits[0]!.expectNew).toBe(false);
    expect(pulls[0]!.title).toBe("Add review rule: Fetch needs a timeout");
    expect(posts.at(-1)).toMatchObject({ thread: "111.000" });
    await expect(addRuleSuggestion(ctx, reviewer(), "r1", "settings")).rejects.toThrow(
      /already added/,
    );
    await expect(dismissRuleSuggestion(ctx, "r1", "r1", "settings")).rejects.toThrow(
      /already added/,
    );
    await expect(addRuleSuggestion(ctx, reviewer(), "r9", "settings")).rejects.toThrow(
      /No rule suggestion r9/,
    );
  });

  it("writes a Semgrep draft to its own file", async () => {
    const { ctx, rs, commits } = harness({
      reply:
        '{"kind":"semgrep","title":"Fetch needs a timeout","rule":"Give fetch a timeout.","semgrep":{"languages":["typescript"],"pattern":"fetch($U)","message":"no timeout","severity":"WARNING"}}',
    });
    seed(rs);
    await maybeSuggestRules(ctx, reviewer());
    await addRuleSuggestion(ctx, reviewer(), "r1", "U1");
    expect(commits[0]).toMatchObject({
      path: ".semgrep/locus-fetch-needs-a-timeout.yml",
      expectNew: true,
    });
    expect(commits[0]!.content).toContain('pattern: "fetch($U)"');
  });
});

describe("handleRuleCommand", () => {
  const msg = (text: string, userId = "U0123ABCD"): SlackMessage =>
    ({ ts: "5.0", text, userId }) as SlackMessage;

  it("adds from the suggestion's thread and dismisses by id", async () => {
    const { ctx, rs, posts, pulls } = harness();
    seed(rs);
    await maybeSuggestRules(ctx, reviewer());
    const r = reviewer({ allowedRequesters: ["U0123ABCD"] });
    expect(
      await handleRuleCommand(ctx, r, rs, {
        message: msg("<@UBOT> add it"),
        replyTs: "111.000",
        threadTs: "111.000",
        mentionIds: ["UBOT"],
      }),
    ).toBe(true);
    expect(pulls).toHaveLength(1);
    expect(posts.at(-1)!.text).toContain("Opened <https://github.com/acme/api/pull/99|PR #99>");
    expect(
      await handleRuleCommand(ctx, r, rs, {
        message: msg("<@UBOT> dismiss rule r1"),
        replyTs: "9.0",
        mentionIds: ["UBOT"],
      }),
    ).toBe(true);
    expect(posts.at(-1)!.text).toContain("Couldn't dismiss rule r1");
  });

  it("refuses people who may not ask and ignores other messages", async () => {
    const { ctx, rs, posts } = harness();
    seed(rs);
    await maybeSuggestRules(ctx, reviewer());
    const r = reviewer({ allowedRequesters: ["U0123ABCD"] });
    expect(
      await handleRuleCommand(ctx, r, rs, {
        message: msg("<@UBOT> add rule r1", "U0999ZZZZ"),
        replyTs: "9.0",
        mentionIds: ["UBOT"],
      }),
    ).toBe(true);
    expect(posts.at(-1)!.text).toContain("Only people who may ask");
    expect(
      await handleRuleCommand(ctx, r, rs, {
        message: msg("<@UBOT> quieter"),
        replyTs: "9.0",
        mentionIds: ["UBOT"],
      }),
    ).toBe(false);
    expect(
      await handleRuleCommand(ctx, reviewer({ ruleSuggestions: false }), rs, {
        message: msg("<@UBOT> add rule r1"),
        replyTs: "9.0",
        mentionIds: ["UBOT"],
      }),
    ).toBe(false);
    expect(
      await handleRuleCommand(ctx, r, rs, {
        message: msg("<@UBOT> add rule r7"),
        replyTs: "9.0",
        mentionIds: ["UBOT"],
      }),
    ).toBe(true);
    expect(posts.at(-1)!.text).toContain("no rule suggestion r7");
  });
});
