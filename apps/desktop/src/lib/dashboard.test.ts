import { describe, expect, it } from "vitest";
import type { AgentSession, Automation, AutomationRun, SlackReviewRun } from "@locus/shared";
import {
  activeAgents,
  automationActivity,
  dedupeRecent,
  nextScheduledRuns,
  recentIdentity,
  recentSessions,
  reviewSessions,
  slackReviewActivity,
} from "./dashboard";

function session(over: Partial<AgentSession>): AgentSession {
  return {
    id: "s",
    title: "t",
    status: "idle",
    messages: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  } as AgentSession;
}

describe("dashboard", () => {
  const sessions = [
    session({ id: "a", status: "running", updatedAt: "2026-01-01T00:01:00.000Z" }),
    session({
      id: "b",
      status: "provisioning",
      updatedAt: "2026-01-01T00:05:00.000Z",
      subagents: [
        { id: "x", task: "t", status: "running" },
        { id: "y", task: "t", status: "done" },
      ],
    }),
    session({ id: "r1", kind: "review", status: "idle", updatedAt: "2026-01-01T00:09:00.000Z" }),
    session({ id: "r2", kind: "review", status: "running" }),
    session({ id: "c", status: "idle", updatedAt: "2026-01-01T00:08:00.000Z" }),
    session({ id: "d", status: "draft" }),
    session({ id: "z", status: "running", archived: true }),
  ];

  it("lists working non-review agents newest first with running subagents", () => {
    expect(activeAgents(sessions).map((row) => [row.session.id, row.subagents])).toEqual([
      ["b", 1],
      ["a", 0],
    ]);
  });

  it("puts running review chats first", () => {
    expect(reviewSessions(sessions).map((row) => row.id)).toEqual(["r2", "r1"]);
  });

  it("lists recent idle chats without drafts or archived", () => {
    expect(recentSessions(sessions).map((row) => row.id)).toEqual(["r1", "c"]);
  });

  it("keys Recent rows by project, board, or workspace name, and plain chats by id", () => {
    expect(recentIdentity(session({ id: "p1", kind: "project", projectId: "billing" }))).toBe(
      "project:billing",
    );
    expect(recentIdentity(session({ id: "b1", kind: "board", boardId: "retro" }))).toBe(
      "board:retro",
    );
    expect(recentIdentity(session({ id: "i1", kind: "ide", title: "Notes" }))).toBe(
      "ide:name:notes",
    );
    expect(recentIdentity(session({ id: "c1", title: "Notes" }))).toBe("agent:c1");
  });

  it("drops repeat Recent rows for the same project, keeping the newest", () => {
    const rows = [
      session({ id: "new", kind: "project", projectId: "billing" }),
      session({ id: "old", kind: "project", projectId: "billing" }),
      session({ id: "chat-a", title: "Billing" }),
      session({ id: "chat-b", title: "Billing" }),
    ];
    expect(dedupeRecent(rows).map((row) => row.id)).toEqual(["new", "chat-a", "chat-b"]);
    expect(
      recentSessions([
        session({ id: "p1", kind: "project", projectId: "x", updatedAt: "2026-01-01T00:10:00Z" }),
        session({ id: "p2", kind: "project", projectId: "x", updatedAt: "2026-01-01T00:11:00Z" }),
      ]).map((row) => row.id),
    ).toEqual(["p2"]);
  });

  it("splits job runs into live and recent with names", () => {
    const automations = [
      { id: "j1", name: "Nightly", enabled: true, nextRunAt: "2026-01-02T00:00:00.000Z" },
      { id: "j2", name: "Hourly", enabled: true, nextRunAt: "2026-01-01T01:00:00.000Z" },
      { id: "j3", name: "Off", enabled: false, nextRunAt: "2025-01-01T00:00:00.000Z" },
    ] as Automation[];
    const runs = [
      { id: "1", automationId: "j1", status: "succeeded", startedAt: "2026-01-01T00:00:00.000Z" },
      { id: "2", automationId: "j2", status: "running", startedAt: "2026-01-01T00:02:00.000Z" },
      { id: "3", automationId: "gone", status: "failed", startedAt: "2026-01-01T00:03:00.000Z" },
    ] as AutomationRun[];
    const { live, recent } = automationActivity(automations, runs);
    expect(live.map((row) => row.name)).toEqual(["Hourly"]);
    expect(recent.map((row) => [row.run.id, row.name])).toEqual([
      ["3", "Job"],
      ["1", "Nightly"],
    ]);
    expect(nextScheduledRuns(automations)[0]?.id).toBe("j2");
  });

  it("drops dry-run Slack reviews from recent", () => {
    const runs = [
      { reviewerId: "r", pr: "a#1", url: "u1", outcome: "approved", at: "2026-01-01T00:00:00Z" },
      {
        reviewerId: "r",
        pr: "a#2",
        url: "u2",
        outcome: "commented",
        at: "2026-01-01T00:05:00Z",
        dryRun: true,
      },
    ] as SlackReviewRun[];
    expect(slackReviewActivity(runs, []).recent.map((row) => row.pr)).toEqual(["a#1"]);
  });
});
