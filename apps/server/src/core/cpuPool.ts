import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
  runCpuTaskHere,
  type CpuTaskInput,
  type CpuTaskName,
  type CpuTaskOutput,
} from "./cpuTasks.js";

/**
 * A small pool of worker threads for CPU-bound control-plane work (`cpuTasks.ts`).
 *
 * The control plane is one Node event loop: a long synchronous job there stalls every HTTP
 * request, WebSocket stream and agent turn at once. Jobs sent here run on their own threads, and
 * several can run side by side when parallel attempts each build an index at the same time.
 *
 * Workers start on first use and exit after `IDLE_MS` without work, so an idle app holds none.
 * When a worker cannot start (no worker script, `LOCUS_CPU_WORKERS=0`) or dies mid-job, the job
 * runs inline on the main thread instead, so callers never have to handle "no pool".
 */

/** Terminate a worker after this long without a job. */
const IDLE_MS = 30_000;
/** Hard cap: these jobs are I/O-heavy too, and each worker holds its own heap. */
const MAX_WORKERS = 4;
/** After this many workers die unexpectedly, stop starting new ones for this process. */
const MAX_WORKER_FAILURES = 3;

type Job = {
  kind: CpuTaskName;
  input: unknown;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
};

type Slot = {
  worker: Worker;
  job?: Job & { id: number };
  idle?: NodeJS.Timeout;
};

type WorkerReply =
  | { id: number; ok: true; value: unknown }
  | {
      id: number;
      ok: false;
      error: { name?: string; message: string; stack?: string; code?: unknown };
    };

export type CpuPoolStats = {
  /** Workers this process may run; 0 means every job runs inline. */
  size: number;
  workers: number;
  busy: number;
  queued: number;
  workerRuns: number;
  inlineRuns: number;
  workerFailures: number;
};

const slots: Slot[] = [];
const queue: Job[] = [];
let seq = 0;
let workerRuns = 0;
let inlineRuns = 0;
let workerFailures = 0;
let entryCache: { url: URL; execArgv?: string[] } | null | undefined;

/**
 * How many workers to run. `LOCUS_CPU_WORKERS` overrides it (0 turns the pool off). Tests run
 * inline unless they set it, so the suite does not start a thread per index build.
 */
export function cpuPoolSize(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LOCUS_CPU_WORKERS?.trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n)) return Math.max(0, Math.min(MAX_WORKERS, Math.floor(n)));
  }
  if (env.VITEST) return 0;
  return Math.max(1, Math.min(MAX_WORKERS, availableParallelism() - 1));
}

