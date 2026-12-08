import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  firstRunReport,
  markFirstRun,
  parseFirstRun,
  type FirstRunMark,
  type FirstRunReport,
  type FirstRunTimes,
} from "@locus/shared";
import { replaceFile } from "./atomic.js";

const queues = new Map<string, Promise<unknown>>();

function firstRunPath(dataDir: string): string {
  return join(dataDir, "first-run.json");
}

export async function loadFirstRun(dataDir: string): Promise<FirstRunTimes> {
  try {
    return parseFirstRun(JSON.parse(await readFile(firstRunPath(dataDir), "utf8")) as unknown);
  } catch {
    return {};
  }
}

/** Record `key` in `<dataDir>/first-run.json` the first time only. Never throws. */
export function markFirstRunAt(
  dataDir: string,
  key: FirstRunMark,
  at: string = new Date().toISOString(),
): Promise<void> {
  const path = firstRunPath(dataDir);
  const next = (queues.get(path) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const current = await loadFirstRun(dataDir);
      const marked = markFirstRun(current, key, at);
      if (marked !== current) await replaceFile(path, `${JSON.stringify(marked, null, 2)}\n`);
    })
    .catch(() => undefined);
  queues.set(path, next);
  return next;
}

export async function loadFirstRunReport(dataDir: string): Promise<FirstRunReport> {
  return firstRunReport(await loadFirstRun(dataDir));
}
