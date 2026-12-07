import { describe, expect, it } from "vitest";
import { newSlackReviewer, parseSlackReviewer, type SlackReviewer } from "./slackReviewer.js";
import {
  parseSlackReviewerPausedUntil,
  slackReviewerPausedUntil,
  SLACK_REVIEWER_PAUSE_MAX_MS,
} from "./slackReviewerCommandConfig.js";
import {
  addSlackReviewerSettingsChange,
  applySlackReviewerCommandPatch,
  checkSlackReviewerGlob,
  formatSlackReviewerChangeReply,
  formatSlackReviewerCommandHelp,
  formatSlackReviewerSettings,
  parseSlackReviewerCommand,
  planSlackReviewerCommand,
  slackReviewerCommandAllowed,
  slackReviewerNoiseStep,
  SLACK_REVIEWER_CHANGES_MAX,
  type SlackReviewerCommandParse,
  type SlackReviewerSettingsChange,
} from "./slackReviewerCommands.js";

/** Monday 7 December 2026, 12:00 UTC. */
const NOW = Date.UTC(2026, 11, 7, 12, 0);
const BOT = "UBOT";
const opts = { now: NOW, utcOffsetMinutes: 0 };

function parse(text: string, o: { now?: number; utcOffsetMinutes?: number } = {}) {
  return parseSlackReviewerCommand(text, [BOT], { ...opts, ...o });
}

function command(text: string) {
  const parsed = parse(text);
  if (!parsed?.ok) throw new Error(`not a command: ${text} → ${JSON.stringify(parsed)}`);
  return parsed.command;
}

function pauseUntil(text: string, o: { now?: number; utcOffsetMinutes?: number } = {}) {
  const parsed = parse(`<@${BOT}> pause ${text}`, o) as SlackReviewerCommandParse | undefined;
  if (!parsed?.ok || parsed.command.name !== "pause") {
    throw new Error(`not a pause: ${text} → ${JSON.stringify(parsed)}`);
  }
  return parsed.command.until;
}

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({ id: "r", name: "API reviewer", channelId: "C1", ...over })!;
}

