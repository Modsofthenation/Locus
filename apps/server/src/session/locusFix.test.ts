import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { AgentSession, CreateSessionInput, LocusConfig } from "@locus/shared";
import { registerLocusFixRoutes } from "../http/locusFixRoutes.js";
import {
  ensureManagedLocusSource,
  findRunningLocusCheckout,
  locusSourceAuthEnv,
  locusSourceCloneError,
  resolveLocusSource,
  startLocusFix,
  type LocusFixDeps,
} from "./locusFix.js";

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "locus-fix-"));
  cleanup.push(dir);
  return dir;
}

async function gitRepo(dir: string, pkgName = "locus"): Promise<string> {
  await mkdir(join(dir, "apps", "server"), { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: pkgName }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
      {
        cwd: dir,
      },
    );
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return dir;
}

const config = {
  providers: [
    { id: "p1", kind: "openai", enabled: true, apiKey: "sk-x", defaultModel: "m1", models: ["m1"] },
    { id: "p2", kind: "openai", enabled: true, apiKey: "sk-y", defaultModel: "m2", models: ["m2"] },
  ],
  templates: [{ id: "host", os: "ubuntu" }],
} as unknown as LocusConfig;

function failedSession(): AgentSession {
  return {
    id: "bad",
    title: "Broken run",
    status: "error",
    providerId: "p2",
    model: "m2-large",
    runtime: "docker",
    error: "Guest exec crashed",
    messages: [],
  } as unknown as AgentSession;
}

function deps(
  source: string,
  created: Array<{ input: CreateSessionInput; source: string }>,
): LocusFixDeps {
  return {
    dataDir: source,
    loadConfig: async () => config,
    getSession: async (id) => (id === "bad" ? failedSession() : undefined),
    readTrace: async () => [{ t: "t", kind: "error", sessionId: "bad", detail: "exec exited 137" }],
    create: async (input, worktreeSource) => {
      created.push({ input, source: worktreeSource });
      return { id: "fixer", title: input.title } as AgentSession;
    },
    resolveSource: async () => source,
    version: "9.9.9",
    platform: "test os",
  };
}

describe("resolveLocusSource", () => {
  it("prefers LOCUS_SOURCE_DIR, then the running checkout, then the managed clone", async () => {
    const repo = await gitRepo(await tempDir());
    expect(
      await resolveLocusSource("/data", { env: { LOCUS_SOURCE_DIR: repo }, running: "/other" }),
    ).toBe(repo);
    expect(await resolveLocusSource("/data", { env: {}, running: "/running" })).toBe("/running");
    expect(
      await resolveLocusSource("/data", {
        env: {},
        running: undefined,
        ensure: async (d) => `${d}/clone`,
      }),
    ).toBe("/data/clone");
  });

  it("rejects a LOCUS_SOURCE_DIR that is not a git checkout", async () => {
    const dir = await tempDir();
    await expect(resolveLocusSource("/data", { env: { LOCUS_SOURCE_DIR: dir } })).rejects.toThrow(
      /not a git checkout/,
    );
  });

  it("finds this repository when running from source", async () => {
    expect(findRunningLocusCheckout()).toBeTruthy();
    const other = await gitRepo(await tempDir(), "something-else");
    expect(findRunningLocusCheckout(join(other, "apps", "server"))).not.toBe(other);
  });
});

