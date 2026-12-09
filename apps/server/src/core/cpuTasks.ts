import { buildGrepPostings, type GrepPostingsInput } from "../workspace/grepIndexBuild.js";
import { indexSymbols, type IndexSymbolsInput } from "../workspace/repoIndexSymbols.js";

/**
 * CPU-bound jobs the control plane can run off its event loop (see `cpuPool.ts`). Every handler
 * also runs inline on the main thread when no worker is available, so each one must work in both
 * places: `inline` tells it to yield to the event loop now and then.
 *
 * Only add work here that is CPU-heavy *and* has small inputs and outputs (or typed-array outputs,
 * which move without a copy). Copying a large object to a worker costs about as much as the work.
 */
export type CpuTaskOpts = { inline: boolean };

export const cpuTasks = {
  grepPostings: (input: GrepPostingsInput, opts: CpuTaskOpts) => buildGrepPostings(input, opts),
  indexSymbols: (input: IndexSymbolsInput, opts: CpuTaskOpts) => indexSymbols(input, opts),
};

export type CpuTaskName = keyof typeof cpuTasks;
export type CpuTaskInput<K extends CpuTaskName> = Parameters<(typeof cpuTasks)[K]>[0];
export type CpuTaskOutput<K extends CpuTaskName> = Awaited<ReturnType<(typeof cpuTasks)[K]>>;

export function isCpuTaskName(kind: unknown): kind is CpuTaskName {
  return typeof kind === "string" && Object.hasOwn(cpuTasks, kind);
}

export function runCpuTaskHere<K extends CpuTaskName>(
  kind: K,
  input: CpuTaskInput<K>,
  opts: CpuTaskOpts,
): Promise<CpuTaskOutput<K>> {
  const handler = cpuTasks[kind] as (
    i: CpuTaskInput<K>,
    o: CpuTaskOpts,
  ) => Promise<CpuTaskOutput<K>>;
  return handler(input, opts);
}

/**
 * Typed-array buffers in a result's top-level fields that can be moved to the main thread instead
 * of copied. Only views that own their whole buffer qualify: a pooled Buffer shares its backing
 * store with unrelated data, and transferring it would detach that too.
 */
export function transferablesOf(value: unknown): ArrayBuffer[] {
  if (!value || typeof value !== "object") return [];
  const out = new Set<ArrayBuffer>();
  for (const field of Object.values(value)) {
    if (!ArrayBuffer.isView(field)) continue;
    const buf = field.buffer;
    if (!(buf instanceof ArrayBuffer)) continue;
    if (field.byteOffset !== 0 || field.byteLength !== buf.byteLength) continue;
    out.add(buf);
  }
  return [...out];
}
