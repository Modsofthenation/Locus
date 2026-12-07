/**
 * Settings commands sent by tagging the reviewer in Slack (`reviewerCommands.ts`), end to end
 * through the service: the channel scan, watched and unwatched threads, `autoReview`, saving
 * through the Config save path into a real `JsonStore`, the change log and `undo`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseSlackReviewer,
  parseSlackReviewers,
  type AiProvider,
  type GitForgeAccount,
  type LocusConfig,
  type SlackMessage,
  type SlackReviewer,
} from "@locus/shared";
import type { ChatEvent, CompleteRequest } from "@locus/providers";
import { JsonStore } from "../core/store.js";
import { lockedReviewerFields } from "./reviewerCommands.js";
import { runSlackReviewerHealth } from "./reviewerHealth.js";
import {
  SlackReviewerService,
  type SlackReviewerForge,
  type SlackReviewerSlack,
} from "./slackReviewer.js";

const PATCH = ["@@ -1,3 +1,4 @@", " a", "-b", "+B", "+C", " d"].join("\n");
const URL = "https://github.com/acme/api/pull/7";
const ALICE = "UALICE001";
const BOB = "UBOB00001";

const provider = {
  id: "anthropic",
  name: "Anthropic",
  kind: "anthropic",
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-test",
  models: ["m1"],
  defaultModel: "m1",
  enabled: true,
  extraHeaders: {},
} as unknown as AiProvider;

const forgeAccount: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  token: "ghp_test",
  apiBaseUrl: "https://api.github.com",
};

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Harness {
  service: SlackReviewerService;
  store: JsonStore;
  history: SlackMessage[];
  replies: SlackMessage[];
  posts: Array<{ text: string; threadTs?: string }>;
  requests: CompleteRequest[];
  openPulls: Array<Record<string, unknown>>;
  now: number;
  saved(): Promise<SlackReviewer>;
  tick(): Promise<void>;
}

async function harness(reviewer: Record<string, unknown> = {}): Promise<Harness> {
  const dataDir = await mkdtemp(join(tmpdir(), "slack-commands-"));
  dirs.push(dataDir);
  const store = new JsonStore(dataDir);
  await store.init();
  const config = await store.loadConfig();
  await store.saveConfig({
    ...config,
    providers: [provider],
    forges: [forgeAccount],
    integrations: [{ id: "s", kind: "slack", name: "Slack", botUserId: "UBOT", userId: "UME" }],
    slackReviewers: parseSlackReviewers([
      {
        id: "r1",
        name: "API reviewer",
        channelId: "C1",
        verifyFindings: false,
        cloneRepo: false,
        slackCommands: "requesters",
        ...reviewer,
      },
    ]),
  } as unknown as LocusConfig);
  const h: Harness = {
    service: undefined as unknown as SlackReviewerService,
    store,
    history: [],
    replies: [],
    posts: [],
    requests: [],
    openPulls: [],
    now: Date.UTC(2026, 11, 7, 12, 0),
    saved: async () => (await store.loadConfig()).slackReviewers![0]!,
    tick: async () => {
      await h.service.tick();
      await h.service.idle();
    },
  };
  const slack: SlackReviewerSlack = {
    peekHistory: async (_channel, opts = {}) =>
      h.history.filter((row) => !opts.oldest || Number(row.ts) > Number(opts.oldest)),
    replies: async (channel, ts) =>
      h.replies.filter((row) => row.channelId === channel && row.threadTs === ts),
    post: async (channel, text, threadTs) => {
      h.posts.push({ text, threadTs });
      const message: SlackMessage = {
        ts: `${500 + h.posts.length}.0`,
        channelId: channel,
        text,
        threadTs,
      };
      if (threadTs) h.replies.push(message);
      return message;
    },
    react: async () => ({ ok: true }) as never,
  };
  const forge: SlackReviewerForge = {
    getPull: async (_account, owner, repo, number) =>
      ({
        repoId: "",
        forge: "github",
        number,
        title: "Add B",
        headRef: "feat",
        baseRef: "main",
        headSha: "abc1234def",
        state: "open",
        url: `https://github.com/${owner}/${repo}/pull/${number}`,
        updatedAt: "",
        author: "alice",
        body: "Adds B",
        comments: [],
        commits: [],
        checks: [],
        files: [{ path: "src/a.ts", status: "modified", patch: PATCH }],
      }) as never,
    postReview: async () => undefined as never,
    listPulls: async () => h.openPulls as never,
  };
  const complete = async function* (req: CompleteRequest): AsyncIterable<ChatEvent> {
    h.requests.push(req);
    yield {
      type: "text",
      text: JSON.stringify({
        verdict: "comment",
        summary: "One bug.",
        comments: [{ path: "src/a.ts", line: 2, severity: "major", body: "B is wrong" }],
      }),
    };
    yield { type: "usage", inputTokens: 100, outputTokens: 10 };
  };
  h.service = new SlackReviewerService(store, {
    slack,
    forge,
    complete,
    freshForgeToken: async (account) => account,
    channelPollMs: 0,
    threadPollMs: 0,
    autoReviewPollMs: 0,
    retryDelayMs: 0,
    sleep: async () => undefined,
    osv: async () => ({ advisories: [], checked: false }),
    now: () => h.now,
  });
  // The first look only primes the channel cursor.
  h.history.push(post("100.0", "hello"));
  await h.tick();
  return h;
}

function post(ts: string, text: string, extra: Partial<SlackMessage> = {}): SlackMessage {
  return { ts, channelId: "C1", text, userId: ALICE, userName: "alice", ...extra };
}

describe("settings commands in the channel", () => {
  it("quieter saves through the config, replies with before → after, and undo reverts it", async () => {
    const h = await harness();
    h.history.push(post("101.0", "<@UBOT> quieter please"));
    await h.tick();

    expect(await h.saved()).toMatchObject({
      minSeverity: "major",
      minConfidence: "medium",
      maxComments: 5,
    });
    expect(h.requests).toHaveLength(0);
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]!.threadTs).toBe("101.0");
    expect(h.posts[0]!.text).toContain(`:mute: Quieter (by <@${ALICE}>):`);
    expect(h.posts[0]!.text).toContain("• Severity floor: minor and up → major and up");
    expect(h.posts[0]!.text).toContain("Say `<@UBOT> undo` to revert.");

    const runs = await h.service.runsWithFeedback();
    expect(runs.slackChanges?.r1).toHaveLength(1);
    expect(runs.slackChanges!.r1![0]).toMatchObject({
      command: "quieter",
      userId: ALICE,
      text: "quieter please",
      before: { minSeverity: "minor", minConfidence: "low", maxComments: 8 },
      after: { minSeverity: "major", minConfidence: "medium", maxComments: 5 },
    });
    const mentions = await h.service.mentions("r1");
    expect(mentions[0]).toMatchObject({ outcome: "settings", text: "quieter please" });

    h.history.push(post("102.0", "<@UBOT> undo", { userId: BOB, userName: "bob" }));
    await h.tick();
    expect(await h.saved()).toMatchObject({
      minSeverity: "minor",
      minConfidence: "low",
      maxComments: 8,
    });
    expect(h.posts.at(-1)!.text).toContain(":leftwards_arrow_with_hook: Undone (by <@UBOB00001>):");
    expect(h.posts.at(-1)!.text).toContain(`Reverted \`quieter\` from <@${ALICE}>.`);
    const after = (await h.service.runsWithFeedback()).slackChanges!.r1!;
    expect(after[0]).toMatchObject({ undoneBy: BOB });

    h.history.push(post("103.0", "<@UBOT> undo"));
    await h.tick();
    expect(h.posts.at(-1)!.text).toContain("Nothing to undo");
  });

  it("pause stops posted links from being reviewed until resume", async () => {
    const h = await harness();
    h.history.push(post("101.0", "<@UBOT> pause for 2h"));
    await h.tick();
    expect((await h.saved()).pausedUntil).toBe("2026-12-07T14:00:00.000Z");
    expect(h.posts.at(-1)!.text).toContain(":double_vertical_bar: Paused.");

    h.history.push(post("102.0", `please look ${URL}`));
    await h.tick();
    expect(h.requests).toHaveLength(0);
    expect(h.posts.at(-1)).toMatchObject({ threadTs: "102.0" });
    expect(h.posts.at(-1)!.text).toContain("Reviews are paused until <!date^");
    expect(h.posts.at(-1)!.text).toContain("Say `<@UBOT> resume`");

    // A link to a repo the reviewer doesn't cover stays silent, paused or not.
    const posts = h.posts.length;
    const scoped = await h.store.loadConfig();
    scoped.slackReviewers![0]!.repos = ["acme/web"];
    await h.store.saveConfig(scoped);
    h.history.push(post("103.0", `see ${URL}`));
    await h.tick();
    expect(h.posts).toHaveLength(posts);
    scoped.slackReviewers![0]!.repos = [];
    await h.store.saveConfig(scoped);

    const health = await runSlackReviewerHealth(await h.saved(), {
      config: await h.store.loadConfig(),
      now: () => h.now,
      eventsLive: true,
      channelPollSec: 30,
      forge: {
        getPull: async () => undefined as never,
        postReview: async () => undefined as never,
      },
    });
    expect(health.checks.find((row) => row.id === "paused")).toMatchObject({
      status: "warn",
      detail: expect.stringContaining("Paused until 2026-12-07 14:00 UTC"),
      fix: expect.stringContaining("@Locus resume"),
    });

    h.history.push(post("104.0", "<@UBOT> resume"));
    await h.tick();
    expect("pausedUntil" in (await h.saved())).toBe(false);
    expect(h.posts.at(-1)!.text).toContain(":arrow_forward: Resumed");

    h.history.push(post("105.0", `please look ${URL}`));
    await h.tick();
    expect(h.requests).toHaveLength(1);
  });

  it("a pause runs out on its own", async () => {
    const h = await harness();
    h.history.push(post("101.0", "<@UBOT> pause for 1h"));
    await h.tick();
    h.now += 61 * 60_000;
    h.history.push(post("102.0", URL));
    await h.tick();
    expect(h.requests).toHaveLength(1);
  });

  it("explains a command it can't read and leaves lookalikes to the usual handling", async () => {
    const h = await harness();
    h.history.push(post("101.0", "<@UBOT> skip **"));
    await h.tick();
    expect(h.posts.at(-1)!.text).toContain(":thinking_face:");
    expect(h.posts.at(-1)!.text).toContain("would skip every file");

    // Not a command: a question, then a review request with a link next to "skip"-like words.
    h.history.push(post("102.0", "<@UBOT> should we skip tests here?"));
    await h.tick();
    expect(h.posts.at(-1)!.text).toContain(":wave: I review pull requests");
    expect(h.posts.at(-1)!.text).toContain("Tag me with `help`");
    h.history.push(post("103.0", `<@UBOT> review this ${URL}`));
    await h.tick();
    expect(h.requests).toHaveLength(1);
    expect((await h.saved()).ignorePaths).toEqual([]);
  });

  it("only requesters may change settings; anyone may ask for help and settings", async () => {
    const h = await harness({ allowedRequesters: [ALICE] });
    h.history.push(post("101.0", "<@UBOT> louder", { userId: BOB }));
    await h.tick();
    expect((await h.saved()).minSeverity).toBe("minor");
    expect(h.posts).toHaveLength(0);
    expect((await h.service.mentions("r1"))[0]).toMatchObject({ outcome: "not-allowed" });

    h.history.push(post("102.0", "<@UBOT> settings", { userId: BOB }));
    await h.tick();
    expect(h.posts.at(-1)!.text).toContain(":gear: *API reviewer*");
    expect(h.posts.at(-1)!.text).toContain("Reports minor and up at any confidence");

    h.history.push(post("103.0", "<@UBOT> help", { userId: BOB }));
    await h.tick();
    expect(h.posts.at(-1)!.text).toContain("People who can ask for reviews can change settings");

    h.history.push(post("104.0", "<@UBOT> louder"));
    await h.tick();
    expect((await h.saved()).minSeverity).toBe("nit");
  });

  it("with commands off, a command word is an ordinary tag, but help still answers", async () => {
    const h = await harness({ slackCommands: "off" });
    h.history.push(post("101.0", "<@UBOT> quieter"));
    await h.tick();
    expect((await h.saved()).minSeverity).toBe("minor");
    expect(h.posts.at(-1)!.text).toContain(":wave: I review pull requests");
    expect(h.posts.at(-1)!.text).toContain("Tag me with `help` for every command.");
    expect((await h.service.mentions("r1"))[0]).toMatchObject({ outcome: "help" });

    h.history.push(post("102.0", "<@UBOT> help"));
    await h.tick();
    expect(h.posts.at(-1)!.text).toContain(":gear: *What I understand*");
    expect(h.posts.at(-1)!.text).toContain("`re-review`");
    expect(h.posts.at(-1)!.text).toContain("Changing my settings from Slack is switched off");
  });

  it("impact off and on save impactReport, and undo restores it", async () => {
    const h = await harness({ impactReport: { enabled: true, weekday: 5, time: "16:00" } });
    h.history.push(post("101.0", "<@UBOT> impact off"));
    await h.tick();
    expect((await h.saved()).impactReport).toEqual({ enabled: false, weekday: 5, time: "16:00" });
    expect(h.posts.at(-1)!.text).toContain("Weekly impact post: on (Fridays at 16:00) → off");

    h.history.push(post("102.0", "<@UBOT> impact off"));
    await h.tick();
    expect(h.posts.at(-1)!.text).toContain("already off");

    h.history.push(post("103.0", "<@UBOT> undo"));
    await h.tick();
    expect((await h.saved()).impactReport.enabled).toBe(true);
  });
});

describe("settings commands in a watched review thread", () => {
  it("skip edits ignorePaths there and isn't taken for a re-review or a question", async () => {
    const h = await harness({ answerQuestions: true });
    h.history.push(post("101.0", URL));
    await h.tick();
    expect(h.requests).toHaveLength(1);

    h.replies.push(post("601.0", "<@UBOT> skip `docs/**` and *.gen.ts", { threadTs: "101.0" }));
    await h.tick();
    expect(h.requests).toHaveLength(1);
    expect((await h.saved()).ignorePaths).toEqual(["docs/**", "*.gen.ts"]);
    expect(h.posts.at(-1)).toMatchObject({ threadTs: "101.0" });
    expect(h.posts.at(-1)!.text).toContain("• Skipped paths: + `docs/**`, `*.gen.ts` (2 in all)");

    h.replies.push(post("602.0", "<@UBOT> unskip docs/**", { threadTs: "101.0" }));
    await h.tick();
    expect((await h.saved()).ignorePaths).toEqual(["*.gen.ts"]);

    // A question that mentions skipping is still a question.
    h.replies.push(post("603.0", "<@UBOT> should we skip tests here?", { threadTs: "101.0" }));
    await h.tick();
    expect(h.requests).toHaveLength(2);
    expect(h.requests.at(-1)!.messages.at(-1)!.content).toContain("should we skip tests here?");
    expect((await h.saved()).ignorePaths).toEqual(["*.gen.ts"]);
  });

  it("re-review still works in a watched thread while paused", async () => {
    const h = await harness();
    h.history.push(post("101.0", URL));
    await h.tick();
    h.replies.push(post("601.0", "<@UBOT> pause", { threadTs: "101.0" }));
    await h.tick();
    expect((await h.saved()).pausedUntil).toBe("2026-12-21T12:00:00.000Z");
    expect(h.posts.at(-1)!.text).toContain("Paused until someone says `<@UBOT> resume`");
    h.replies.push(post("602.0", "full re-review", { threadTs: "101.0" }));
    await h.tick();
    expect(h.requests).toHaveLength(2);
  });
});

describe("autoReview while paused", () => {
  it("doesn't post new PRs, and doesn't pick them up after resume", async () => {
    const h = await harness({ autoReview: true, repos: ["acme/api"] });
    // The first poll of a repo only remembers what is open.
    await h.tick();
    h.history.push(post("101.0", "<@UBOT> pause for 1h"));
    await h.tick();
    const posts = h.posts.length;
    h.openPulls.push({
      number: 8,
      url: "https://github.com/acme/api/pull/8",
      title: "New thing",
      author: "carol",
      headSha: "fff0000",
      updatedAt: "2026-12-07T12:01:00Z",
    });
    await h.tick();
    expect(h.posts).toHaveLength(posts);
    h.now += 2 * 60 * 60_000;
    await h.tick();
    expect(h.posts).toHaveLength(posts);
    expect(h.requests).toHaveLength(0);

    // One opened after the pause ran out is posted and reviewed as usual.
    h.openPulls.push({
      number: 9,
      url: "https://github.com/acme/api/pull/9",
      title: "Later thing",
      author: "carol",
      headSha: "fff0001",
      updatedAt: "2026-12-07T14:30:00Z",
    });
    await h.tick();
    expect(
      h.posts
        .slice(posts)
        .map((row) => row.text)
        .join("\n"),
    ).toContain("acme/api#9");
    expect(
      h.posts
        .slice(posts)
        .map((row) => row.text)
        .join("\n"),
    ).not.toContain("acme/api#8");
    expect(h.requests).toHaveLength(1);
  });
});

describe("lockedReviewerFields", () => {
  const reviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
  it("honours a reviewer lock in managed policy, only while the policy is active", () => {
    const status = (locked: string[], active = true) =>
      ({ managedPolicy: { active, locked, policy: {} } }) as unknown as Pick<
        LocusConfig,
        "managedPolicy"
      >;
    expect(lockedReviewerFields(status(["providers"]), ["minSeverity"])).toEqual([]);
    expect(
      lockedReviewerFields(status(["slackReviewers.ignorePaths"]), ["ignorePaths", "maxComments"]),
    ).toEqual(["ignorePaths"]);
    expect(lockedReviewerFields(status(["slackReviewers"]), ["pausedUntil"])).toEqual([
      "pausedUntil",
    ]);
    expect(lockedReviewerFields(status(["slackReviewers"], false), ["pausedUntil"])).toEqual([]);
    expect(reviewer.slackCommands).toBe("off");
  });
});
