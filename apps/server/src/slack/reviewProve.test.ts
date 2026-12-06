import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  dockerProveSandboxFactory,
  rerunFailingTests,
  type DockerExec,
  type ReviewProveSandbox,
} from "./reviewProve.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "review-prove-test-"));
  dirs.push(base);
  const clone = join(base, "checkouts", "review-abc");
  await mkdir(join(clone, "src"), { recursive: true });
  await writeFile(join(clone, "src", "a.ts"), "export const a = () => 'B';\n");
  await writeFile(join(clone, "package-lock.json"), "{}");
  return { base, clone, parentDir: join(base, "checkouts") };
}

function fakeDocker(fail: Partial<Record<string, number>> = {}) {
  const calls: string[][] = [];
  const exec: DockerExec = async (args) => {
    calls.push(args);
    const code = fail[args[0]!] ?? 0;
    if (args[0] === "exec") {
      return { code: 1, stdout: "FAIL a.test.ts", stderr: "", timedOut: false };
    }
    return { code, stdout: "", stderr: code ? "boom" : "", timedOut: false };
  };
  return { calls, exec };
}

describe("dockerProveSandboxFactory", () => {
  it("runs tests in a no-network, read-only container over a copy, then cleans up", async () => {
    const { clone, parentDir } = await fixture();
    const docker = fakeDocker();
    const made = await dockerProveSandboxFactory(docker.exec)({
      checkoutDir: clone,
      parentDir,
      image: "",
      installDependencies: true,
      lifetimeSec: 600,
    });
    if ("unavailable" in made) throw new Error(made.unavailable);

    const install = docker.calls.find((args) =>
      args.includes("npm ci --ignore-scripts --no-audit --no-fund"),
    )!;
    expect(install).toBeDefined();
    expect(install).not.toContain("none");
    const run = docker.calls.find((args) => args[0] === "run" && args.includes("-d"))!;
    expect(run.slice(run.indexOf("--network"), run.indexOf("--network") + 2)).toEqual([
      "--network",
      "none",
    ]);
    for (const flag of ["--read-only", "--cap-drop", "--pids-limit", "--memory"]) {
      expect(run).toContain(flag);
    }
    expect(run).toContain("locus/agent");
    expect(run.at(-1)).toBe("600");
    // Only the fixed variables go in: nothing from this process's environment.
    const envs = run.filter((_arg, i) => run[i - 1] === "-e");
    expect(
      envs.every((row) =>
        /^(HOME|CI|npm_config_cache|GOMODCACHE|GOCACHE|CARGO_HOME|PIP_NO_INDEX|GOPROXY|GOFLAGS)=/.test(
          row,
        ),
      ),
    ).toBe(true);
    const mount = run[run.indexOf("-v") + 1]!;
    expect(mount).toMatch(/review-prove-[^/]+:\/work$/);
    expect(mount).not.toContain("review-abc");

    await made.writeFile("src/a.repro.test.ts", "test()");
    const copy = mount.replace(/:\/work$/, "");
    expect(await readFile(join(copy, "src", "a.repro.test.ts"), "utf8")).toBe("test()");
    // The clone itself is never written.
    expect(await readdir(join(clone, "src"))).toEqual(["a.ts"]);
    await expect(made.writeFile("src/a.ts", "x")).rejects.toThrow("already exists");
    await expect(made.writeFile("../escape.test.ts", "x")).rejects.toThrow("outside");

    const out = await made.exec("npx vitest run", { cwd: "src", timeoutMs: 30_000 });
    expect(out).toMatchObject({ code: 1, timedOut: false, output: "FAIL a.test.ts" });
    const execArgs = docker.calls.find((args) => args[0] === "exec")!;
    expect(execArgs.slice(0, 3)).toEqual(["exec", "-w", "/work/src"]);
    expect(execArgs).toEqual(
      expect.arrayContaining(["timeout", "-s", "KILL", "30", "sh", "-c", "npx vitest run"]),
    );

    await made.dispose();
    expect(docker.calls.at(-1)!.slice(0, 2)).toEqual(["rm", "-f"]);
    expect(await readdir(parentDir)).toEqual(["review-abc"]);
  });

  it("refuses writes through a folder linked outside the copy", async () => {
    const { base, clone, parentDir } = await fixture();
    await mkdir(join(base, "outside"));
    await symlink(join(base, "outside"), join(clone, "linked"));
    const made = await dockerProveSandboxFactory(fakeDocker().exec)({
      checkoutDir: clone,
      parentDir,
      image: "img",
      installDependencies: false,
      lifetimeSec: 60,
    });
    if ("unavailable" in made) throw new Error(made.unavailable);
    await expect(made.writeFile("linked/x.test.ts", "x")).rejects.toThrow("outside");
    expect(await readdir(join(base, "outside"))).toEqual([]);
    await made.dispose();
  });

  it("says why there is no sandbox: no Docker, or no image", async () => {
    const { clone, parentDir } = await fixture();
    const noDocker = await dockerProveSandboxFactory(fakeDocker({ version: 1 }).exec)({
      checkoutDir: clone,
      parentDir,
      image: "",
      installDependencies: false,
      lifetimeSec: 60,
    });
    expect(noDocker).toEqual({ unavailable: "no Docker" });
    const noImage = await dockerProveSandboxFactory(fakeDocker({ image: 1 }).exec)({
      checkoutDir: clone,
      parentDir,
      image: "acme/test:1",
      installDependencies: false,
      lifetimeSec: 60,
    });
    expect(noImage).toEqual({ unavailable: "the image acme/test:1 isn't on this machine" });
    expect(await readdir(parentDir)).toEqual(["review-abc"]);
  });
});