describe("parseSlackReviewerCommand", () => {
  it("reads each command word after a leading mention, in any case", () => {
    expect(command(`<@${BOT}> help`)).toEqual({ name: "help" });
    expect(command(`<@${BOT}|locus> HELP`)).toEqual({ name: "help" });
    expect(command(`  <@${BOT}>: Settings`)).toEqual({ name: "settings" });
    expect(command(`<@${BOT}> status?`)).toEqual({ name: "settings" });
    expect(command(`<@${BOT}>, quieter please`)).toEqual({ name: "quieter" });
    expect(command(`<@${BOT}> less noise`)).toEqual({ name: "quieter" });
    expect(command(`<@${BOT}> Louder!`)).toEqual({ name: "louder" });
    expect(command(`<@${BOT}> resume, thanks`)).toEqual({ name: "resume" });
    expect(command(`<@${BOT}> unpause`)).toEqual({ name: "resume" });
    expect(command(`<@${BOT}> undo.`)).toEqual({ name: "undo" });
    expect(command(`<@${BOT}> revert`)).toEqual({ name: "undo" });
  });

  it("needs the reviewer's own mention first", () => {
    expect(parse("help")).toBeUndefined();
    expect(parse(`hey <@${BOT}> quieter`)).toBeUndefined();
    expect(parse(`<@UOTHER> quieter`)).toBeUndefined();
    expect(parse(`<@UOTHER> <@${BOT}> quieter`)).toBeUndefined();
    expect(parseSlackReviewerCommand(`<@${BOT}> quieter`, [], opts)).toBeUndefined();
    expect(parse(undefined as unknown as string)).toBeUndefined();
  });

  it("leaves questions and review requests alone", () => {
    for (const text of [
      `<@${BOT}> should we skip tests here?`,
      `<@${BOT}> skip tests here?`,
      `<@${BOT}> can you skip docs/**?`,
      `<@${BOT}> review this please`,
      `<@${BOT}> https://github.com/acme/api/pull/1`,
      `<@${BOT}> help me understand #2`,
      `<@${BOT}> status of this PR`,
      `<@${BOT}> quieter than before?`,
      `<@${BOT}> pause the review`,
      `<@${BOT}> pause?`,
      `<@${BOT}> skip this one`,
      `<@${BOT}> skip this PR.`,
      `<@${BOT}> skip https://github.com/acme/api/pull/1`,
      `<@${BOT}> undo the dismissal of #2`,
      `<@${BOT}> why is #1 a major`,
      `<@${BOT}> skipping docs/** is fine`,
      `<@${BOT}> include nits`,
    ]) {
      expect(parse(text), text).toBeUndefined();
    }
  });

  it("reads skip and unskip globs, unwrapping Slack markup", () => {
    expect(command(`<@${BOT}> skip docs/**`)).toEqual({ name: "skip", globs: ["docs/**"] });
    expect(command(`<@${BOT}> Skip \`*.snap\` and ./fixtures/**, docs/**`)).toEqual({
      name: "skip",
      globs: ["*.snap", "fixtures/**", "docs/**"],
    });
    // Slack links a bare file name.
    expect(command(`<@${BOT}> skip <http://CHANGELOG.md|CHANGELOG.md>`)).toEqual({
      name: "skip",
      globs: ["CHANGELOG.md"],
    });
    expect(command(`<@${BOT}> unskip docs/** docs/**`)).toEqual({
      name: "unskip",
      globs: ["docs/**"],
    });
  });

  it("explains globs it can't take", () => {
    const bad = (text: string) => {
      const parsed = parse(`<@${BOT}> ${text}`);
      expect(parsed?.ok, text).toBe(false);
      return parsed && !parsed.ok ? parsed.error : "";
    };
    expect(bad("skip **")).toMatch(/every file/);
    expect(bad("skip **/*")).toMatch(/every file/);
    expect(bad("skip /etc/**")).toMatch(/relative to the repo root/);
    expect(bad("skip ../x/*.ts")).toMatch(/`\.\.`/);
    expect(bad("skip src/{a,b}/*.ts")).toMatch(/characters/);
    expect(bad("skip a/* b/* c/* d/* e/* f/*")).toMatch(/At most 5/);
    expect(bad(`skip ${"a".repeat(201)}.ts`)).toMatch(/longer than 200/);
    expect(bad("skip")).toMatch(/Say which paths/);
  });

  it("checks globs on their own", () => {
    expect(checkSlackReviewerGlob("./src/gen/**")).toBe("src/gen/**");
    expect(checkSlackReviewerGlob("*")).toMatch(/^!/);
    expect(checkSlackReviewerGlob("*.md")).toBe("*.md");
  });
});

describe("impact on / off", () => {
  it("reads the switch, with or without post / report / weekly", () => {
    expect(command(`<@${BOT}> impact on`)).toEqual({ name: "impact", enabled: true });
    expect(command(`<@${BOT}> impact off`)).toEqual({ name: "impact", enabled: false });
    expect(command(`<@${BOT}> Impact post OFF please`)).toEqual({ name: "impact", enabled: false });
    expect(command(`<@${BOT}> weekly impact report: on`)).toEqual({
      name: "impact",
      enabled: true,
    });
    expect(command(`<@${BOT}> impact disable`)).toEqual({ name: "impact", enabled: false });
  });

  it("explains a bare impact and leaves other words alone", () => {
    expect(parse(`<@${BOT}> impact`)).toMatchObject({ ok: false, name: "impact" });
    expect(parse(`<@${BOT}> impact of this PR on billing`)).toBeUndefined();
    expect(parse(`<@${BOT}> impact off?`)).toBeUndefined();
    expect(parse(`<@${BOT}> weekly sync`)).toBeUndefined();
  });

  it("plans a change that keeps the schedule, and says when nothing changes", () => {
    const r = reviewer({ impactReport: { enabled: true, weekday: 2, time: "10:30" } });
    const off = planSlackReviewerCommand(r, { name: "impact", enabled: false }, { now: NOW });
    expect(off).toMatchObject({
      kind: "change",
      before: { impactReport: { enabled: true, weekday: 2, time: "10:30" } },
      after: { impactReport: { enabled: false, weekday: 2, time: "10:30" } },
    });
    const same = planSlackReviewerCommand(r, { name: "impact", enabled: true }, { now: NOW });
    expect(same).toEqual({
      kind: "reply",
      text: ":bar_chart: The weekly impact post is already on (Tuesdays at 10:30).",
    });
    if (off.kind !== "change") throw new Error("expected a change");
    const text = formatSlackReviewerChangeReply({
      command: "impact",
      before: off.before,
      after: off.after,
      userId: "UAAAA0001",
    });
    expect(text).toContain(":bar_chart: Weekly impact post off (by <@UAAAA0001>):");
    expect(text).toContain("• Weekly impact post: on (Tuesdays at 10:30) → off");
    expect(text).toContain("undo");
  });

  it("undo turns it back on", () => {
    const r = reviewer({ impactReport: { enabled: false, weekday: 5, time: "16:00" } });
    const log: SlackReviewerSettingsChange[] = [
      {
        id: "c1",
        at: new Date(NOW).toISOString(),
        command: "impact",
        text: "impact off",
        channelId: "C1",
        ts: "1.0",
        before: { impactReport: { enabled: true, weekday: 5, time: "16:00" } },
        after: { impactReport: { enabled: false, weekday: 5, time: "16:00" } },
      },
    ];
    const plan = planSlackReviewerCommand(r, { name: "undo" }, { now: NOW, log });
    expect(plan).toMatchObject({
      kind: "undo",
      after: { impactReport: { enabled: true, weekday: 5, time: "16:00" } },
    });
    if (plan.kind !== "undo") throw new Error("expected undo");
    expect(applySlackReviewerCommandPatch(r, plan.after).impactReport.enabled).toBe(true);
  });
});

