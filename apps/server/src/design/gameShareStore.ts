import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseGameFeedback,
  withGameFeedback,
  type DesignTune,
  type GameBoothNote,
} from "@locus/shared";
import { gameBundleDigest, readGameBundle, writeGameBundle, type GameBundle } from "./gameFiles.js";

/**
 * Shared and pinned game builds and tester feedback. They live beside the store, not in the
 * workspace: the agent cannot change a build people are playing, and testers' names and notes
 * never end up in an export.
 */
export const GAME_SHARE_DIR = "game-share";

export type SharedGameBuild = {
  id: string;
  publishedAt: string;
  digest: string;
  tune?: DesignTune;
};

function shareRoot(dataDir: string, sessionId: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) throw new Error("Invalid session id");
  return join(dataDir, GAME_SHARE_DIR, sessionId);
}

function buildRoot(dataDir: string, sessionId: string, kind: "shared" | "pinned", id: string) {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(id)) throw new Error("Invalid build id");
  return join(shareRoot(dataDir, sessionId), kind, id);
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, path);
}

const queues = new Map<string, Promise<unknown>>();

/** Changes to one session's share folder run in order. */
function inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined);
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return next;
}

export async function sharedGameBuild(
  dataDir: string,
  sessionId: string,
): Promise<SharedGameBuild | undefined> {
  const raw = (await readJson(join(shareRoot(dataDir, sessionId), "shared.json"))) as
    SharedGameBuild | undefined;
  return raw?.id ? raw : undefined;
}

export function sharedGameRoot(dataDir: string, sessionId: string, build: SharedGameBuild): string {
  return buildRoot(dataDir, sessionId, "shared", build.id);
}

/** Replace the shared build. Players keep the old one until the new one is complete. */
export function publishGameBuild(
  dataDir: string,
  sessionId: string,
  bundle: GameBundle,
  tune?: DesignTune,
): Promise<SharedGameBuild> {
  const root = shareRoot(dataDir, sessionId);
  return inOrder(root, async () => {
    const before = await sharedGameBuild(dataDir, sessionId);
    const publishedAt = new Date().toISOString();
    const digest = gameBundleDigest(bundle);
    const build: SharedGameBuild = {
      id: `${Date.now().toString(36)}-${digest}`,
      publishedAt,
      digest,
      tune,
    };
    await writeGameBundle(sharedGameRoot(dataDir, sessionId, build), bundle);
    await writeJson(join(root, "shared.json"), build);
    if (before && before.id !== build.id) {
      await rm(sharedGameRoot(dataDir, sessionId, before), { recursive: true, force: true });
    }
    return build;
  });
}

export function unpublishGameBuild(dataDir: string, sessionId: string): Promise<void> {
  const root = shareRoot(dataDir, sessionId);
  return inOrder(root, async () => {
    await rm(join(root, "shared.json"), { force: true });
    await rm(join(root, "shared"), { recursive: true, force: true });
  });
}

export async function savePinnedGame(
  dataDir: string,
  sessionId: string,
  buildId: string,
  bundle: GameBundle,
): Promise<void> {
  const root = buildRoot(dataDir, sessionId, "pinned", buildId);
  await rm(root, { recursive: true, force: true });
  await writeGameBundle(root, bundle);
}

/** Undefined for builds pinned before Locus kept every file. */
export async function loadPinnedGame(
  dataDir: string,
  sessionId: string,
  buildId: string,
): Promise<GameBundle | undefined> {
  const bundle = await readGameBundle(buildRoot(dataDir, sessionId, "pinned", buildId));
  return bundle["index.html"] ? bundle : undefined;
}

export async function deletePinnedGame(
  dataDir: string,
  sessionId: string,
  buildId: string,
): Promise<void> {
  await rm(buildRoot(dataDir, sessionId, "pinned", buildId), { recursive: true, force: true });
}

/** A fork starts with the same pinned builds, but not the link or its feedback. */
export async function copyPinnedGames(dataDir: string, from: string, to: string): Promise<void> {
  await cp(join(shareRoot(dataDir, from), "pinned"), join(shareRoot(dataDir, to), "pinned"), {
    recursive: true,
  }).catch(() => undefined);
}

