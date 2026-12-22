import { describe, expect, it } from "vitest";
import type { AgentSession, Automation, AutomationRun } from "@locus/shared";
import { inboxDismissalId, needsYouCount } from "./needsYou";
import {
  partitionInbox,
  rowDismissalIds,
  runDismissalId,
  updateDismissedInbox,
  loadDismissedInbox,
  saveDismissedInbox,
  needsYouIn,
  selectNeedsYou,
} from "./needsYouSummary";

function attempt(id: string, over: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    title: "Sample race: fix the receipt",
    status: "idle",
    model: "qwen2.5",
    messages: [
      {
        id: "m",
        role: "assistant",
        content: "",
        createdAt: "2026-01-01T00:00:00.000Z",
        toolCalls: [
          {
            id: "call_0",
            name: "exec",
            arguments: { command: "npm test" },
            startedAt: "2026-01-01T00:00:00.000Z",
            approval: "needed",
          },
        ],
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  } as AgentSession;
}

describe("selectNeedsYou", () => {
  it("keeps dismissals scoped to the original request after refresh and reordering", () => {
    const sessions = [attempt("a"), attempt("b")];
    const brain = { inboxCount: 2, updatedAt: "first" };
    const ids = selectNeedsYou({ sessions, brain }).rows.map(inboxDismissalId);
    saveDismissedInbox(ids);
    const dismissedInbox = loadDismissedInbox();
    saveDismissedInbox([]);
    expect(needsYouCount(sessions, [], brain, dismissedInbox)).toBe(0);
    const next = selectNeedsYou({
      sessions: [attempt("c"), ...sessions.reverse()],
      brain: { inboxCount: 2, updatedAt: "second" },
      dismissedInbox,
    });
    expect([...next.sessionIds]).toEqual(["c"]);
    expect(next.count).toBe(2);
    expect(next.dismissed).toHaveLength(2);
  });

  it("shows a fresh failure for a dismissed job", () => {
    const job = {
      key: "auto:a",
      kind: "automation",
      title: "Build",
      detail: "Failing",
      runId: "one",
    } as const;
    const ids = [inboxDismissalId(job)];
    expect(partitionInbox([job], ids).rows).toHaveLength(0);
    expect(partitionInbox([{ ...job, runId: "two" }], ids).rows).toHaveLength(1);
  });

  it("dismisses each stopped run of a job, and shows the next one", () => {
    const automations = [{ id: "j", name: "E2E", enabled: true }] as Automation[];
    const run = (id: string, day: number, over: Partial<AutomationRun> = {}) =>
      ({
        id,
        automationId: "j",
        status: "needs_you",
        startedAt: `2026-01-0${day}T00:00:00.000Z`,
        ...over,
      }) as AutomationRun;
    const input = { sessions: [], automations, runs: [run("old", 1), run("new", 2)] };
    const hide = input.runs.map((row) => runDismissalId(row.id));
    const ids = updateDismissedInbox(["stale"], input, { hide });
    expect(ids).toEqual(hide);
    const needs = selectNeedsYou({ ...input, dismissedInbox: ids });
    expect(needs.count).toBe(0);
    expect([...needs.dismissedRunIds]).toEqual(["old", "new"]);

    const next = selectNeedsYou({
      ...input,
      runs: [...input.runs, run("next", 3)],
      dismissedInbox: ids,
    });
    expect(next.count).toBe(1);
    expect(next.dismissedRunIds.has("next")).toBe(false);

    const restore = needs.dismissed.flatMap(rowDismissalIds);
    const restored = updateDismissedInbox(ids, input, { restore });
    expect(selectNeedsYou({ ...input, dismissedInbox: restored }).count).toBe(1);
  });

  it("hides a job run when its chat's stop was dismissed", () => {
    const sessions = [attempt("a")];
    const runs = [{ id: "r", automationId: "j", sessionId: "a", status: "needs_you" }];
    const input = { sessions, runs: runs as AutomationRun[] };
    const dismissedInbox = selectNeedsYou(input).rows.map(inboxDismissalId);
    expect(selectNeedsYou({ ...input, dismissedInbox }).dismissedRunIds.has("r")).toBe(true);
  });

  it("counts three attempts waiting on the same call id as three", () => {
    const sessions = [attempt("a"), attempt("b"), attempt("c"), attempt("d", { messages: [] })];
    const needs = selectNeedsYou({ sessions });
    expect(needs.count).toBe(3);
    expect([...needs.sessionIds]).toEqual(["a", "b", "c"]);
    expect(needs.rows.map((row) => row.callId)).toEqual(["call_0", "call_0", "call_0"]);
    expect(needsYouIn(needs, sessions.slice(0, 2))).toBe(2);
  });
});