describe("pause times", () => {
  it("a bare pause, or until resumed, runs to the cap", () => {
    for (const text of [`<@${BOT}> pause`, `<@${BOT}> pause until resume`, `<@${BOT}> snooze`]) {
      expect(command(text)).toEqual({
        name: "pause",
        until: new Date(NOW + SLACK_REVIEWER_PAUSE_MAX_MS).toISOString(),
        open: true,
      });
    }
  });

  it("reads durations", () => {
    expect(pauseUntil("for 2h")).toBe("2026-12-07T14:00:00.000Z");
    expect(pauseUntil("2 hours")).toBe("2026-12-07T14:00:00.000Z");
    expect(pauseUntil("for 1h30m")).toBe("2026-12-07T13:30:00.000Z");
    expect(pauseUntil("for an hour")).toBe("2026-12-07T13:00:00.000Z");
    expect(pauseUntil("for half an hour")).toBe("2026-12-07T12:30:00.000Z");
    expect(pauseUntil("for 3 days")).toBe("2026-12-10T12:00:00.000Z");
    expect(pauseUntil("for 1 week")).toBe("2026-12-14T12:00:00.000Z");
    expect(pauseUntil("reviews for 45 mins")).toBe("2026-12-07T12:45:00.000Z");
  });

  it("reads days and dates at 09:00 local, and times of day", () => {
    // Monday noon: "till Monday" is next week's.
    expect(pauseUntil("till Monday")).toBe("2026-12-14T09:00:00.000Z");
    expect(pauseUntil("until wed")).toBe("2026-12-09T09:00:00.000Z");
    expect(pauseUntil("until next friday 2pm")).toBe("2026-12-11T14:00:00.000Z");
    expect(pauseUntil("until tomorrow")).toBe("2026-12-08T09:00:00.000Z");
    expect(pauseUntil("till tomorrow at 10:30")).toBe("2026-12-08T10:30:00.000Z");
    expect(pauseUntil("until 3pm")).toBe("2026-12-07T15:00:00.000Z");
    // Already past today: the next one.
    expect(pauseUntil("until 9am")).toBe("2026-12-08T09:00:00.000Z");
    expect(pauseUntil("until 2026-12-10")).toBe("2026-12-10T09:00:00.000Z");
    expect(pauseUntil("until 2026-12-10 17:00")).toBe("2026-12-10T17:00:00.000Z");
    expect(pauseUntil("until 2026-12-10T17:00")).toBe("2026-12-10T17:00:00.000Z");
    expect(pauseUntil("until Dec 12")).toBe("2026-12-12T09:00:00.000Z");
    expect(pauseUntil("until 12th December 1pm")).toBe("2026-12-12T13:00:00.000Z");
  });

  it("reads local time with the given offset", () => {
    // 12:00 UTC is 13:00 in UTC+1; "until 3pm" there is 14:00 UTC.
    expect(pauseUntil("until 3pm", { utcOffsetMinutes: 60 })).toBe("2026-12-07T14:00:00.000Z");
    expect(pauseUntil("till tomorrow", { utcOffsetMinutes: -300 })).toBe(
      "2026-12-08T14:00:00.000Z",
    );
  });

  it("refuses past, too far and unreadable times", () => {
    const error = (text: string) => {
      const parsed = parse(`<@${BOT}> ${text}`);
      expect(parsed?.ok, text).toBe(false);
      return parsed && !parsed.ok ? parsed.error : "";
    };
    expect(error("pause until 2026-12-01")).toMatch(/already passed/);
    expect(error("pause for 3 weeks")).toMatch(/at most 14 days/);
    expect(error("pause until 2027-03-01")).toMatch(/at most 14 days/);
    expect(error("pause for a bit")).toMatch(/couldn't read/);
    expect(error("pause until someday")).toMatch(/couldn't read/);
    expect(error("pause until 2026-02-31")).toMatch(/couldn't read/);
  });
});

describe("slackReviewerCommandAllowed", () => {
  it("is off when commands are off (help still answers), and read-only commands are open otherwise", () => {
    const off = reviewer({ slackCommands: "off" });
    expect(slackReviewerCommandAllowed(off, "help", "UAAAA0001")).toBe("ok");
    expect(slackReviewerCommandAllowed(off, "settings", "UAAAA0001")).toBe("off");
    expect(slackReviewerCommandAllowed(off, "impact", "UAAAA0001")).toBe("off");
    const listed = reviewer({ slackCommands: "requesters", allowedRequesters: ["UAAAA0001"] });
    expect(slackReviewerCommandAllowed(listed, "help", "UAAAA0002")).toBe("ok");
    expect(slackReviewerCommandAllowed(listed, "settings", undefined)).toBe("ok");
    expect(slackReviewerCommandAllowed(listed, "quieter", "UAAAA0002")).toBe("not-allowed");
    expect(slackReviewerCommandAllowed(listed, "quieter", "uaaaa0001")).toBe("ok");
  });

  it("requesters follows allowedRequesters and excludedUsers; everyone lets anyone", () => {
    const open = reviewer({ slackCommands: "requesters", excludedUsers: ["UAAAA0009"] });
    expect(slackReviewerCommandAllowed(open, "pause", "UAAAA0002")).toBe("ok");
    expect(slackReviewerCommandAllowed(open, "pause", "UAAAA0009")).toBe("not-allowed");
    const everyone = reviewer({
      slackCommands: "everyone",
      allowedRequesters: ["UAAAA0001"],
      excludedUsers: ["UAAAA0009"],
    });
    expect(slackReviewerCommandAllowed(everyone, "skip", "UAAAA0009")).toBe("ok");
  });
});

describe("config fields", () => {
  it("defaults saved reviewers to off and new ones to requesters", () => {
    expect(reviewer().slackCommands).toBe("off");
    expect(reviewer({ slackCommands: "nonsense" }).slackCommands).toBe("off");
    expect(reviewer({ slackCommands: "everyone" }).slackCommands).toBe("everyone");
    expect(newSlackReviewer("n").slackCommands).toBe("requesters");
  });

  it("keeps a valid pausedUntil, normalized, and drops anything else", () => {
    expect(reviewer({ pausedUntil: "2026-12-08T09:00:00Z" }).pausedUntil).toBe(
      "2026-12-08T09:00:00.000Z",
    );
    expect("pausedUntil" in reviewer({ pausedUntil: "soon" })).toBe(false);
    expect(parseSlackReviewerPausedUntil(42)).toBeUndefined();
    const paused = reviewer({ pausedUntil: "2026-12-08T09:00:00Z" });
    expect(slackReviewerPausedUntil(paused, NOW)).toBe(Date.parse("2026-12-08T09:00:00Z"));
    expect(slackReviewerPausedUntil(paused, Date.parse("2026-12-09T00:00:00Z"))).toBeUndefined();
  });
});

describe("slackReviewerNoiseStep", () => {
  it("steps the floors and the comment cap together", () => {
    const base = reviewer(); // minor, low, 8
    expect(slackReviewerNoiseStep(base, "quieter")).toEqual({
      minSeverity: "major",
      minConfidence: "medium",
      maxComments: 5,
    });
    expect(slackReviewerNoiseStep(base, "louder")).toEqual({ minSeverity: "nit", maxComments: 12 });
  });

  it("never loosens going quieter or tightens going louder", () => {
    const strict = reviewer({ minSeverity: "minor", minConfidence: "high", maxComments: 2 });
    expect(slackReviewerNoiseStep(strict, "quieter")).toEqual({ minSeverity: "major" });
    const loose = reviewer({ minSeverity: "major", minConfidence: "low", maxComments: 30 });
    expect(slackReviewerNoiseStep(loose, "louder")).toEqual({ minSeverity: "minor" });
  });

  it("stops at the ends", () => {
    const quietest = reviewer({ minSeverity: "blocker", minConfidence: "high", maxComments: 3 });
    expect(slackReviewerNoiseStep(quietest, "quieter")).toEqual({});
    const almost = reviewer({ minSeverity: "blocker", minConfidence: "medium", maxComments: 8 });
    expect(slackReviewerNoiseStep(almost, "quieter")).toEqual({
      minConfidence: "high",
      maxComments: 3,
    });
    const loudest = reviewer({ minSeverity: "nit", minConfidence: "low", maxComments: 20 });
    expect(slackReviewerNoiseStep(loudest, "louder")).toEqual({});
  });
});

describe("planSlackReviewerCommand", () => {
  it("quieter returns before and after of what it changes", () => {
    const plan = planSlackReviewerCommand(reviewer(), { name: "quieter" }, { now: NOW });
    expect(plan).toEqual({
      kind: "change",
      before: { minSeverity: "minor", minConfidence: "low", maxComments: 8 },
      after: { minSeverity: "major", minConfidence: "medium", maxComments: 5 },
    });
    const quiet = reviewer({ minSeverity: "blocker", minConfidence: "high", maxComments: 3 });
    expect(planSlackReviewerCommand(quiet, { name: "quieter" }, { now: NOW })).toMatchObject({
      kind: "reply",
      text: expect.stringContaining("Already as quiet"),
    });
  });

  it("pause and resume set and clear pausedUntil", () => {
    const until = "2026-12-08T09:00:00.000Z";
    const pause = planSlackReviewerCommand(
      reviewer(),
      { name: "pause", until, open: false },
      { now: NOW },
    );
    expect(pause).toEqual({
      kind: "change",
      before: { pausedUntil: null },
      after: { pausedUntil: until },
    });
    const paused = reviewer({ pausedUntil: until });
    expect(planSlackReviewerCommand(paused, { name: "resume" }, { now: NOW })).toEqual({
      kind: "change",
      before: { pausedUntil: until },
      after: { pausedUntil: null },
    });
    expect(
      planSlackReviewerCommand(paused, { name: "pause", until, open: false }, { now: NOW }),
    ).toMatchObject({ kind: "reply", text: expect.stringContaining("Already paused") });
    expect(planSlackReviewerCommand(reviewer(), { name: "resume" }, { now: NOW })).toMatchObject({
      kind: "reply",
      text: expect.stringContaining("Not paused"),
    });
    // An expired pause is no pause.
    expect(
      planSlackReviewerCommand(paused, { name: "resume" }, { now: Date.parse(until) + 1 }),
    ).toMatchObject({ kind: "reply" });
  });

  it("skip adds new globs and notes the rest; unskip removes", () => {
    const base = reviewer({ ignorePaths: ["docs/**"] });
    const plan = planSlackReviewerCommand(
      base,
      { name: "skip", globs: ["docs/**", "*.gen.ts", "*.min.js"] },
      { now: NOW },
    );
    expect(plan).toMatchObject({
      kind: "change",
      before: { ignorePaths: ["docs/**"] },
      after: { ignorePaths: ["docs/**", "*.gen.ts"] },
    });
    expect(plan.kind === "change" && plan.note).toMatch(
      /Already skipped: `docs\/\*\*`.*built in.*\*\.min\.js/,
    );
    expect(
      planSlackReviewerCommand(base, { name: "skip", globs: ["docs/**"] }, { now: NOW }),
    ).toMatchObject({ kind: "reply", text: expect.stringContaining("Nothing to change") });
    expect(
      planSlackReviewerCommand(base, { name: "unskip", globs: ["docs/**", "x/**"] }, { now: NOW }),
    ).toMatchObject({
      kind: "change",
      after: { ignorePaths: [] },
      note: expect.stringContaining("Not in the skipped paths: `x/**`"),
    });
    expect(
      planSlackReviewerCommand(base, { name: "unskip", globs: ["*.min.js"] }, { now: NOW }),
    ).toMatchObject({ kind: "reply", text: expect.stringContaining("Built in") });
  });

  it("caps the skipped paths", () => {
    const full = reviewer({ ignorePaths: Array.from({ length: 100 }, (_, i) => `p${i}/**`) });
    expect(
      planSlackReviewerCommand(full, { name: "skip", globs: ["new/**"] }, { now: NOW }),
    ).toMatchObject({ kind: "reply", text: expect.stringContaining("limit is 100") });
  });

  it("undo reverts the newest change not undone, unless the setting moved since", () => {
    const entry = (id: string, over: Partial<SlackReviewerSettingsChange>) =>
      ({
        id,
        at: "2026-12-07T11:00:00.000Z",
        command: "quieter",
        userId: "UAAAA0001",
        text: "quieter",
        channelId: "C1",
        ts: "1.1",
        before: { minSeverity: "minor" },
        after: { minSeverity: "major" },
        ...over,
      }) as SlackReviewerSettingsChange;
    const log = [
      entry("b", { undoneAt: "2026-12-07T11:30:00.000Z" }),
      entry("a", {
        command: "pause",
        before: { pausedUntil: null },
        after: { pausedUntil: "2026-12-08T09:00:00.000Z" },
      }),
    ];
    const paused = reviewer({ pausedUntil: "2026-12-08T09:00:00.000Z" });
    expect(planSlackReviewerCommand(paused, { name: "undo" }, { now: NOW, log })).toMatchObject({
      kind: "undo",
      entryId: "a",
      before: { pausedUntil: "2026-12-08T09:00:00.000Z" },
      after: { pausedUntil: null },
    });
    // Resumed in Settings since: the pause can't be undone blindly.
    expect(planSlackReviewerCommand(reviewer(), { name: "undo" }, { now: NOW, log })).toMatchObject(
      {
        kind: "reply",
        text: expect.stringContaining("Paused changed again since"),
      },
    );
    expect(planSlackReviewerCommand(reviewer(), { name: "undo" }, { now: NOW })).toMatchObject({
      kind: "reply",
      text: expect.stringContaining("Nothing to undo"),
    });
  });

  it("help and settings only reply", () => {
    const r = reviewer({
      slackCommands: "requesters",
      repos: ["acme/api"],
      ignorePaths: ["docs/**"],
      pausedUntil: "2026-12-08T09:00:00.000Z",
    });
    const help = planSlackReviewerCommand(r, { name: "help" }, { now: NOW, mention: `<@${BOT}>` });
    expect(help.kind === "reply" && help.text).toContain(`<@${BOT}> quieter`);
    const settings = planSlackReviewerCommand(r, { name: "settings" }, { now: NOW });
    expect(settings.kind === "reply" && settings.text).toContain("*API reviewer*");
  });
});

describe("replies", () => {
  it("the change reply says before → after and how to undo", () => {
    const text = formatSlackReviewerChangeReply({
      command: "quieter",
      before: { minSeverity: "minor", minConfidence: "low", maxComments: 8 },
      after: { minSeverity: "major", minConfidence: "medium", maxComments: 5 },
      userId: "UAAAA0001",
      mention: `<@${BOT}>`,
    });
    expect(text).toBe(
      [
        ":mute: Quieter (by <@UAAAA0001>):",
        "• Severity floor: minor and up → major and up",
        "• Confidence floor: any → medium and up",
        "• Comments per review: 8 → 5",
        `_Say \`<@${BOT}> undo\` to revert._`,
      ].join("\n"),
    );
  });

  it("shows path and pause changes", () => {
    const skip = formatSlackReviewerChangeReply({
      command: "skip",
      before: { ignorePaths: ["a/**"] },
      after: { ignorePaths: ["a/**", "b/**"] },
    });
    expect(skip).toContain("• Skipped paths: + `b/**` (2 in all)");
    const pause = formatSlackReviewerChangeReply({
      command: "pause",
      before: { pausedUntil: null },
      after: { pausedUntil: "2026-12-08T09:00:00.000Z" },
    });
    expect(pause).toContain("• Paused: no → until <!date^1796720400^");
    expect(pause).toContain("|2026-12-08 09:00 UTC>");
    const undo = formatSlackReviewerChangeReply({
      command: "undo",
      before: { pausedUntil: "2026-12-08T09:00:00.000Z" },
      after: { pausedUntil: null },
    });
    expect(undo).not.toContain("undo` to revert");
  });

  it("help lists review, thread and settings commands, given what is on", () => {
    const text = formatSlackReviewerCommandHelp(
      reviewer({
        slackCommands: "requesters",
        answerQuestions: true,
        reviewOnPrComment: true,
        impactReport: { enabled: true, weekday: 5, time: "16:00" },
      }),
      "<@UBOT>",
    );
    for (const want of [
      "Post a PR link in this channel",
      "`<@UBOT> review <PR link>`",
      "`@locus review` as a comment on the PR",
      "`re-review`",
      "`retry`",
      "`won't fix #2`",
      "`#2 👍`",
      "`fix #2`",
      "`<@UBOT> why is #1 a major?`",
      "`stop watching`",
      "`settings`",
      "`quieter` / `louder`",
      "`pause`",
      "`skip docs/**`",
      "`impact on` / `impact off`: the weekly impact post (now on, Fridays at 16:00)",
      "`undo`",
    ]) {
      expect(text).toContain(want);
    }
    const lean = formatSlackReviewerCommandHelp(
      reviewer({ slackCommands: "off", dismissInThread: false, fixInThread: false }),
    );
    expect(lean).not.toContain("`won't fix #2`");
    expect(lean).not.toContain("`fix #2`");
    expect(lean).not.toContain("why is #1");
    expect(lean).not.toContain("`quieter`");
    expect(lean).toContain("Changing my settings from Slack is switched off");
    expect(lean).toContain("`re-review`");
  });

  it("help says who can change settings", () => {
    expect(formatSlackReviewerCommandHelp(reviewer({ slackCommands: "requesters" }))).toContain(
      "Anyone in this channel can change settings.",
    );
    expect(
      formatSlackReviewerCommandHelp(
        reviewer({ slackCommands: "requesters", allowedRequesters: ["UAAAA0001"] }),
      ),
    ).toContain("People who can ask for reviews can change settings");
  });

  it("settings summarizes floors, repos, skips, pause and preset", () => {
    const text = formatSlackReviewerSettings(
      reviewer({
        minSeverity: "major",
        minConfidence: "medium",
        maxComments: 5,
        skipCategories: ["style"],
        verifyScope: "serious",
        repos: ["acme/api", "acme/web-*"],
        ignorePaths: ["docs/**"],
      }),
      NOW,
    );
    expect(text).toContain("Reports major and up at medium and up confidence, up to 5 comments");
    expect(text).toContain("Repos: `acme/api`, `acme/web-*`");
    expect(text).toContain("Skips: `docs/**`");
    expect(text).toContain("Not paused");
    expect(text).toContain("Preset: `low-noise`");
    const paused = formatSlackReviewerSettings(
      reviewer({ pausedUntil: "2026-12-08T09:00:00.000Z" }),
      NOW,
    );
    expect(paused).toContain("Paused until <!date^");
    expect(paused).toContain("Repos: any");
  });
});

describe("change log", () => {
  it("keeps the newest first, capped", () => {
    let log: SlackReviewerSettingsChange[] | undefined;
    for (let i = 0; i < SLACK_REVIEWER_CHANGES_MAX + 3; i++) {
      log = addSlackReviewerSettingsChange(log, {
        id: String(i),
        at: "x",
        command: "quieter",
        text: "",
        channelId: "C1",
        ts: String(i),
        before: {},
        after: {},
      });
    }
    expect(log).toHaveLength(SLACK_REVIEWER_CHANGES_MAX);
    expect(log![0]!.id).toBe(String(SLACK_REVIEWER_CHANGES_MAX + 2));
  });

  it("a null pausedUntil in a patch removes the pause", () => {
    const paused = reviewer({ pausedUntil: "2026-12-08T09:00:00.000Z" });
    const next = applySlackReviewerCommandPatch(paused, { pausedUntil: null, maxComments: 3 });
    expect("pausedUntil" in next).toBe(false);
    expect(next.maxComments).toBe(3);
    expect(paused.pausedUntil).toBe("2026-12-08T09:00:00.000Z");
  });
});
