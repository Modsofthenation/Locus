import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { VmInstance } from "@locus/shared";
import { MockDockerEngine, MockHypervisor } from "@locus/hypervisor";
import type { KiroCliSpawner } from "@locus/providers";
import { Hub } from "../core/hub.js";
import { SessionService } from "./sessions.js";
import { JsonStore } from "../core/store.js";

const cleanup: string[] = [];

afterEach(async () => {
  await Promise.all(
    cleanup
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)),
  );
});

async function waitFor(
  sessions: SessionService,
  id: string,
  pred: (session: NonNullable<Awaited<ReturnType<SessionService["get"]>>>) => boolean,
) {
  const deadline = Date.now() + 4000;
  let fresh = await sessions.get(id);
  while (Date.now() < deadline) {
    fresh = await sessions.get(id);
    if (fresh && pred(fresh)) return fresh;
    await new Promise((r) => setTimeout(r, 20));
  }
  return fresh;
}

function linesSpawner(
  captured: Array<{ args: string[]; cwd: string; env?: NodeJS.ProcessEnv }>,
  lines: string[],
): KiroCliSpawner {
  return (req) => {
    captured.push({ args: req.args, cwd: req.cwd, env: req.env });
    return {
      lines: (async function* () {
        for (const line of lines) yield line;
      })(),
      wait: async () => ({ code: 0, stderr: "" }),
    };
  };
}

/** A per-turn CLI MCP gateway URL for this session: session id plus a 256-bit token. */
function gatewayUrl(sessionId: string): RegExp {
  return new RegExp(`^http://127\\.0\\.0\\.1:\\d+/mcp/sessions/${sessionId}/[A-Za-z0-9_-]{43}$`);
}