describe("managed clone", () => {
  it("asks for the GitHub token only when it has to clone, and passes it to the clone", async () => {
    let asked = 0;
    const token = async () => {
      asked++;
      return "gho_abc";
    };
    await resolveLocusSource("/data", { env: {}, running: "/running", token });
    expect(asked).toBe(0);
    let got: { token?: string } | undefined;
    await resolveLocusSource("/data", {
      env: {},
      running: undefined,
      token,
      ensure: async (_d, opts) => {
        got = opts;
        return "/clone";
      },
    });
    expect(asked).toBe(1);
    expect(got).toEqual({ token: "gho_abc" });
  });

  it("sends the token as an env-only header, never in the URL", () => {
    expect(locusSourceAuthEnv(undefined)).toEqual({});
    const env = locusSourceAuthEnv("gho_abc");
    expect(env.GIT_CONFIG_KEY_0).toBe("http.extraHeader");
    const basic = env.GIT_CONFIG_VALUE_0!.replace("Authorization: Basic ", "");
    expect(Buffer.from(basic, "base64").toString()).toMatch(/^[\w-]+:gho_abc$/);
  });

  it("explains a private-repo failure as a sign-in step", () => {
    expect(
      locusSourceCloneError("fatal: could not read Username for 'https://github.com'", false),
    ).toMatch(/needs a GitHub sign-in.*Settings → Git/);
    expect(locusSourceCloneError("remote: Repository not found.", true)).toMatch(/can't read/);
    expect(locusSourceCloneError("Could not resolve host: github.com", false)).toMatch(
      /Could not download the Locus source/,
    );
  });

  it("clones from a local remote, keeps no token in .git/config, and fetches on reuse", async () => {
    const upstream = await gitRepo(await tempDir());
    const data = await tempDir();
    const dir = await ensureManagedLocusSource(data, { url: upstream, token: "gho_secret" });
    expect(dir).toBe(join(data, "locus-source"));
    const gitConfig = execFileSync("git", ["config", "--local", "--list"], { cwd: dir }).toString();
    expect(gitConfig).not.toContain("gho_secret");
    await writeFile(join(upstream, "NEW.md"), "x");
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qam",
        "x",
        "--allow-empty",
      ],
      { cwd: upstream },
    );
    execFileSync("git", ["add", "NEW.md"], { cwd: upstream });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "new",
      ],
      { cwd: upstream },
    );
    await ensureManagedLocusSource(data, { url: upstream });
    const head = (cwd: string) =>
      execFileSync("git", ["rev-parse", "HEAD"], { cwd }).toString().trim();
    expect(head(dir)).toBe(head(upstream));
  });

  it("removes a half-made clone and explains the failure", async () => {
    const data = await tempDir();
    await expect(
      ensureManagedLocusSource(data, { url: join(data, "does-not-exist") }),
    ).rejects.toThrow(/Locus source/);
    expect(existsSync(join(data, "locus-source"))).toBe(false);
  });
});

describe("startLocusFix", () => {
  it("starts a Host worktree agent on the Locus source with the failed run's evidence", async () => {
    const repo = await gitRepo(await tempDir());
    const created: Array<{ input: CreateSessionInput; source: string }> = [];
    await startLocusFix(deps(repo, created), { sessionId: "bad", note: "Started after update" });
    expect(created).toHaveLength(1);
    const { input, source } = created[0]!;
    expect(source).toBe(repo);
    expect(input).toMatchObject({
      title: "Fix Locus: Broken run",
      runtime: "host",
      worktree: true,
      startVm: false,
      providerId: "p2",
      model: "m2-large",
    });
    expect(input.prompt).toContain("Guest exec crashed");
    expect(input.prompt).toContain("exec exited 137");
    expect(input.prompt).toContain("Started after update");
    expect(input.prompt).toContain("Locus version: 9.9.9");
    expect(input.prompt).toMatch(/Source checkout: [0-9a-f]{7}/);
  });

  it("prefers the desktop's version, since a packaged server cannot read its own", async () => {
    const repo = await gitRepo(await tempDir());
    const created: Array<{ input: CreateSessionInput; source: string }> = [];
    await startLocusFix(deps(repo, created), { sessionId: "bad", appVersion: "0.36.0" });
    expect(created[0]!.input.prompt).toContain("Locus version: 0.36.0");
  });

  it("uses an explicit provider over the failed agent's", async () => {
    const repo = await gitRepo(await tempDir());
    const created: Array<{ input: CreateSessionInput; source: string }> = [];
    await startLocusFix(deps(repo, created), { sessionId: "bad", providerId: "p1" });
    expect(created[0]!.input).toMatchObject({ providerId: "p1", model: "m1" });
  });

  it("refuses an unknown agent or an empty report", async () => {
    const created: Array<{ input: CreateSessionInput; source: string }> = [];
    await expect(startLocusFix(deps("/x", created), { sessionId: "nope" })).rejects.toThrow(
      /not found/,
    );
    await expect(startLocusFix(deps("/x", created), {})).rejects.toThrow(/Nothing to investigate/);
    expect(created).toHaveLength(0);
  });
});

describe("POST /api/locus-fix", () => {
  it("creates the fixer and is desktop-only", async () => {
    const repo = await gitRepo(await tempDir());
    const created: Array<{ input: CreateSessionInput; source: string }> = [];
    const app = new Hono();
    let peer = "127.0.0.1";
    registerLocusFixRoutes(app, { ...deps(repo, created), peerAddress: () => peer });
    const ok = await app.request("/api/locus-fix", {
      method: "POST",
      body: JSON.stringify({ sessionId: "bad" }),
      headers: { "content-type": "application/json" },
    });
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as AgentSession).id).toBe("fixer");

    peer = "192.168.1.20";
    const denied = await app.request("/api/locus-fix", {
      method: "POST",
      body: JSON.stringify({ sessionId: "bad" }),
      headers: { "content-type": "application/json" },
    });
    expect(denied.status).toBe(403);
    expect(created).toHaveLength(1);
  });
});
