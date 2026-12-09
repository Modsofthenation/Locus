import { describe, expect, it, vi } from "vitest";
import type { AgentSession, CreateSessionInput, LocusConfig } from "@locus/shared";
import {
  createAgentInput,
  executeCreateAgentTool,
  type CreateAgentPorts,
} from "./createAgentTool.js";

const config = {
  providers: [
    {
      id: "p1",
      name: "Anthropic",
      kind: "anthropic",
      apiKey: "sk-test",
      defaultModel: "m1",
      enabled: true,
    },
  ],
} as unknown as LocusConfig;

function session(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "parent",
    title: "Fix checkout",
    os: "ubuntu",
    templateId: "host",
    runtime: "host",
    providerId: "p1",
    model: "m1",
    status: "running",
    messages: [],
    hostDir: "/repo",
    repo: { url: "https://example.com/acme/shop.git" },
    ...patch,
  } as AgentSession;
}

function ports(rows: AgentSession[], patch: Partial<CreateAgentPorts> = {}) {
  const created: Array<{ input: CreateSessionInput; opts: unknown }> = [];
  const value: CreateAgentPorts = {
    require: async (id) => rows.find((row) => row.id === id)!,
    loadSessions: async () => rows,
    loadConfig: async () => config,
    isWorkerSession: () => false,
    inSubagent: () => false,
    create: vi.fn(async (input, opts) => {
      created.push({ input, opts });
      return session({ id: `child${created.length}`, title: input.title, kind: input.kind });
    }),
    ...patch,
  };
  return { value, created };
}

describe("create_agent", () => {
  it("starts a design chat linked to its parent and wakes the parent", async () => {
    const parent = session();
    const { value, created } = ports([parent]);
    const result = await executeCreateAgentTool(value, parent.id, {
      kind: "design",
      task: "Settings page in our brand colours",
    });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.output)).toMatchObject({ agentId: "child1", kind: "design" });
    const { input, opts } = created[0]!;
    expect(input).toMatchObject({
      kind: "design",
      runtime: "host",
      parentSessionId: "parent",
      providerId: "p1",
      model: "m1",
      title: "Design: Settings page in our brand colours",
    });
    expect(input.repo).toBeUndefined();
    expect(input.worktreeFrom).toBeUndefined();
    expect(input.prompt).toContain("Settings page in our brand colours");
    expect(opts).toEqual({ waitUntilStarted: false, notifySessionId: "parent" });
  });

  it("gives a Host coding child its own worktree, and falls back without git", async () => {
    const parent = session();
    const create = vi
      .fn<CreateAgentPorts["create"]>()
      .mockRejectedValueOnce(new Error("/repo is not a git checkout with a commit"))
      .mockImplementation(async (input) => session({ id: "c", title: input.title }));
    const { value } = ports([parent], { create });
    const result = await executeCreateAgentTool(value, parent.id, {
      kind: "agent",
      task: "Add tests",
    });
    expect(result.ok).toBe(true);
    expect(create.mock.calls[0]![0].worktreeFrom).toBe("parent");
    expect(create.mock.calls[1]![0].worktreeFrom).toBeUndefined();
    expect(JSON.parse(result.output).note).toMatch(/not a git checkout/);
  });

  it("puts canvas children of a Docker or VM parent in Docker", () => {
    const args = { kind: "game" as const, task: "Snake", notify: true };
    const route = { providerId: "p1", model: "m1" };
    const ctx = { config, parentOnWorker: false, worktree: true };
    const fromVm = createAgentInput(session({ runtime: "vm" }), args, route, ctx);
    expect(fromVm).toMatchObject({ runtime: "docker", dockerImage: "locus/agent", startVm: true });
    const fromDocker = createAgentInput(
      session({ runtime: "docker", dockerImage: "ubuntu:24.04" }),
      args,
      route,
      ctx,
    );
    expect(fromDocker.dockerImage).toBe("ubuntu:24.04");
  });

  it("refuses inside helpers, project coordinators, too deep, and past the live cap", async () => {
    const parent = session();
    expect(
      (
        await executeCreateAgentTool(ports([parent], { inSubagent: () => true }).value, "parent", {
          kind: "design",
          task: "x",
        })
      ).ok,
    ).toBe(false);
    const coordinator = session({ kind: "project" });
    expect(
      (
        await executeCreateAgentTool(ports([coordinator]).value, "parent", {
          kind: "design",
          task: "x",
        })
      ).ok,
    ).toBe(false);
    const deep = [
      session({ id: "root" }),
      session({ id: "mid", parentSessionId: "root" }),
      session({ id: "leaf", parentSessionId: "mid" }),
    ];
    const tooDeep = await executeCreateAgentTool(ports(deep).value, "leaf", {
      kind: "design",
      task: "x",
    });
    expect(tooDeep).toMatchObject({ ok: false });
    expect(tooDeep.output).toMatch(/levels/);
    const busy = [
      parent,
      ...[1, 2, 3, 4].map((i) =>
        session({ id: `k${i}`, parentSessionId: "parent", status: "running" }),
      ),
    ];
    const capped = await executeCreateAgentTool(ports(busy).value, "parent", {
      kind: "design",
      task: "x",
    });
    expect(capped.output).toMatch(/cap 4/);
  });

  it("does not wake the parent when notify is false", async () => {
    const parent = session();
    const { value, created } = ports([parent]);
    await executeCreateAgentTool(value, parent.id, {
      kind: "assets",
      task: "Coin sprite",
      notify: false,
    });
    expect(created[0]!.opts).toEqual({ waitUntilStarted: false });
  });
});
