import {
  GAME_STUDIO_PATH,
  emptyGameStudio,
  formatGameStudio,
  parseGameStudio,
  type GameStudioState,
} from "@locus/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { actionError } from "@/lib/actionError";
import { api } from "@/lib/api";
import { HttpError } from "@/lib/net";

/** Long enough for a slider drag to become one write. */
const SAVE_DELAY_MS = 400;

function readStudio(content: string | undefined | null): GameStudioState {
  try {
    return parseGameStudio(content ? JSON.parse(content) : undefined);
  } catch {
    return emptyGameStudio();
  }
}

/**
 * The game's studio record: pins, ghost, key map and seed curve. Changes show at once and are
 * written in order, one file write per pause. A write that fails is reported, not dropped.
 */
export function useGameStudio(sessionId: string | undefined, enabled: boolean) {
  const [loaded, setLoaded] = useState<{ id: string; studio: GameStudioState } | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const waiting = useRef<{ id: string; studio: GameStudioState } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const writes = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const next = waiting.current;
    waiting.current = null;
    if (!next) return;
    writes.current = writes.current
      .then(() => api.saveWorkspaceFile(next.id, GAME_STUDIO_PATH, formatGameStudio(next.studio)))
      .then(
        () => setError((current) => (current?.id === next.id ? null : current)),
        (err: unknown) =>
          setError({ id: next.id, text: actionError(err, "Could not save the studio changes") }),
      );
  }, []);

  useEffect(() => {
    if (!sessionId || !enabled) return;
    const id = sessionId;
    let cancelled = false;
    // A write from a moment ago has to land before this reads the file.
    void writes.current
      .then(() => api.workspaceFile(id, GAME_STUDIO_PATH))
      .then(
        (file) => {
          if (cancelled) return;
          setLoaded({ id, studio: readStudio(file?.content) });
          setError(null);
        },
        (err: unknown) => {
          if (cancelled) return;
          // Starting empty after a failed read would save over the pins that are there.
          if (err instanceof HttpError && err.status !== 404) {
            setError({ id, text: actionError(err, "Could not load the studio") });
          } else {
            setLoaded({ id, studio: emptyGameStudio() });
            setError(null);
          }
        },
      );
    return () => {
      cancelled = true;
      flush();
    };
  }, [sessionId, enabled, attempt, flush]);

  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [flush]);

  const save = useCallback(
    (studio: GameStudioState) => {
      if (!sessionId) return;
      setLoaded({ id: sessionId, studio });
      waiting.current = { id: sessionId, studio };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, SAVE_DELAY_MS);
    },
    [sessionId, flush],
  );

  const studio = loaded && loaded.id === sessionId ? loaded.studio : null;
  const retry = useCallback(() => {
    if (!studio) {
      setAttempt((n) => n + 1);
      return;
    }
    save(studio);
    flush();
  }, [studio, save, flush]);

  return { studio, error: error && error.id === sessionId ? error.text : null, save, retry };
}
