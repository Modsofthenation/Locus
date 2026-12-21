import { test, expect } from "vitest";
import { swarmEvents, type AgentSession } from "@locus/shared";
import { anonymousReplay, reviewEvents, raceEvidence, neighbours } from "./swarmReview";
import { nextAssignment, teammates, type Assignment } from "./swarmPlan";
import { sessionStats } from "./agentSwarm";
import { isStalled } from "./swarmAlerts";

function member(id: string) {
  return {
    id,
    projectId: "team",
    surface: "swarm",
    status: "idle",
    messages: [],
  } as unknown as AgentSession;
}
function task(id: number): Assignment {
  return { id, status: "queued", task: "Task", path: "", owner: "", tried: [], after: 0 };
}
test("dispatch observes file reservations, dependency review, concurrency and retry exclusions", () => {
  const members = [member("a"), member("b")];
  const a = { ...task(1), path: "src/a", owner: "a", status: "working" as const };
  const b = { ...task(2), path: "src/a" };
  expect(nextAssignment([a, b], members, 2)).toBeUndefined();
  expect(nextAssignment([a, task(3)], members, 1)).toBeUndefined();
  expect(nextAssignment([a, task(3)], members, 2)?.member.id).toBe("b");
  expect(
    nextAssignment(
      [
        { ...a, status: "review" },
        { ...task(2), after: 1 },
      ],
      members,
      2,
    ),
  ).toBeUndefined();
  expect(
    nextAssignment(
      [
        { ...a, status: "done" },
        { ...b, after: 1, tried: ["a"] },
      ],
      members,
      1,
    )?.member.id,
  ).toBe("b");
  const list = [
    ...members,
    { ...member("c"), compare: { groupId: "x", role: "A" } },
    { ...member("d"), projectId: "x" },
  ];
  expect(teammates(list, "team")).toEqual(members);
});
test("replay deduplicates archived events and export strips identifiers, text and dates", () => {
  const s = member("private");
  const at = new Date().toISOString();
  s.messages = [
    { role: "user", id: "secret", content: "private", createdAt: at },
    {
      role: "assistant",
      id: "m",
      content: "",
      createdAt: at,
      toolCalls: ["exit 1", "exit 1", "exit 0"].map((result, i) => ({
        id: String(i),
        name: "exec",
        startedAt: at,
        finishedAt: at,
        result,
        arguments: { command: "npm test" },
      })),
    },
  ];
  const events = reviewEvents([s], swarmEvents(s));
  expect(events).toHaveLength(7);
  expect(events.filter((e) => e.state === "failed")).toHaveLength(2);
  expect(JSON.stringify(anonymousReplay(events))).not.toMatch(/private|secret|npm|T\d\d:/);
  expect(raceEvidence(s)).toMatchObject({
    first: Date.parse(at),
    repeated: [["npm test", 2]],
    latest: { state: "pass" },
  });
  expect(
    neighbours(
      "a",
      [],
      [
        { from: "b", to: "a" },
        { from: "c", to: "d" },
      ],
    ),
  ).toEqual(new Set(["a", "b"]));
});
test("heartbeats distinguish a slow read from a silent tool", () => {
  const now = Date.now();
  const call = {
    id: "1",
    name: "file_read",
    arguments: {},
    startedAt: new Date(now - 180000).toISOString(),
  };
  const check = (lastActivityAt?: string) => {
    const open = { ...call, lastActivityAt };
    const stats = sessionStats(member("a"), [open], open, false, undefined, now);
    return isStalled(
      {
        key: "a",
        kind: "agent",
        range: 0,
        phase: "tool",
        lane: "read",
        title: "a",
        trail: [],
        meta: [],
        since: call.startedAt,
        subagents: 0,
        stats,
      },
      { stallMin: 1, sound: false },
      now,
    );
  };
  expect(check()).toBe(true);
  expect(check(new Date(now - 5000).toISOString())).toBe(false);
});

test("edit overlap appears only while tools share the same file in a host folder", () => {
  const edit = (id: string, hostDir: string, start: number) => {
    const s = member(id);
    s.hostDir = hostDir;
    s.messages = [
      {
        id: "msg",
        role: "assistant",
        content: "",
        createdAt: new Date(start).toISOString(),
        toolCalls: [
          {
            name: "file_write",
            id: "c",
            arguments: { path: "a.ts" },
            startedAt: new Date(start).toISOString(),
            finishedAt: new Date(start + 20).toISOString(),
          },
        ],
      },
    ];
    return s;
  };
  const events = reviewEvents(
    [
      edit("a", "/work", 10),
      edit("b", "/work", 20),
      edit("c", "/other", 25),
      edit("d", "/work", 60),
    ],
    [],
  );
  expect(events.filter((e) => e.kind === "overlap")).toMatchObject([
    { session: "b", peer: "a", at: 20 },
  ]);
});
