import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { MockHypervisor } from "@locus/hypervisor";
import { createApp } from "../app.js";
import { Hub } from "../core/hub.js";
import { JsonStore } from "../core/store.js";
import { SessionService } from "../session/sessions.js";
import { BrainService } from "./brain.js";
import { BrainSqliteStore } from "./store.js";

const exec = promisify(execFile);
const URL = "https://github.com/acme/api.git";
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "locus-knowledge-"));
  const store = new JsonStore(join(dir, "home"));
  await store.init();
  const hub = new Hub();
  const brain = new BrainService(store, hub);
  cleanup.push(
    () => rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }),
    () => brain.close(),
  );
  return { dir, store, hub, brain };
}

async function git(cwd: string, ...args: string[]): Promise<void> {
  await exec("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], { cwd });
}

async function checkout(dir: string, name = "api"): Promise<string> {
  const root = join(dir, name);
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name }));
  await writeFile(join(root, "src", "app.ts"), 'app.get("/items", h);\napp.get("/old", h);\n');
  await git(root, "init", "-q", "-b", "main");
  await git(root, "remote", "add", "origin", URL.replace("https://", "https://user:hunter2@"));
  await git(root, "config", "branch.main.remote", "origin");
  await git(root, "add", ".");
  await git(root, "commit", "-qm", "one");
  return root;
}

describe("indexing a checkout", () => {
  it("tags claims with the remote alone, not the rest of .git/config", async () => {
    const { dir, brain } = await setup();
    await brain.indexPath(await checkout(dir));
    const doc = await brain.get();
    expect(doc.repos.map((row) => row.url)).toEqual([URL]);
    expect(new Set(doc.nodes.map((row) => row.repo))).toEqual(new Set([URL]));
    expect(JSON.stringify(doc)).not.toMatch(/hunter2|\[branch/);
    expect(await brain.orient("git@github.com:acme/api.git")).toContain("GET /items");
  });

  it("reads the remote and HEAD of a git worktree", async () => {
    const { dir, brain } = await setup();
    const root = await checkout(dir);
    await git(root, "worktree", "add", "-q", join(dir, "tree"));
    await brain.indexPath(join(dir, "tree"));
    expect((await brain.get()).repos[0]).toMatchObject({
      url: URL,
      head: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
  });

  it("says when the checkout moved on, and drops routes that are gone", async () => {
    const { dir, brain } = await setup();
    const root = await checkout(dir);
    await brain.indexPath(root);
    expect((await brain.freshness())[0]!.state).toBe("current");
    await writeFile(join(root, "src", "app.ts"), 'app.get("/items", h);\n');
    await git(root, "commit", "-qam", "two");
    expect((await brain.freshness())[0]!.state).toBe("changed");
    expect((await brain.buildForRepo(URL)).ok).toBe(true);
    expect((await brain.freshness())[0]!.state).toBe("current");
    const names = (await brain.get()).nodes.map((row) => row.name).sort();
    expect(names).toEqual(["GET /items", "api"]);
    await rm(root, { recursive: true });
    expect((await brain.freshness())[0]!.state).toBe("missing");
  });

  it("removes a repo and keeps its memories", async () => {
    const { dir, brain } = await setup();
    await brain.indexPath(await checkout(dir));
    await brain.remember({ text: "Items are cached for a minute", repo: URL });
    const key = (await brain.freshness())[0]!.key;
    expect((await brain.removeRepo(key)).ok).toBe(true);
    const doc = await brain.get();
    expect([doc.repos.length, doc.nodes.length, doc.memories.length]).toEqual([0, 0, 1]);
  });
});

describe("memories", () => {
  it("cleans tags an earlier version stored, and the bytes behind them", async () => {
    const { store, hub, brain } = await setup();
    const dirty = `${URL}\n\ttoken = hunter2-hunter2`;
    await brain.remember({ text: "Items are cached for a minute" });
    const doc = await brain.get();
    brain.close();
    const raw = new BrainSqliteStore(store.dataDir);
    await raw.save({ ...doc, memories: doc.memories.map((row) => ({ ...row, repo: dirty })) });
    raw.close();
    const reopened = new BrainService(store, hub);
    cleanup.push(() => reopened.close());
    expect((await reopened.get()).memories[0]!.repo).toBe(URL);
    reopened.close();
    const bytes = await readFile(join(store.dataDir, "brain", "default", "brain.sqlite"), "latin1");
    expect(bytes).not.toContain("hunter2");
  });

  it("does not lose writes that arrive together", async () => {
    const { brain } = await setup();
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        brain.remember({ text: `Service ${i} owns queue ${i}` }),
      ),
    );
    expect((await brain.get()).memories).toHaveLength(12);
  });

  it("flags a memory when a file it names changes, until someone confirms it", async () => {
    const { dir, brain } = await setup();
    const root = await checkout(dir);
    await brain.indexPath(root);
    await brain.remember({ text: "All routes live in src/app.ts", repo: URL });
    const id = (await brain.get()).memories[0]!.id;
    await brain.freshness();
    expect((await brain.get()).memories[0]!.staleFiles).toBeUndefined();
    await writeFile(join(root, "src", "app.ts"), "// moved\n");
    await brain.freshness();
    expect((await brain.get()).memories[0]!.staleFiles).toEqual(["src/app.ts"]);
    expect(await brain.orient(URL)).toContain("source files changed");
    expect((await brain.memoryAction(id, "confirm")).ok).toBe(true);
    await brain.freshness();
    expect((await brain.get()).memories[0]!.staleFiles).toBeUndefined();
  });

  it("records when agents get a memory without rewriting the brain", async () => {
    const { brain } = await setup();
    await brain.remember({ text: "Items are cached for a minute" });
    const before = await brain.get();
    await brain.orient();
    await brain.search("cached items");
    const after = await brain.get();
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.memories[0]).toMatchObject({
      lastSentAt: expect.any(String),
      lastFoundAt: expect.any(String),
      foundCount: 1,
    });
  });

  it("holds what sessions teach for review, unless that is turned off", async () => {
    const { store, brain } = await setup();
    const text = "assistant: We decided to always squash merge pull requests.";
    await brain.distillText(text, { sessionId: "s1" });
    const held = (await brain.get()).memories;
    expect(held.length).toBeGreaterThan(0);
    expect(held.every((row) => row.status === "pending")).toBe(true);
    expect(await brain.orient()).not.toContain("squash");
    const config = await store.loadConfig();
    await store.saveConfig({ ...config, brain: { ...config.brain, reviewLearned: false } });
    await brain.distillText("assistant: We never deploy on Fridays.", {
      sessionId: "s2",
    });
    expect(await brain.orient()).toContain("Fridays");
    // A suggestion from Compare still waits.
    await brain.distillText("assistant: We decided to always pin the Node version.", {
      sessionId: "s3",
      origin: "compare",
    });
    expect((await brain.get()).memories.at(-1)).toMatchObject({
      status: "pending",
      origin: "compare",
    });
  });
});

