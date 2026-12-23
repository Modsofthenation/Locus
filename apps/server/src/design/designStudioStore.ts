import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  MAX_STUDIO_SNAPSHOTS,
  STUDIO_CONFLICT,
  parseStudioSnapshot,
  parseStudioWorkspace,
  type StudioComponent,
  type StudioWorkspace,
} from "@locus/shared";

/** Studio drafts live beside the store, not in the workspace, so promote never copies them. */
export const DESIGN_STUDIO_DIR = "design-studio";
const COMPONENTS_FILE = "design-components.json";

export class StudioConflictError extends Error {
  constructor() {
    super(STUDIO_CONFLICT);
  }
}

function studioPath(dataDir: string, sessionId: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) throw new Error("Invalid session id");
  return join(dataDir, DESIGN_STUDIO_DIR, `${sessionId}.json`);
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, path);
}

const queues = new Map<string, Promise<unknown>>();

/** Run read-check-write work for one file in order. */
function inOrder<T>(path: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(path) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined);
  queues.set(path, settled);
  void settled.then(() => {
    if (queues.get(path) === settled) queues.delete(path);
  });
  return next;
}

export async function loadDesignStudio(
  dataDir: string,
  sessionId: string,
): Promise<StudioWorkspace | null> {
  const raw = await readJson(studioPath(dataDir, sessionId));
  if (raw === undefined) return null;
  const parsed = parseStudioWorkspace(raw);
  // Reporting "no draft" here would let the next autosave replace a file someone could recover.
  if (!parsed) throw new Error("The saved Studio draft could not be read");
  return parsed;
}

/** Save when the caller started from the stored revision; otherwise throw StudioConflictError. */
export async function saveDesignStudio(
  dataDir: string,
  sessionId: string,
  raw: unknown,
): Promise<string> {
  const path = studioPath(dataDir, sessionId);
  const next = parseStudioWorkspace(raw);
  if (!next) throw new Error("Invalid Studio draft");
  return inOrder(path, async () => {
    const current = await loadDesignStudio(dataDir, sessionId);
    if ((current?.revision ?? "") !== next.revision) throw new StudioConflictError();
    const revision = randomUUID();
    await writeJson(path, { ...next, revision });
    return revision;
  });
}

export async function deleteDesignStudio(dataDir: string, sessionId: string): Promise<void> {
  const path = studioPath(dataDir, sessionId);
  await inOrder(path, () => rm(path, { force: true })).catch(() => undefined);
}

export async function listStudioComponents(dataDir: string): Promise<StudioComponent[]> {
  const raw = await readJson(join(dataDir, COMPONENTS_FILE));
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row: unknown) => {
    const item = parseStudioSnapshot(row);
    const id = (row as { id?: unknown } | null)?.id;
    return item && typeof id === "string" ? [{ ...item, id }] : [];
  });
}

export async function addStudioComponent(
  dataDir: string,
  raw: unknown,
): Promise<StudioComponent[]> {
  const item = parseStudioSnapshot(raw);
  if (!item) throw new Error("Component HTML is required");
  const path = join(dataDir, COMPONENTS_FILE);
  return inOrder(path, async () => {
    const list = [{ ...item, id: randomUUID() }, ...(await listStudioComponents(dataDir))].slice(
      0,
      MAX_STUDIO_SNAPSHOTS,
    );
    await writeJson(path, list);
    return list;
  });
}

export async function removeStudioComponent(
  dataDir: string,
  id: string,
): Promise<StudioComponent[]> {
  const path = join(dataDir, COMPONENTS_FILE);
  return inOrder(path, async () => {
    const list = (await listStudioComponents(dataDir)).filter((item) => item.id !== id);
    await writeJson(path, list);
    return list;
  });
}
