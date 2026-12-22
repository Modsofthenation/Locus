import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  capDesignHistory,
  emptyDesignHistory,
  parseDesignHistory,
  type DesignHistory,
} from "@locus/shared";

/** Canvas undo history lives beside the store, not in the workspace, so promote never copies it. */
export const DESIGN_HISTORY_DIR = "design-history";
/** Request bodies past this are refused (history caps HTML at 4 MiB; JSON adds a little). */
export const MAX_DESIGN_HISTORY_BODY = 6 * 1024 * 1024;

function historyPath(dataDir: string, sessionId: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) throw new Error("Invalid session id");
  return join(dataDir, DESIGN_HISTORY_DIR, `${sessionId}.json`);
}

export async function loadDesignHistory(
  dataDir: string,
  sessionId: string,
): Promise<DesignHistory> {
  try {
    const raw = await readFile(historyPath(dataDir, sessionId), "utf8");
    return parseDesignHistory(JSON.parse(raw));
  } catch (err) {
    if (err instanceof Error && err.message === "Invalid session id") throw err;
    return emptyDesignHistory();
  }
}

const writes = new Map<string, Promise<void>>();

/** Parse, cap, and write atomically. Writes for one session run in order. */
export async function saveDesignHistory(
  dataDir: string,
  sessionId: string,
  raw: unknown,
): Promise<DesignHistory> {
  const path = historyPath(dataDir, sessionId);
  const history = capDesignHistory(parseDesignHistory(raw));
  const work = async () => {
    await mkdir(join(dataDir, DESIGN_HISTORY_DIR), { recursive: true, mode: 0o700 });
    if (!history.steps.length) {
      await rm(path, { force: true });
      return;
    }
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(history), { mode: 0o600 });
    await rename(tmp, path);
  };
  const prev = writes.get(path) ?? Promise.resolve();
  const next = prev.then(work, work);
  writes.set(
    path,
    next.catch(() => undefined),
  );
  await next;
  return history;
}

export async function deleteDesignHistory(dataDir: string, sessionId: string): Promise<void> {
  await rm(historyPath(dataDir, sessionId), { force: true }).catch(() => undefined);
}