/** Parent flags a worker can take: drop debugger flags and ones that only apply to `-e` input. */
export function workerSafeExecArgv(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (/^--inspect(-brk|-port|-wait)?(=|$)/.test(arg) || /^--debug-port(=|$)/.test(arg)) continue;
    if (arg.startsWith("--input-type")) {
      if (arg === "--input-type") i += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

/**
 * Locate the worker script. The desktop bundle ships `cpuWorker.mjs` beside the control plane's
 * `index.mjs`; from source the `.ts` entry runs through the tsx loader.
 */
function workerEntry(): { url: URL; execArgv?: string[] } | undefined {
  if (entryCache !== undefined) return entryCache ?? undefined;
  entryCache = null;
  const bundled = new URL("./cpuWorker.mjs", import.meta.url);
  if (bundled.protocol === "file:" && existsSync(fileURLToPath(bundled))) {
    // The bundle needs no loader, and inherited flags such as --inspect would clash with the parent.
    entryCache = { url: bundled, execArgv: [] };
    return entryCache;
  }
  const source = new URL("./cpuWorker.ts", import.meta.url);
  if (source.protocol !== "file:" || !existsSync(fileURLToPath(source))) return undefined;
  // Under `tsx`, workers inherit its loader through execArgv. Elsewhere (vitest), add it.
  const inherited = workerSafeExecArgv(process.execArgv);
  if (inherited.some((arg) => arg.includes("tsx"))) {
    entryCache = { url: source, execArgv: inherited };
    return entryCache;
  }
  try {
    const tsx = createRequire(import.meta.url).resolve("tsx");
    entryCache = { url: source, execArgv: [...inherited, "--import", pathToFileURL(tsx).href] };
  } catch {
    /* no loader: run inline */
  }
  return entryCache ?? undefined;
}

function rebuildError(error: Extract<WorkerReply, { ok: false }>["error"]): Error {
  const err = new Error(error.message);
  if (error.name) err.name = error.name;
  if (error.stack) err.stack = error.stack;
  if (error.code !== undefined) (err as Error & { code?: unknown }).code = error.code;
  return err;
}

function runInline(job: Job): void {
  inlineRuns += 1;
  runCpuTaskHere(job.kind, job.input as never, { inline: true }).then(job.resolve, job.reject);
}

function markIdle(slot: Slot): void {
  slot.worker.unref();
  clearTimeout(slot.idle);
  slot.idle = setTimeout(() => {
    if (slot.job) return;
    removeSlot(slot);
    void slot.worker.terminate();
  }, IDLE_MS);
  slot.idle.unref();
}

function removeSlot(slot: Slot): void {
  clearTimeout(slot.idle);
  const at = slots.indexOf(slot);
  if (at >= 0) slots.splice(at, 1);
}

/** A worker died or failed to load: run its job inline and stop using it. */
function failSlot(slot: Slot): void {
  if (!slots.includes(slot)) return;
  removeSlot(slot);
  workerFailures += 1;
  const job = slot.job;
  slot.job = undefined;
  void slot.worker.terminate().catch(() => undefined);
  if (job) runInline(job);
  pump();
}

function spawnSlot(): Slot | undefined {
  const entry = workerEntry();
  if (!entry) return undefined;
  let worker: Worker;
  try {
    worker = new Worker(entry.url, {
      ...(entry.execArgv ? { execArgv: entry.execArgv } : {}),
      name: "locus-cpu",
    });
  } catch {
    workerFailures += 1;
    return undefined;
  }
  const slot: Slot = { worker };
  worker.on("message", (reply: WorkerReply) => {
    const job = slot.job;
    if (!job || reply.id !== job.id) return;
    slot.job = undefined;
    workerRuns += 1;
    if (reply.ok) job.resolve(reply.value);
    else job.reject(rebuildError(reply.error));
    markIdle(slot);
    pump();
  });
  worker.on("error", () => failSlot(slot));
  worker.on("exit", () => {
    if (slot.job) failSlot(slot);
    else removeSlot(slot);
  });
  slots.push(slot);
  return slot;
}

function pump(): void {
  while (queue.length) {
    const size = workerFailures >= MAX_WORKER_FAILURES ? 0 : cpuPoolSize();
    let slot = slots.find((s) => !s.job);
    if (!slot && slots.length < size) slot = spawnSlot();
    if (!slot) {
      // No room and nothing running: the pool is off or cannot start, so drain inline.
      if (!slots.some((s) => s.job)) {
        for (const job of queue.splice(0)) runInline(job);
      }
      return;
    }
    const job = queue.shift()!;
    clearTimeout(slot.idle);
    slot.job = { ...job, id: (seq += 1) };
    slot.worker.ref();
    slot.worker.postMessage({ id: slot.job.id, kind: job.kind, input: job.input });
  }
}

/** Run a CPU-bound job on a worker thread, or inline when no worker is available. */
export function runCpuTask<K extends CpuTaskName>(
  kind: K,
  input: CpuTaskInput<K>,
): Promise<CpuTaskOutput<K>> {
  return new Promise<CpuTaskOutput<K>>((resolve, reject) => {
    queue.push({ kind, input, resolve: resolve as (value: unknown) => void, reject });
    pump();
  });
}

export function cpuPoolStats(): CpuPoolStats {
  return {
    size: workerFailures >= MAX_WORKER_FAILURES ? 0 : cpuPoolSize(),
    workers: slots.length,
    busy: slots.filter((s) => s.job).length,
    queued: queue.length,
    workerRuns,
    inlineRuns,
    workerFailures,
  };
}

/** Stop every worker (on shutdown, and between tests). Running jobs finish inline. */
export async function shutdownCpuPool(): Promise<void> {
  const all = slots.splice(0);
  const pending: Job[] = [];
  for (const slot of all) {
    clearTimeout(slot.idle);
    if (slot.job) pending.push(slot.job);
    slot.job = undefined;
  }
  await Promise.all(all.map((slot) => slot.worker.terminate().catch(() => undefined)));
  for (const job of pending) runInline(job);
  workerFailures = 0;
  entryCache = undefined;
}