describe("kiro cli chat loop", () => {
  it("does not run the CLI when its Docker container fails to start", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-cli-docker-fail-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const hypervisor = new MockHypervisor(dir);
    const failure = "Restricted jail requires iptables in the guest image.";
    class FailDocker extends MockDockerEngine {
      override async start(id: string): Promise<VmInstance> {
        const vm = this.get(id);
        if (vm) {
          vm.status = "error";
          vm.error = failure;
          this.emit("status", id, "error", failure);
        }
        throw new Error(failure);
      }
    }
    const sessions = new SessionService(
      store,
      hypervisor,
      new Hub(),
      undefined,
      undefined,
      new FailDocker(dir),
    );
    const captured: Array<{ args: string[]; cwd: string; env?: NodeJS.ProcessEnv }> = [];
    sessions.kiroCliSpawner = linesSpawner(captured, [
      JSON.stringify({ type: "result", subtype: "success", result: "should not run" }),
    ]);
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "docker",
      dockerImage: "locus/agent",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    try {
      await sessions.sendChat(created.id, "review the PR");
      const fresh = await waitFor(
        sessions,
        created.id,
        (session) =>
          session.status !== "running" &&
          session.messages.some(
            (m) => m.role === "system" && m.content.includes("did not become ready"),
          ),
      );
      expect(
        fresh?.messages.some(
          (m) => m.role === "system" && m.content.includes("did not become ready"),
        ),
      ).toBe(true);
      expect(captured).toEqual([]);
      expect(fresh?.messages.some((m) => m.role === "assistant")).toBe(false);
    } finally {
      await sessions.abortChat(created.id).catch(() => undefined);
      hypervisor.shutdown();
    }
  });

  it("runs kiro-cli chat against the host workspace and resumes the CLI session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-cli-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const hypervisor = new MockHypervisor(dir);
    const sessions = new SessionService(store, hypervisor, new Hub());
    const captured: Array<{ args: string[]; cwd: string; env?: NodeJS.ProcessEnv }> = [];
    sessions.fetchFn = async () => {
      throw new Error("Kiro CLI must not call chat completions");
    };
    sessions.kiroCliSpawner = linesSpawner(captured, [
      JSON.stringify({ type: "system", subtype: "init", session_id: "kiro-sess-1" }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Updated README.md." },
            { type: "tool_use", id: "t1", name: "read_file", input: { path: "README.md" } },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "t1", content: "# app" }],
        },
      }),
      JSON.stringify({ type: "result", subtype: "success", result: "Updated README.md." }),
    ]);
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "host",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    await sessions.sendChat(created.id, "Add a README");
    const fresh = await waitFor(sessions, created.id, (session) =>
      Boolean(session.kiroCli?.sessionId && session.status !== "running"),
    );
    expect(fresh?.kiroCli).toMatchObject({ sessionId: "kiro-sess-1" });
    const assistant = fresh?.messages.find((m) => m.role === "assistant");
    expect(assistant?.content).toContain("Updated README.md.");
    expect(assistant?.toolCalls?.some((call) => call.name === "file_read")).toBe(true);
    expect(captured[0]?.cwd).toContain("host-workspaces");
    expect(captured[0]?.args.slice(0, 3)).toEqual(["chat", "--v3", "--no-interactive"]);
    expect(captured[0]?.args).toEqual(
      expect.arrayContaining([
        "--v3",
        "chat",
        "--no-interactive",
        "--trust-all-tools",
        "--output-format",
        "stream-json",
      ]),
    );
    expect(captured[0]?.args.at(-1)).toContain("Add a README");
    expect(captured[0]?.args.at(-1)).toContain("git_pr");
    expect(captured[0]?.args.at(-1)).toMatch(/git stash/);
    expect(captured[0]?.args.at(-1)).toContain("git_branch");
    expect(captured[0]?.env?.LOCUS_GIT_MCP_URL).toMatch(gatewayUrl(created.id));
    expect(captured[0]?.args).not.toContain("--require-mcp-startup");
    expect(captured[0]?.args).not.toContain("--resume-id");
    expect(captured[0]?.args).not.toContain("--model");
    const mcp = JSON.parse(
      await readFile(join(captured[0]!.cwd, ".kiro", "settings", "mcp.json"), "utf8"),
    ) as {
      mcpServers: { locus?: { url?: string; autoApprove?: string[] } };
    };
    expect(mcp.mcpServers.locus?.url).toMatch(gatewayUrl(created.id));
    expect(mcp.mcpServers.locus?.autoApprove).toEqual(["*"]);
    expect(JSON.stringify(mcp)).not.toMatch(/secret|glsa_|token/i);

    sessions.kiroCliSpawner = linesSpawner(captured, [
      JSON.stringify({ type: "system", subtype: "init", session_id: "kiro-sess-1" }),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "ok" }] },
      }),
      JSON.stringify({ type: "result", subtype: "success", result: "ok" }),
    ]);
    await sessions.sendChat(created.id, "also tests");
    await waitFor(
      sessions,
      created.id,
      (session) =>
        session.messages.filter((m) => m.role === "user").length >= 2 &&
        session.status !== "running",
    );
    expect(captured[1]?.args).toEqual(expect.arrayContaining(["--resume-id", "kiro-sess-1"]));
  });

  it("records one exec chip when V3 emits tool_call then tool_call_update", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-cli-dup-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const sessions = new SessionService(store, new MockHypervisor(dir), new Hub());
    sessions.fetchFn = async () => {
      throw new Error("Kiro CLI must not call chat completions");
    };
    sessions.kiroCliSpawner = linesSpawner(
      [],
      [
        JSON.stringify({
          type: "sessionUpdate",
          data: {
            sessionId: "kiro-dup",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "e1",
              kind: "execute",
              status: "pending",
              rawInput: { command: "python3 ./manage.py test shop.tests.test_models" },
            },
          },
        }),
        JSON.stringify({
          type: "sessionUpdate",
          data: {
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "e1",
              status: "in_progress",
              rawInput: {
                command: "python3 ./manage.py test shop.tests.test_models",
                description: "Run Django tests",
              },
            },
          },
        }),
        JSON.stringify({
          type: "sessionUpdate",
          data: {
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "e1",
              status: "completed",
              content: [{ type: "text", text: "OK" }],
            },
          },
        }),
        JSON.stringify({
          type: "agent_message_chunk",
          content: { type: "text", text: "Tests passed." },
        }),
        JSON.stringify({
          type: "runFinished",
          data: { status: "success", sessionId: "kiro-dup", finalText: "Tests passed." },
        }),
      ],
    );
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "host",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    await sessions.sendChat(created.id, "run the tests");
    const fresh = await waitFor(sessions, created.id, (session) =>
      Boolean(session.status !== "running" && session.messages.some((m) => m.role === "assistant")),
    );
    const assistant = fresh?.messages.find((m) => m.role === "assistant");
    expect(assistant?.toolCalls?.map((call) => call.name)).toEqual(["exec"]);
    expect(assistant?.toolCalls?.[0]?.arguments).toMatchObject({
      command: "python3 ./manage.py test shop.tests.test_models",
      description: "Run Django tests",
    });
    expect(assistant?.content).toContain("Tests passed.");
  });

  it("keeps one exec chip when V3 updates omit toolCallId and dump ACP content", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-cli-fingerprint-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const sessions = new SessionService(store, new MockHypervisor(dir), new Hub());
    sessions.fetchFn = async () => {
      throw new Error("Kiro CLI must not call chat completions");
    };
    sessions.kiroCliSpawner = linesSpawner(
      [],
      [
        JSON.stringify({
          type: "sessionUpdate",
          data: {
            sessionId: "kiro-fp",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "e1",
              kind: "execute",
              status: "pending",
              rawInput: { command: "npx jest src/app.test.ts" },
              _meta: { kiro: { toolName: "executeCommand" } },
            },
          },
        }),
        JSON.stringify({
          type: "sessionUpdate",
          data: {
            update: {
              sessionUpdate: "tool_call_update",
              id: "msg-1",
              status: "in_progress",
              rawInput: { command: "npx jest src/app.test.ts", description: "Run unit tests" },
            },
          },
        }),
        JSON.stringify({
          type: "sessionUpdate",
          data: {
            update: {
              sessionUpdate: "tool_call_update",
              id: "msg-2",
              status: "in_progress",
              rawInput: { command: "npx jest src/app.test.ts" },
            },
          },
        }),
        JSON.stringify({
          type: "sessionUpdate",
          data: {
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "e1",
              status: "completed",
              content: [
                {
                  type: "content",
                  content: { type: "text", text: "Output:\nPASS\n\nExit Code: 0" },
                },
              ],
            },
          },
        }),
        JSON.stringify({
          type: "runFinished",
          data: { status: "success", sessionId: "kiro-fp", finalText: "Tests passed." },
        }),
      ],
    );
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "host",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    await sessions.sendChat(created.id, "run the tests");
    const fresh = await waitFor(sessions, created.id, (session) =>
      Boolean(session.status !== "running" && session.messages.some((m) => m.role === "assistant")),
    );
    const assistant = fresh?.messages.find((m) => m.role === "assistant");
    expect(assistant?.toolCalls?.map((call) => `${call.name}:${call.id}`)).toEqual(["exec:e1"]);
    expect(assistant?.toolCalls?.[0]?.arguments).toMatchObject({
      command: "npx jest src/app.test.ts",
      description: "Run unit tests",
    });
    expect(assistant?.toolCalls?.[0]?.result).toContain("Exit Code: 0");
    expect(assistant?.toolCalls?.[0]?.result).not.toMatch(/"type":"content"/);
    expect(assistant?.content).toContain("Tests passed.");
  });

  it("shows native Kiro stream-json text in chat instead of a blank turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-native-chat-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const sessions = new SessionService(store, new MockHypervisor(dir), new Hub());
    sessions.fetchFn = async () => {
      throw new Error("Kiro CLI must not call chat completions");
    };
    sessions.kiroCliSpawner = linesSpawner(
      [],
      [
        JSON.stringify({
          version: "v1",
          kind: "AssistantMessage",
          data: {
            sessionId: "kiro-native-hello",
            content: [{ kind: "text", data: "Hello" }],
          },
        }),
      ],
    );
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "host",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    await sessions.sendChat(created.id, "Hello");
    const fresh = await waitFor(sessions, created.id, (session) =>
      Boolean(session.messages.some((m) => m.role === "assistant" && m.content.includes("Hello"))),
    );
    expect(fresh?.messages.find((m) => m.role === "assistant")?.content).toContain("Hello");
    expect(fresh?.kiroCli).toMatchObject({ sessionId: "kiro-native-hello" });
  });

  it("shows stream-json envelope text in chat instead of a blank turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-envelope-chat-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const sessions = new SessionService(store, new MockHypervisor(dir), new Hub());
    sessions.fetchFn = async () => {
      throw new Error("Kiro CLI must not call chat completions");
    };
    sessions.kiroCliSpawner = linesSpawner(
      [],
      [
        JSON.stringify({
          type: "runStarted",
          data: { payloadSchema: "acp", acpProtocolVersion: 1, engine: "v3" },
        }),
        JSON.stringify({
          type: "sessionUpdate",
          data: {
            sessionId: "sess_envelope",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Hello from Kiro." },
            },
          },
        }),
        JSON.stringify({
          type: "runFinished",
          data: {
            status: "success",
            sessionId: "sess_envelope",
            finalText: "Hello from Kiro.",
          },
        }),
      ],
    );
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "host",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    await sessions.sendChat(created.id, "Hi, what model are you?");
    const fresh = await waitFor(sessions, created.id, (session) =>
      Boolean(
        session.messages.some(
          (m) => m.role === "assistant" && m.content.includes("Hello from Kiro."),
        ),
      ),
    );
    expect(fresh?.messages.find((m) => m.role === "assistant")?.content).toContain(
      "Hello from Kiro.",
    );
    expect(fresh?.kiroCli).toMatchObject({ sessionId: "sess_envelope" });
    expect(fresh?.messages.find((m) => m.role === "assistant")?.content).not.toMatch(
      /finished without a reply/,
    );
  });

  it("shows V3 agent_message_chunk text in chat", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-v3-chat-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const sessions = new SessionService(store, new MockHypervisor(dir), new Hub());
    sessions.fetchFn = async () => {
      throw new Error("Kiro CLI must not call chat completions");
    };
    sessions.kiroCliSpawner = linesSpawner(
      [],
      [
        JSON.stringify({
          type: "agent_message_chunk",
          sessionId: "v3-hello",
          content: { type: "text", text: "Hello" },
        }),
      ],
    );
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "host",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    await sessions.sendChat(created.id, "Hello");
    const fresh = await waitFor(sessions, created.id, (session) =>
      Boolean(session.messages.some((m) => m.role === "assistant" && m.content.includes("Hello"))),
    );
    expect(fresh?.messages.find((m) => m.role === "assistant")?.content).toContain("Hello");
    expect(fresh?.kiroCli).toMatchObject({ sessionId: "v3-hello" });
  });

  it("shows a clean error when Kiro starts KAS but emits no stream-json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-kas-chat-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const sessions = new SessionService(store, new MockHypervisor(dir), new Hub());
    sessions.fetchFn = async () => {
      throw new Error("Kiro CLI must not call chat completions");
    };
    sessions.kiroCliSpawner = () => ({
      lines: (async function* () {
        /* no stdout */
      })(),
      wait: async () => ({
        code: 0,
        stderr: [
          '[INFO] kas.server.starting {"product":"KAS (Kiro Agent Server)","version":"0.66.70"}',
          "[INFO] Auth: --auth=acp-callback (host-mediated refresh via _kiro/auth/getAccessToken)",
          '[INFO] acp.remote_sessions.enabled {"endpoint":"http://127.0.0.1:9/mcp/sessions/x"}',
        ].join("\n"),
      }),
    });
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "host",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    await sessions.sendChat(created.id, "Hello");
    const fresh = await waitFor(sessions, created.id, (session) =>
      Boolean(
        session.status !== "running" &&
        session.messages.some((m) => m.role === "assistant" && m.content.includes("login")),
      ),
    );
    const content = fresh?.messages.find((m) => m.role === "assistant")?.content ?? "";
    expect(content).toMatch(/finished without a reply/);
    expect(content).toMatch(/kiro-cli login|KIRO_API_KEY/);
    expect(content).not.toMatch(/kas\.server\.starting/);
  });

  it("creates a VM runtime session for Kiro CLI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-kiro-vm-"));
    cleanup.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
    kiro.enabled = true;
    await store.saveConfig(config);
    const sessions = new SessionService(store, new MockHypervisor(dir), new Hub());
    const created = await sessions.create({
      os: "ubuntu",
      templateId: config.templates[0]!.id,
      runtime: "vm",
      providerId: kiro.id,
      model: "auto",
      startVm: false,
    });
    expect(created.runtime).toBe("vm");
    expect(created.providerId).toBe(kiro.id);
  });
});