function feedbackPath(dataDir: string, sessionId: string): string {
  return join(shareRoot(dataDir, sessionId), "feedback.json");
}

export async function loadGameFeedback(
  dataDir: string,
  sessionId: string,
  legacy: GameBoothNote[] = [],
): Promise<GameBoothNote[]> {
  return parseGameFeedback(await readJson(feedbackPath(dataDir, sessionId)), legacy);
}

export function addGameFeedback(
  dataDir: string,
  sessionId: string,
  note: GameBoothNote,
  legacy: GameBoothNote[] = [],
): Promise<GameBoothNote[]> {
  return inOrder(shareRoot(dataDir, sessionId), async () => {
    const notes = withGameFeedback(await loadGameFeedback(dataDir, sessionId, legacy), note);
    await writeJson(feedbackPath(dataDir, sessionId), { version: 1, notes });
    return notes;
  });
}

export function markGameFeedback(
  dataDir: string,
  sessionId: string,
  noteId: string,
  done: boolean,
  legacy: GameBoothNote[] = [],
): Promise<GameBoothNote[]> {
  return inOrder(shareRoot(dataDir, sessionId), async () => {
    const notes = await loadGameFeedback(dataDir, sessionId, legacy);
    if (!notes.some((note) => note.id === noteId)) throw new Error("Feedback not found");
    const next = notes.map((note) =>
      note.id === noteId ? { ...note, done: done || undefined } : note,
    );
    await writeJson(feedbackPath(dataDir, sessionId), { version: 1, notes: next });
    return next;
  });
}

type GameTurnSlot = "a" | "b";
/** The newest saved version, and the one before it. */
type GameTurns = { last?: GameTurnSlot; digests: Partial<Record<GameTurnSlot, string>> };

const OTHER_SLOT = { a: "b", b: "a" } as const;

function turnRoot(dataDir: string, sessionId: string): string {
  return join(shareRoot(dataDir, sessionId), "turn");
}

async function readTurns(root: string): Promise<GameTurns> {
  const raw = (await readJson(join(root, "turn.json"))) as GameTurns | undefined;
  return raw?.digests ? raw : { digests: {} };
}

async function saveTurn(root: string, turns: GameTurns, bundle: GameBundle): Promise<void> {
  // Write over the older of the two. The newer one stays until this one is complete.
  const slot = turns.last ? OTHER_SLOT[turns.last] : "a";
  await rm(join(root, slot), { recursive: true, force: true });
  await writeGameBundle(join(root, slot), bundle);
  await writeJson(join(root, "turn.json"), {
    last: slot,
    digests: { ...turns.digests, [slot]: gameBundleDigest(bundle) },
  } satisfies GameTurns);
}

/** Keep the game as it is before a turn. A turn that starts from a saved version adds nothing. */
export function saveGameTurn(
  dataDir: string,
  sessionId: string,
  bundle: GameBundle,
): Promise<void> {
  const root = turnRoot(dataDir, sessionId);
  return inOrder(root, async () => {
    const turns = await readTurns(root);
    if (turns.last && turns.digests[turns.last] === gameBundleDigest(bundle)) return;
    await saveTurn(root, turns, bundle);
  });
}

/**
 * The latest saved version that differs from the game as it is now. `latest` is false when the
 * last turn changed nothing, so the difference comes from the turn before it.
 */
export async function gameBeforeTurn(
  dataDir: string,
  sessionId: string,
  current: GameBundle,
): Promise<{ bundle: GameBundle; latest: boolean } | undefined> {
  const root = turnRoot(dataDir, sessionId);
  const turns = await readTurns(root);
  if (!turns.last) return undefined;
  const now = gameBundleDigest(current);
  for (const slot of [turns.last, OTHER_SLOT[turns.last]]) {
    const digest = turns.digests[slot];
    if (!digest || digest === now) continue;
    const bundle = await readGameBundle(join(root, slot));
    if (bundle["index.html"]) return { bundle, latest: slot === turns.last };
  }
  return undefined;
}

export async function deleteGameShare(dataDir: string, sessionId: string): Promise<void> {
  const root = shareRoot(dataDir, sessionId);
  await inOrder(root, () => rm(root, { recursive: true, force: true })).catch(() => undefined);
}