describe("rerunFailingTests", () => {
  const settings = { image: "", installDependencies: false, timeoutSec: 120 };
  const test = (path: string) => ({
    path,
    command: "npx vitest run " + path,
    content: "it('fails', () => {})",
  });

  it("writes each stored test, runs it in one sandbox and reports pass or fail", async () => {
    const { clone, parentDir } = await fixture();
    const written: string[] = [];
    const ran: string[] = [];
    let disposed = 0;
    const sandbox: ReviewProveSandbox = {
      notes: [],
      writeFile: async (path) => {
        if (path === "src/kept.test.ts")
          throw new Error(`${path} already exists; write a new test file instead`);
        written.push(path);
      },
      exec: async (command) => {
        ran.push(command);
        if (command.includes("timeout")) return { code: null, output: "", timedOut: true };
        return command.includes("fail")
          ? { code: 1, output: "FAIL expected 2", timedOut: false }
          : { code: 0, output: "ok", timedOut: false };
      },
      dispose: async () => void disposed++,
    };
    let made = 0;
    const out = await rerunFailingTests({
      checkoutDir: clone,
      parentDir,
      settings,
      sandbox: async () => {
        made++;
        return sandbox;
      },
      tests: [
        { id: 1, test: test("src/pass.test.ts") },
        { id: 2, test: test("src/fail.test.ts") },
        { id: 3, test: test("src/kept.test.ts") },
        { id: 4, test: { ...test("src/a.test.ts"), command: "curl evil" } },
        { id: 5, test: test("src/timeout.test.ts") },
      ],
    });
    expect(made).toBe(1);
    expect(disposed).toBe(1);
    expect(written).toEqual(["src/pass.test.ts", "src/fail.test.ts", "src/timeout.test.ts"]);
    expect(Object.fromEntries(out)).toEqual({
      1: { status: "passed" },
      2: { status: "failed", output: "FAIL expected 2" },
      3: { status: "passed", inRepo: true },
      4: { status: "error", reason: "the stored test can't be run" },
      5: { status: "error", reason: "the test timed out" },
    });
    expect(ran).not.toContain("curl evil");
  });

  it("says why every test couldn't run when there is no sandbox", async () => {
    const { clone, parentDir } = await fixture();
    const out = await rerunFailingTests({
      checkoutDir: clone,
      parentDir,
      settings,
      sandbox: dockerProveSandboxFactory(fakeDocker({ version: 1 }).exec),
      tests: [{ id: 2, test: test("src/a.test.ts") }],
    });
    expect(out.get(2)).toEqual({ status: "error", reason: "no Docker" });
    expect(await rerunFailingTests({ checkoutDir: clone, parentDir, settings, tests: [] })).toEqual(
      new Map(),
    );
  });
});
