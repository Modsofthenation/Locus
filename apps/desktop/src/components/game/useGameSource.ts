import {
  GAME_CONTENT_FILES,
  changedGameFiles,
  gameControlSupport,
  readGameScripts,
  type GameControlSupport,
  type GameFiles,
} from "@locus/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";

/** What the last turn did to the game: both versions, so the operator can compare or go back. */
export type GameChange = {
  before: GameFiles;
  after: GameFiles;
  paths: string[];
  /** The server kept every file from before the turn, so going back covers art and new files. */
  complete?: boolean;
  /** Something other than a script or content file changed. */
  art?: boolean;
  /** The operator put the earlier version back; `before` is the agent's version. */
  reverted?: boolean;
};

async function readGameFiles(id: string, html: string): Promise<GameFiles> {
  const read = (path: string) =>
    Promise.resolve()
      .then(() => api.workspaceFile(id, path))
      .then((file) => file?.content)
      .catch(() => undefined);
  const page = (await read("index.html")) || html;
  const files: GameFiles = { "index.html": page, ...(await readGameScripts(read, page)) };
  await Promise.all(
    Object.values(GAME_CONTENT_FILES).map(async (path) => {
      const body = await read(path);
      if (body != null) files[path] = body;
    }),
  );
  return files;
}

/** What the server kept from before the turn. Undefined when it keeps nothing for this session. */
async function turnPaths(id: string): Promise<string[] | undefined> {
  try {
    const turn = await api.gameTurnChange(id);
    return turn.saved ? turn.paths : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The game's files as of the last idle moment. Read between turns only, so the copy from before
 * a turn is still there when the turn ends.
 */
export function useGameSource(input: {
  sessionId: string | undefined;
  enabled: boolean;
  working: boolean;
  html: string | null | undefined;
}) {
  const { sessionId, enabled, working, html } = input;
  const [loaded, setLoaded] = useState<{ id: string; files: GameFiles } | null>(null);
  const [change, setChange] = useState<GameChange | null>(null);
  const [nonce, setNonce] = useState(0);
  const [artVersion, setArtVersion] = useState(0);
  const reverting = useRef(false);
  const last = useRef<{ id: string; files: GameFiles } | null>(null);
  const turnRan = useRef(false);

  useEffect(() => {
    last.current = null;
    turnRan.current = false;
    setLoaded(null);
    setChange(null);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId || !enabled) return;
    if (working) {
      turnRan.current = true;
      return;
    }
    if (!html?.trim() || reverting.current) return;
    let cancelled = false;
    void Promise.all([
      readGameFiles(sessionId, html),
      turnRan.current ? turnPaths(sessionId) : undefined,
    ]).then(([files, saved]) => {
      if (cancelled) return;
      const before = last.current?.id === sessionId ? last.current.files : undefined;
      const paths = saved?.length ? saved : before ? changedGameFiles(before, files) : [];
      if (before && paths.length) {
        const art = paths.some((path) => before[path] == null && files[path] == null);
        // Edits made between turns make the stored comparison out of date.
        setChange(
          turnRan.current
            ? { before, after: files, paths, complete: Boolean(saved?.length), art }
            : null,
        );
        if (art) setArtVersion((n) => n + 1);
      }
      turnRan.current = false;
      last.current = { id: sessionId, files };
      setLoaded(last.current);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionId, enabled, working, html, nonce]);

  const files = loaded && loaded.id === sessionId ? loaded.files : undefined;
  const support = useMemo<GameControlSupport | undefined>(
    () => (files ? gameControlSupport(Object.values(files).join("\n")) : undefined),
    [files],
  );
  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const dismiss = useCallback(() => setChange(null), []);

  /** Write the earlier version back. The replaced version is kept, so this can be undone. */
  async function revert(): Promise<string | undefined> {
    if (!sessionId || !change) return undefined;
    const target = change;
    if (target.complete) {
      const id = sessionId;
      // The page update arrives on its own; reading it as an edit would drop this comparison.
      reverting.current = true;
      try {
        const { html: page } = await api.revertGameTurn(id);
        const files = await readGameFiles(id, page);
        if (last.current && last.current.id !== id) return undefined;
        last.current = { id, files };
        setLoaded(last.current);
        setChange({ ...target, before: target.after, after: files, reverted: !target.reverted });
        if (target.art) setArtVersion((n) => n + 1);
        return page;
      } finally {
        reverting.current = false;
      }
    }
    for (const path of target.paths) {
      const body = target.before[path];
      if (body != null) await api.saveWorkspaceFile(sessionId, path, body);
    }
    if (last.current && last.current.id !== sessionId) return undefined;
    last.current = { id: sessionId, files: { ...target.after, ...target.before } };
    setLoaded(last.current);
    setChange({
      before: target.after,
      after: target.before,
      paths: target.paths,
      reverted: !target.reverted,
    });
    return target.before["index.html"];
  }

  return { files, support, change, artVersion, refresh, dismiss, revert };
}
