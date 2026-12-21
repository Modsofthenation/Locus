import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MockHypervisor } from "@locus/hypervisor";
import {
  SAMPLE_RACE_SIZE,
  SAMPLE_RACE_TITLE,
  SAMPLE_TASK_PROMPT,
  toolNeedsApproval,
  type GuestOs,
} from "@locus/shared";
import type { GuestRuntime, ToolRequest, ToolResult } from "@locus/guest-agent";
import { GuestHub } from "../core/guests.js";
import { Hub } from "../core/hub.js";
import { JsonStore } from "../core/store.js";
import {
  SAMPLE_REPO_FILES,
  isSampleCheckoutSession,
  sampleRepoDir,
  startSampleTask,
} from "./sampleTask.js";
import { SessionService } from "./sessions.js";

class StubHostHub extends GuestHub {
  override forHost(_sessionId: string, os: GuestOs): GuestRuntime {
    return {
      liveGuest: true,
      os,
      execute: async (_req: ToolRequest): Promise<ToolResult> => ({ ok: true, output: "" }),
      syncHostDirToGuest: async () => undefined,
      prepareHostWorkspace: async () => undefined,
      chromium: () => undefined,
    };
  }
}

describe("startSampleTask with SessionService", () => {
  const cleanup: string[] = [];
  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  it("branches a Host worktree from the sample repo under the data dir and sends the prompt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-sample-svc-"));
    cleanup.push(dir);
    const store = new JsonStore(join(dir, "data"));
    await store.init();
    const config = await store.loadConfig();
    config.providers = config.providers.map((row, index) => ({
      ...row,
      enabled: index === 0,
      apiKey: index === 0 ? "sk-test" : "",
    }));
    await store.saveConfig(config);
    const sessions = new SessionService(
      store,
      new MockHypervisor(dir),
      new Hub(),
      async function* () {
        yield { type: "text" as const, text: "done" };
      },
      new StubHostHub(),
    );

    const { session } = await startSampleTask({
      dataDir: store.dataDir,
      loadConfig: () => store.loadConfig(),
      create: (input, worktreeSource) =>
        sessions.create(input, { waitUntilStarted: false, worktreeSource }),
    });

    expect(session.runtime).toBe("host");
    expect(session.worktree?.source).toBe(sampleRepoDir(store.dataDir));
    expect(session.worktree?.baseBranch).toBe("main");
    expect(session.hostDir).toBe(session.worktree?.path);
    expect(await readFile(join(session.hostDir!, "cart.test.js"), "utf8")).toBe(
      SAMPLE_REPO_FILES["cart.test.js"],
    );
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && (await sessions.get(session.id))?.status === "running") {
      await new Promise((r) => setTimeout(r, 25));
    }
    const stored = await sessions.get(session.id);
    expect(
      stored?.messages.some((row) => row.role === "user" && row.content === SAMPLE_TASK_PROMPT),
    ).toBe(true);
  });
  it("races several agents on worktrees branched from the sample parent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-sample-race-"));
    cleanup.push(dir);
    const store = new JsonStore(join(dir, "data"));
    await store.init();
    const config = await store.loadConfig();
    config.providers = config.providers.map((row, index) => ({
      ...row,
      enabled: index < 2,
      apiKey: index < 2 ? "sk-test" : "",
    }));
    await store.saveConfig(config);
    const sessions = new SessionService(
      store,
      new MockHypervisor(dir),
      new Hub(),
      async function* () {
        yield { type: "text" as const, text: "done" };
      },
      new StubHostHub(),
    );

    const out = await startSampleTask(
      {
        dataDir: store.dataDir,
        loadConfig: () => store.loadConfig(),
        create: (input, worktreeSource) =>
          sessions.create(input, { waitUntilStarted: false, worktreeSource }),
        spawnWorkers: (id, body) => sessions.spawnWorkers(id, body),
        sendChat: (id, prompt) => sessions.sendChat(id, prompt),
        getSession: (id) => sessions.get(id),
      },
      { race: true },
    );

    expect(out.raceError).toBeUndefined();
    expect(out.session.title).toBe(SAMPLE_RACE_TITLE);
    expect(out.session.compare).toMatchObject({ kind: "workers", role: "parent" });
    expect(out.workers).toHaveLength(SAMPLE_RACE_SIZE);
    const branches = new Set(out.workers!.map((row) => row.worktree?.branch));
    expect(branches.size).toBe(SAMPLE_RACE_SIZE);
    for (const worker of out.workers!) {
      expect(worker.compare).toMatchObject({ kind: "workers", parentId: out.session.id });
      expect(worker.worktree?.source).toBe(out.session.worktree?.path);
      expect(await readFile(join(worker.hostDir!, "index.html"), "utf8")).toBe(
        SAMPLE_REPO_FILES["index.html"],
      );
    }
    // Racers read their checkout and run its tests without asking; anything else still asks.
    const latest = await store.loadConfig();
    expect(isSampleCheckoutSession(out.session, store.dataDir)).toBe(true);
    for (const worker of out.workers!) {
      expect(isSampleCheckoutSession(worker, store.dataDir)).toBe(true);
      const policy = sessions["policyFor"](worker, latest);
      expect(toolNeedsApproval("exec", policy, { command: "ls" })).toBe(false);
      expect(toolNeedsApproval("exec", policy, { command: "npm test" })).toBe(false);
      expect(toolNeedsApproval("exec", policy, { command: "git diff --stat" })).toBe(false);
      expect(toolNeedsApproval("exec", policy, { command: "cat ~/.ssh/id_rsa" })).toBe(true);
      expect(toolNeedsApproval("exec", policy, { command: "rm -rf src" })).toBe(true);
    }
    // A renamed chat is not a sample checkout.
    expect(
      isSampleCheckoutSession(
        { title: SAMPLE_RACE_TITLE, worktree: { ...out.session.worktree!, source: dir } },
        store.dataDir,
      ),
    ).toBe(false);
    // Two ready providers race first; the third racer reruns the picked one.
    expect(new Set(out.workers!.map((row) => row.providerId)).size).toBe(2);
    // The parent takes no prompt of its own: the racers do the work.
    expect(out.session.messages.some((row) => row.role === "user")).toBe(false);

    // Let the racers' turns settle before the temp dir goes.
    const deadline = Date.now() + 8000;
    const busy = async () =>
      (await Promise.all(out.workers!.map((row) => sessions.get(row.id)))).some(
        (row) => row?.status === "running",
      );
    while (Date.now() < deadline && (await busy())) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 200));
  });
});