it("persists Kiro child ownership and progress across reload and traces only safe diagnostics", async () => {
  const dir = await mkdtemp(join(tmpdir(), "locus-kiro-children-"));
  cleanup.push(dir);
  const store = new JsonStore(dir);
  await store.init();
  const config = await store.loadConfig();
  const kiro = config.providers.find((p) => p.kind === "kiro-cli")!;
  kiro.enabled = true;
  await store.saveConfig(config);
  const sessions = new SessionService(store, new MockHypervisor(dir), new Hub());
  const events = ["a", "b"].flatMap((id) => [
    {
      type: "tool_call",
      toolCallId: id,
      status: "pending",
      rawInput: { name: "general-task-execution", prompt: "Inspect " + id },
    },
    {
      type: "sessionUpdate",
      data: {
        parentToolCallId: id,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "cmd-" + id,
          status: "pending",
          rawInput: { command: "pwd" },
        },
      },
    },
  ]);
  sessions.kiroCliSpawner = linesSpawner(
    [],
    [
      ...events,
      {
        type: "agent_message_chunk",
        parentToolCallId: "a",
        content: { type: "text", text: "Checking files" },
      },
      {
        type: "tool_call_update",
        toolCallId: "b",
        status: "in_progress",
        content: "Reading directory",
      },
      ...["b", "a"].flatMap((id) => [
        {
          type: "tool_call_update",
          toolCallId: "cmd-" + id,
          status: "completed",
          rawOutput: "output " + id,
        },
        {
          type: "tool_call_update",
          toolCallId: id,
          status: "completed",
          content: [],
          rawOutput: { summary: "summary " + id, opaque: "secret-marker" },
          _meta: { private: "secret-marker" },
        },
      ]),
      { type: "runFinished", data: { status: "success", finalText: "All done" } },
    ].map((event) => JSON.stringify(event)),
  );
  const created = await sessions.create({
    os: "ubuntu",
    templateId: config.templates[0]!.id,
    runtime: "host",
    providerId: kiro.id,
    model: "auto",
    startVm: false,
  });
  await sessions.sendChat(created.id, "inspect both");
  await waitFor(
    sessions,
    created.id,
    (s) => s.status !== "running" && s.messages.some((m) => m.role === "assistant"),
  );
  const reloaded = new JsonStore(dir);
  await reloaded.init();
  const session = await reloaded.getSession(created.id);
  const reply = session?.messages.find((m) => m.role === "assistant");
  expect(reply?.content).not.toContain("Checking files");
  expect(reply?.toolCalls).toHaveLength(4);
  for (const id of ["a", "b"]) {
    expect(reply?.toolCalls?.find((c) => c.id === id)).toMatchObject({
      result: "summary " + id,
      lastActivityAt: expect.any(String),
    });
    expect(reply?.toolCalls?.find((c) => c.id === "cmd-" + id)).toMatchObject({
      parentToolCallId: id,
      result: "output " + id,
    });
  }
  expect(reply?.toolCalls?.find((call) => call.id === "b")?.subagentProgress).toBe(
    "Reading directory",
  );
  expect(reply?.toolCalls?.[0]?.subagentProgress).toBe("Checking files");
  const trace = await readFile(join(dir, "traces", created.id + ".jsonl"), "utf8");
  expect(trace).not.toContain("secret-marker");
  expect(trace).toContain('"parentToolCallId":"b"');
  expect(trace).toContain('"selected":"rawOutput"');
});
