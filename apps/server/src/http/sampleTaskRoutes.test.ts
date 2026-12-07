import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SAMPLE_RACE_SIZE,
  SAMPLE_RACE_TITLE,
  SAMPLE_TASK_PROMPT,
  type AgentSession,
  type CreateSessionInput,
  type FirstRunReport,
  type LocusConfig,
  type SessionWorktree,
  type WorktreeAgentSpec,
} from "@locus/shared";
import { defaultConfig } from "../defaults.js";
import { SAMPLE_REPO_FILES, pickSampleRacers, sampleRepoDir } from "../session/sampleTask.js";
import { addWorktree } from "../workspace/gitWorktree.js";
import { registerSampleTaskRoutes } from "./sampleTaskRoutes.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

describe("POST /api/sample-task", () => {
  let dataDir: string;
  let config: LocusConfig;
  let created: Array<{ input: CreateSessionInput; source: string; worktree: SessionWorktree }>;
  let app: Hono;
  let spawned: Array<{ parentId: string; agents: WorktreeAgentSpec[]; prompt: string }>;
  let chats: Array<{ id: string; prompt: string }>;
  let spawnError: Error | undefined;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "locus-sample-"));
    config = defaultConfig(dataDir);
    config.providers = config.providers.map((row, index) => ({
      ...row,
      enabled: index === 0,
      apiKey: index === 0 ? "sk-test" : "",
      defaultModel: index === 0 ? "test-model" : row.defaultModel,
    }));
    created = [];
    spawned = [];
    chats = [];
    spawnError = undefined;
    app = new Hono();
    registerSampleTaskRoutes(app, {
      dataDir,
      loadConfig: async () => config,
      // Stand-in for SessionService.create: branch a real worktree from the trusted source.
      create: async (input, source) => {
        const n = created.length + 1;
        const worktree = await addWorktree({
          source,
          path: join(dataDir, "worktrees", `sample-${n}`),
          branch: `locus/sample-${n}`,
        });
        created.push({ input, source, worktree });
        return { id: `sample-${n}`, title: input.title, hostDir: worktree.path } as AgentSession;
      },
      spawnWorkers: async (parentId, body) => {
        if (spawnError) throw spawnError;
        spawned.push({ parentId, ...body });
        return body.agents.map(
          (agent, i) => ({ id: `racer-${i + 1}`, providerId: agent.providerId }) as AgentSession,
        );
      },
      sendChat: async (id, prompt) => {
        chats.push({ id, prompt });
      },
    });
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  const post = (body: unknown = {}) =>
    app.request("/api/sample-task", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("records when the first sample started for the first-run target", async () => {
    const firstRun = async () =>
      (await (await app.request("/api/first-run")).json()) as FirstRunReport;
    expect((await firstRun()).sampleStartedAt).toBeUndefined();
    await post({ surface: "developer" });
    const report = await firstRun();
    expect(report.sampleStartedAt).toEqual(expect.any(String));
    expect(report.targetMs).toBe(180_000);
  });

  it("refuses without a provider", async () => {
    config.providers = config.providers.map((row) => ({ ...row, enabled: false }));
    const res = await post();
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Add a provider first" });
    expect(created).toHaveLength(0);
  });

  it("starts a Host agent in a new worktree of the sample repo with the prompt", async () => {
    const res = await post({ surface: "developer" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ session: { id: "sample-1" } });

    const provider = config.providers[0]!;
    const repo = sampleRepoDir(dataDir);
    expect(created[0]?.source).toBe(repo);
    expect(created[0]?.input).toMatchObject({
      runtime: "host",
      worktree: true,
      providerId: provider.id,
      model: "test-model",
      startVm: false,
      surface: "developer",
      prompt: SAMPLE_TASK_PROMPT,
    });
    expect(SAMPLE_TASK_PROMPT).toContain("index.html");

    expect(git(repo, ["rev-list", "--count", "HEAD"])).toBe("1");
    const wt = created[0]!.worktree;
    expect(wt.baseBranch).toBe("main");
    expect(await readFile(join(wt.path, "index.html"), "utf8")).toBe(
      SAMPLE_REPO_FILES["index.html"],
    );

    // The bundled test fails as shipped and passes once the off-by-one is fixed.
    const failing = spawnSync(process.execPath, ["--test"], { cwd: wt.path, encoding: "utf8" });
    expect(failing.status).not.toBe(0);
    await writeFile(
      join(wt.path, "index.html"),
      SAMPLE_REPO_FILES["index.html"]!.replace("items.length - 1", "items.length"),
    );
    const passing = spawnSync(process.execPath, ["--test"], { cwd: wt.path, encoding: "utf8" });
    expect(passing.status).toBe(0);
  });

  it("reuses the sample repo and resets it to the initial commit", async () => {
    expect((await post()).status).toBe(201);
    const repo = sampleRepoDir(dataDir);
    const base = git(repo, ["rev-parse", "HEAD"]);

    // A merged fix and a stray file from the last run.
    await writeFile(join(repo, "index.html"), "<p>fixed</p>\n");
    git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "Merged fix"]);
    await writeFile(join(repo, "stray.txt"), "left over\n");

    expect((await post()).status).toBe(201);
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(base);
    expect(git(repo, ["status", "--porcelain"])).toBe("");
    const wt = created[1]!.worktree;
    expect(wt.baseSha).toBe(base);
    expect(await readFile(join(wt.path, "index.html"), "utf8")).toBe(
      SAMPLE_REPO_FILES["index.html"],
    );
    // The first run's worktree is untouched.
    expect(git(created[0]!.worktree.path, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(
      "locus/sample-1",
    );
  });

  it("uses the requested provider and model when that provider is ready", async () => {
    const second = config.providers[1]!;
    config.providers[1] = { ...second, enabled: true, apiKey: "sk-two" };
    expect((await post({ providerId: second.id, model: "picked" })).status).toBe(201);
    expect(created[0]?.input).toMatchObject({ providerId: second.id, model: "picked" });
  });
  it("races agents from a promptless parent when asked", async () => {
    const res = await post({ race: true });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { session: AgentSession; workers: AgentSession[] };
    expect(body.session.id).toBe("sample-1");
    expect(body.workers).toHaveLength(SAMPLE_RACE_SIZE);
    expect(created[0]?.input.title).toBe(SAMPLE_RACE_TITLE);
    expect(created[0]?.input.prompt).toBeUndefined();
    expect(spawned).toEqual([
      { parentId: "sample-1", agents: expect.any(Array), prompt: SAMPLE_TASK_PROMPT },
    ]);
    expect(spawned[0]!.agents).toHaveLength(SAMPLE_RACE_SIZE);
  });

  it("runs the prompt on the parent when the racers cannot start", async () => {
    spawnError = new Error("no git");
    const res = await post({ race: true });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ session: { id: "sample-1" }, raceError: "no git" });
    expect(chats).toEqual([{ id: "sample-1", prompt: SAMPLE_TASK_PROMPT }]);
  });
});

describe("pickSampleRacers", () => {
  const base = defaultConfig("/tmp/locus-racers");
  const ready = (ids: number[], extra: Partial<LocusConfig["providers"][number]> = {}) => ({
    ...base,
    providers: base.providers.map((row, index) => ({
      ...row,
      enabled: ids.includes(index),
      apiKey: ids.includes(index) ? "sk" : "",
      ...(index === ids[0] ? extra : {}),
    })),
  });

  it("puts the picked model first and prefers other providers next", () => {
    const config = ready([0, 1, 2]);
    const racers = pickSampleRacers(config, { providerId: config.providers[1]!.id, model: "m" });
    expect(racers[0]).toEqual({ providerId: config.providers[1]!.id, model: "m" });
    expect(new Set(racers.map((row) => row.providerId)).size).toBe(3);
  });

  it("fills from the picked provider's other models, then repeats the pick", () => {
    const config = ready([0], { defaultModel: "a", models: ["a", "b"] });
    const id = config.providers[0]!.id;
    expect(pickSampleRacers(config, {})).toEqual([
      { providerId: id, model: "a" },
      { providerId: id, model: "b" },
      { providerId: id, model: "a" },
    ]);
  });
});
