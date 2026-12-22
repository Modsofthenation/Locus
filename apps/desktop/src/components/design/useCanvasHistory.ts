import { useCallback, useEffect, useRef, useState } from "react";
import {
  agentHistoryLabel,
  emptyDesignHistory,
  formatDesignHistorySource,
  moveDesignHistory,
  pushDesignHistory,
  type DesignHistory,
  type DesignHistorySource,
  type DesignPalette,
  type DesignTune,
} from "@locus/shared";
import { api } from "@/lib/api";

/** How long the canvas must sit still before a change becomes a history step. */
export const HISTORY_SETTLE_MS = 700;
const SAVE_DEBOUNCE_MS = 500;

/**
 * Canvas undo history that survives reloads. Every settled change (agent turn, palette, tune,
 * text / style / token edit) becomes a labeled step; the list is saved per session on the server.
 *
 * Callers `mark()` what they are about to change so the next settled step gets that label;
 * anything unmarked that settles after a turn is labeled from the prompt that started it.
 */
export function useCanvasHistory(opts: {
  sessionId?: string;
  enabled: boolean;
  html: string | null;
  palette: DesignPalette;
  tune?: DesignTune;
  turning: boolean;
  lastPrompt?: string;
}) {
  const { sessionId, enabled, html, palette, tune, turning, lastPrompt } = opts;
  const [history, setHistory] = useState<DesignHistory>(emptyDesignHistory);
  const historyRef = useRef(history);
  historyRef.current = history;
  const [loadedFor, setLoadedFor] = useState<string | undefined>();
  const loaded = Boolean(sessionId && loadedFor === sessionId);
  const pending = useRef<{ source: DesignHistorySource; label: string } | null>(null);
  /** True while a restore writes file, palette, and tune; partial states are not steps. */
  const restoring = useRef(false);
  const savedRef = useRef<DesignHistory | null>(null);
  const promptRef = useRef(lastPrompt);
  promptRef.current = lastPrompt;

  useEffect(() => {
    setHistory(emptyDesignHistory());
    setLoadedFor(undefined);
    pending.current = null;
    restoring.current = false;
    savedRef.current = null;
    if (!sessionId || !enabled) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => api.designHistory(sessionId))
      .then((stored) => {
        if (cancelled) return;
        const next = stored && Array.isArray(stored.steps) ? stored : emptyDesignHistory();
        savedRef.current = next;
        setHistory(next);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadedFor(sessionId);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, enabled]);

  // Record settled canvas states. Streaming turns are skipped until they end.
  useEffect(() => {
    if (!loaded || !enabled || turning || !html?.trim()) return;
    const id = window.setTimeout(() => {
      if (restoring.current) return;
      setHistory((current) => {
        const first = current.steps.length === 0;
        const mark = pending.current;
        pending.current = null;
        const source: DesignHistorySource = first ? "initial" : (mark?.source ?? "agent");
        const label = first
          ? formatDesignHistorySource("initial")
          : (mark?.label ?? agentHistoryLabel(promptRef.current));
        return pushDesignHistory(current, { html, palette, tune, label, source });
      });
    }, HISTORY_SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [loaded, enabled, turning, html, palette, tune]);

  // Persist after changes settle.
  useEffect(() => {
    if (!loaded || !sessionId || history === savedRef.current) return;
    const id = window.setTimeout(() => {
      savedRef.current = history;
      void Promise.resolve()
        .then(() => api.saveDesignHistory(sessionId, history))
        .catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [history, loaded, sessionId]);

  /** Label the next settled change. */
  const mark = useCallback((source: DesignHistorySource, label?: string) => {
    pending.current = { source, label: label ?? formatDesignHistorySource(source) };
  }, []);

  /** Point at another step before writing it to the canvas, so it is not recorded again. */
  const moveTo = useCallback((at: number) => {
    const next = moveDesignHistory(historyRef.current, at);
    historyRef.current = next;
    pending.current = null;
    restoring.current = true;
    setHistory(next);
    return next.steps[at];
  }, []);

  /** Call when a restore has finished writing. */
  const doneRestoring = useCallback(() => {
    restoring.current = false;
  }, []);

  return {
    history,
    historyRef,
    loaded,
    mark,
    moveTo,
    doneRestoring,
    canUndo: history.at >= 1,
    canRedo: history.at >= 0 && history.at < history.steps.length - 1,
  };
}
