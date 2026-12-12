import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MockHypervisor } from "@locus/hypervisor";
import type { ChatEvent, CompleteRequest } from "@locus/providers";
import type { ToolRequest } from "@locus/guest-agent";
import type { LocusConfig } from "@locus/shared";
import { Hub } from "../core/hub.js";
import { JsonStore } from "../core/store.js";
import { SessionService } from "./sessions.js";

const CHILD_PREFIX = "You are an isolated child agent";
const CHILD_MS = 120;

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** A session whose children take CHILD_MS each and record how many ran at once. */
async function setup(advanced: Partial<LocusConfig["advanced"]> = {}, parentCalls?: ChatEvent[]) {
  const dir = await mkdtemp(join(tmpdir(), "locus-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }).catch(() => undefined));
  const store = new JsonStore(dir);
  await store.init();
  const config = await store.loadConfig();
  const provider = config.providers[0]!;
  provider.apiKey = "sk-test";
  Object.assign(config.advanced, advanced);
  await store.saveConfig(config);
  const stats = { inFlight: 0, peak: 0, started: 0 };
  let parentRounds = 0;
  async function* engine(req: CompleteRequest): AsyncGenerator<ChatEvent> {
    if (req.system.startsWith(CHILD_PREFIX)) {
      stats.started += 1;
      stats.inFlight += 1;
      stats.peak = Math.max(stats.peak, stats.inFlight);
      await new Promise((r) => setTimeout(r, CHILD_MS));
      stats.inFlight -= 1;
      yield { type: "text" as const, text: `child summary for: ${req.messages[0]?.content}` };
      return;
    }
    parentRounds += 1;
    if (parentRounds === 1 && parentCalls) {
      yield* parentCalls;
      return;
    }
    yield { type: "text" as const, text: "parent done" };
  }
  const hypervisor = new MockHypervisor(dir);
  cleanup.push(() => hypervisor.shutdown());
  const sessions = new SessionService(store, hypervisor, new Hub(), engine);
  const created = await sessions.create({
    os: "ubuntu",
    templateId: config.templates[0]!.id,
    runtime: "host",
    providerId: provider.id,
    model: provider.defaultModel,
    startVm: false,
  });
  return { sessions, id: created.id, stats };
}

function spawn(sessions: SessionService, id: string, args: Record<string, unknown>) {
  return sessions.executeTool(id, { name: "spawn_agent", args } as unknown as ToolRequest);
}

async function waitFor(
  sessions: SessionService,
  id: string,
  pred: (session: NonNullable<Awaited<ReturnType<SessionService["get"]>>>) => boolean,
) {
  const deadline = Date.now() + 15_000;
  let fresh = await sessions.get(id);
  while (Date.now() < deadline) {
    fresh = await sessions.get(id);
    if (fresh && pred(fresh)) return fresh;
    await new Promise((r) => setTimeout(r, 20));
  }
  return fresh;
}

describe("parallel spawn_agent helpers", () => {
  it("runs read-only helpers side by side", async () => {
    const { sessions, id, stats } = await setup({ maxSubagentsPerTurn: 4 });
    const results = await Promise.all([
      spawn(sessions, id, { task: "a" }),
      spawn(sessions, id, { task: "b", kind: "review" }),
      spawn(sessions, id, { task: "c" }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.map((r) => r.output)).toEqual([
      "child summary for: a",
      "child summary for: b",
      "child summary for: c",
    ]);
    expect(stats.peak).toBe(3);
    const fresh = await sessions.get(id);
    expect(fresh?.subagents?.every((row) => row.status === "done")).toBe(true);
  });

  it("caps concurrency at maxParallelSubagents", async () => {
    const { sessions, id, stats } = await setup({
      maxSubagentsPerTurn: 4,
      maxParallelSubagents: 2,
    });
    const results = await Promise.all(
      ["a", "b", "c", "d"].map((task) => spawn(sessions, id, { task })),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(stats.started).toBe(4);
    expect(stats.peak).toBe(2);
  });

  it("runs implement helpers alone", async () => {
    const { sessions, id, stats } = await setup({ maxSubagentsPerTurn: 4 });
    const results = await Promise.all([
      spawn(sessions, id, { task: "patch a", kind: "implement" }),
      spawn(sessions, id, { task: "read b", kind: "explore" }),
      spawn(sessions, id, { task: "patch c", kind: "implement" }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(stats.started).toBe(3);
    expect(stats.peak).toBe(1);
  });

  it("does not let concurrent calls overrun the per-turn cap", async () => {
    const { sessions, id, stats } = await setup({ maxSubagentsPerTurn: 2 });
    const results = await Promise.all(["a", "b", "c"].map((task) => spawn(sessions, id, { task })));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => !r.ok).map((r) => r.output)).toEqual(["Sub-agent cap 2 reached."]);
    expect(stats.started).toBe(2);
  });

  it("batches read-only spawn_agent calls from one model round", async () => {
    const calls = ["a", "b", "c"].map((task, i): ChatEvent => ({
      type: "tool_call",
      id: `c${i}`,
      name: "spawn_agent",
      arguments: { task },
    }));
    const { sessions, id, stats } = await setup({ maxSubagentsPerTurn: 3 }, calls);
    await sessions.sendChat(id, "look around");
    const fresh = await waitFor(
      sessions,
      id,
      (session) =>
        session.status !== "running" && session.messages.some((m) => m.content === "parent done"),
    );
    const tools = fresh?.messages.filter((m) => m.role === "tool") ?? [];
    expect(tools.map((m) => m.toolCallId)).toEqual(["c0", "c1", "c2"]);
    expect(tools.every((m) => m.content.startsWith("child summary for:"))).toBe(true);
    expect(stats.peak).toBe(3);
  });

  it("keeps implement spawn_agent calls from one model round sequential", async () => {
    const calls = ["a", "b"].map((task, i): ChatEvent => ({
      type: "tool_call",
      id: `c${i}`,
      name: "spawn_agent",
      arguments: { task, kind: "implement" },
    }));
    const { sessions, id, stats } = await setup({ maxSubagentsPerTurn: 3 }, calls);
    await sessions.sendChat(id, "fix it");
    await waitFor(
      sessions,
      id,
      (session) =>
        session.status !== "running" && session.messages.some((m) => m.content === "parent done"),
    );
    expect(stats.started).toBe(2);
    expect(stats.peak).toBe(1);
  });
});
