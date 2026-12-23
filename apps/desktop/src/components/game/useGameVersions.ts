import {
  canvasFilesPreviewUrl,
  canvasHttpFrameSrc,
  freezeGame,
  type GameFiles,
} from "@locus/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { actionError } from "@/lib/actionError";
import { api } from "@/lib/api";
import type { GameVersionPage } from "./GameCompareView";
import type { GameChange } from "./useGameSource";

/** A version as one page, or undefined when it needs an address to load its files from. */
function frozen(change: GameChange, files: GameFiles): string | undefined {
  // One page would load today's art for both versions.
  return change.art ? undefined : (freezeGame(files) ?? undefined);
}

/** The pages for the side-by-side view of the last change. */
export function useGameVersions(input: {
  sessionId: string | undefined;
  comparing: GameChange | null;
  paint: (html: string) => string | null | undefined;
  onError: (message: string) => void;
}): { before: GameVersionPage; after: GameVersionPage } | null {
  const { sessionId, comparing } = input;
  const [served, setServed] = useState<{
    change: GameChange;
    before: GameVersionPage;
    after: GameVersionPage;
  } | null>(null);
  const latest = useRef(input);
  latest.current = input;

  // Modules cannot run from a page without an address, so the server hosts both versions.
  useEffect(() => {
    if (!comparing || !sessionId) return;
    if (frozen(comparing, comparing.before) && frozen(comparing, comparing.after)) return;
    let cancelled = false;
    void api
      .setGameCompare(sessionId, { before: comparing.before, after: comparing.after })
      .then(() => {
        if (cancelled) return;
        const page = (side: "before" | "after") =>
          canvasHttpFrameSrc(
            `${canvasFilesPreviewUrl(sessionId)}.locus-version/${side}/?v=${Date.now()}`,
            window.location.origin,
          );
        setServed({ change: comparing, before: page("before"), after: page("after") });
      })
      .catch((err: unknown) => {
        if (!cancelled) latest.current.onError(actionError(err, "Could not compare the versions"));
      });
    return () => {
      cancelled = true;
    };
  }, [comparing, sessionId]);

  return useMemo(() => {
    if (!comparing) return null;
    const paint = (files: GameFiles): GameVersionPage | undefined => {
      const page = frozen(comparing, files);
      const html = page && latest.current.paint(page);
      return html ? { html } : undefined;
    };
    const before = paint(comparing.before);
    const after = paint(comparing.after);
    if (before && after) return { before, after };
    return served?.change === comparing ? served : null;
    // A slider or status change must not restart a replay in progress.
  }, [comparing, served]);
}