describe("brain routes", () => {
  it("edits, pins, hides, and lists repos over HTTP", async () => {
    const { dir, store, hub, brain } = await setup();
    const sessions = new SessionService(store, new MockHypervisor(dir), hub);
    const app = createApp({ store, sessions, hub, brain } as Parameters<typeof createApp>[0]);
    const post = async (path: string, body: unknown) => {
      const res = await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, never> };
    };
    await brain.indexPath(await checkout(dir));
    await brain.remember({ text: "Items are cached" });
    const id = (await brain.get()).memories[0]!.id;
    expect((await post("/api/brain/memory", { id, action: "pin" })).status).toBe(200);
    const edit = await post("/api/brain/memory", {
      id,
      action: "edit",
      claim: "No cache",
      repo: URL,
    });
    expect(edit.status).toBe(200);
    expect((await brain.get()).memories[0]).toMatchObject({
      claim: "No cache",
      repo: URL,
      pinned: true,
    });
    expect((await post("/api/brain/memory", { id, action: "explode" })).status).toBe(400);
    expect((await post("/api/brain/memory", { id: "nope", action: "pin" })).status).toBe(400);
    const node = (await brain.get()).nodes.find((row) => row.name === "GET /items")!;
    expect((await post("/api/brain/node", { id: node.id, wrong: true })).status).toBe(200);
    expect(await brain.orient(URL)).not.toContain("GET /items");
    const repos = await app.request("/api/brain/repos");
    expect(await repos.json()).toMatchObject({ repos: [{ url: URL, state: "current" }] });
  });
});
