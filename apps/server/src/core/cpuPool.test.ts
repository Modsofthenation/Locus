import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cpuPoolSize, cpuPoolStats, runCpuTask, shutdownCpuPool } from "./cpuPool.js";
import { runCpuTaskHere, transferablesOf } from "./cpuTasks.js";
import { unpackPostings } from "../workspace/grepIndexBuild.js";

const dirs: string[] = [];
const savedEnv = process.env.LOCUS_CPU_WORKERS;

afterEach(async () => {
  await shutdownCpuPool();
  if (savedEnv === undefined) delete process.env.LOCUS_CPU_WORKERS;
  else process.env.LOCUS_CPU_WORKERS = savedEnv;
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(): Promise<{ root: string; files: string[] }> {
  const root = await mkdtemp(join(tmpdir(), "locus-cpupool-"));
  dirs.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  const files: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    const rel = `src/mod${i}.ts`;
    await writeFile(
      join(root, rel),
      `export function handler${i}(value: number) {\n  return value * ${i};\n}\nexport class Widget${i} {}\n`,
    );
    files.push(rel);
  }
  await writeFile(join(root, "bin.dat"), Buffer.from([0, 1, 2, 3, 0, 9]));
  files.push("bin.dat");
  return { root, files };
}

describe("cpuPoolSize", () => {
  it("honours LOCUS_CPU_WORKERS, caps it, and stays inline under vitest by default", () => {
    expect(cpuPoolSize({ LOCUS_CPU_WORKERS: "0" })).toBe(0);
    expect(cpuPoolSize({ LOCUS_CPU_WORKERS: "2" })).toBe(2);
    expect(cpuPoolSize({ LOCUS_CPU_WORKERS: "99" })).toBe(4);
    expect(cpuPoolSize({ VITEST: "true" })).toBe(0);
    expect(cpuPoolSize({})).toBeGreaterThanOrEqual(1);
    expect(cpuPoolSize({ LOCUS_CPU_WORKERS: "nope" })).toBeGreaterThanOrEqual(1);
  });
});

describe("transferablesOf", () => {
  it("moves only typed arrays that own their whole buffer", () => {
    const own = new Uint32Array(4);
    const view = new Uint32Array(8).subarray(2, 4);
    expect(transferablesOf({ own, view, text: "x" })).toEqual([own.buffer]);
    expect(transferablesOf(undefined)).toEqual([]);
  });
});

describe("runCpuTask", () => {
  it("builds the same grep postings on a worker thread as inline", async () => {
    process.env.LOCUS_CPU_WORKERS = "2";
    const { root, files } = await fixture();
    const inline = await runCpuTaskHere(
      "grepPostings",
      { root, cacheDir: join(root, ".cache-inline"), files },
      { inline: true },
    );
    const before = cpuPoolStats().workerRuns;
    const viaWorker = await runCpuTask("grepPostings", {
      root,
      cacheDir: join(root, ".cache-worker"),
      files,
    });
    expect(cpuPoolStats().workerRuns).toBe(before + 1);
    expect(viaWorker.ids).toBeInstanceOf(Uint32Array);
    expect(viaWorker.gramsPacked).toBe(inline.gramsPacked);
    expect([...viaWorker.counts]).toEqual([...inline.counts]);
    expect([...viaWorker.ids]).toEqual([...inline.ids]);
    const postings = unpackPostings(viaWorker);
    expect([...(postings.get("wid") ?? [])]).toHaveLength(40);
    expect(postings.has("dat")).toBe(false);
  }, 30_000);

  it("runs parallel jobs on separate workers", async () => {
    process.env.LOCUS_CPU_WORKERS = "2";
    const { root, files } = await fixture();
    const results = await Promise.all(
      [0, 1, 2, 3].map((n) =>
        runCpuTask("indexSymbols", {
          root,
          paths: files.filter((f) => f.endsWith(".ts")),
          deadline: Date.now() + 30_000,
        }).then((rows) => ({ n, rows })),
      ),
    );
    const stats = cpuPoolStats();
    expect(stats.workers).toBeLessThanOrEqual(2);
    expect(stats.workerRuns).toBeGreaterThanOrEqual(4);
    for (const { rows } of results) {
      expect(rows).toHaveLength(40);
      const one = rows.find((row) => row.path === "src/mod7.ts");
      expect(one?.read).toBe(true);
      expect(one?.symbols).toEqual(expect.arrayContaining(["handler7", "Widget7"]));
    }
  }, 30_000);

  it("rejects with the worker's error when a job fails", async () => {
    process.env.LOCUS_CPU_WORKERS = "1";
    const { root, files } = await fixture();
    // A cache dir under a regular file cannot be created.
    await expect(
      runCpuTask("grepPostings", { root, cacheDir: join(root, "bin.dat", "cache"), files }),
    ).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(cpuPoolStats().workerFailures).toBe(0);
  }, 30_000);

  it("runs inline when the pool is off", async () => {
    process.env.LOCUS_CPU_WORKERS = "0";
    const { root, files } = await fixture();
    const before = cpuPoolStats().inlineRuns;
    const rows = await runCpuTask("indexSymbols", {
      root,
      paths: files,
      ctagsStdout: "handler3  function  1 src/mod3.ts export function handler3() {\n",
      deadline: Date.now() + 30_000,
    });
    expect(cpuPoolStats().inlineRuns).toBe(before + 1);
    expect(cpuPoolStats().workers).toBe(0);
    expect(rows.find((row) => row.path === "src/mod3.ts")).toMatchObject({
      symbols: ["handler3"],
      read: false,
    });
    // Binary files are skipped.
    expect(rows.some((row) => row.path === "bin.dat")).toBe(false);
  });

  it("stops reading files once the deadline has passed", async () => {
    const { root, files } = await fixture();
    const rows = await runCpuTask("indexSymbols", { root, paths: files, deadline: Date.now() - 1 });
    expect(rows).toEqual([]);
  });
});
