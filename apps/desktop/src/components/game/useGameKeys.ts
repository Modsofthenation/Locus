import { useEffect, useRef } from "react";

function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  );
}

/** Keys on the canvas: straight to the game in Play, shortcuts otherwise. */
export function useGameKeys(input: {
  enabled: boolean;
  playing: boolean;
  paused: boolean;
  canStepBack: boolean;
  post: (payload: Record<string, unknown>) => void;
  onExit: () => void;
  onPause: () => void;
  onDebug: () => void;
  onMute: () => void;
}) {
  const latest = useRef(input);
  latest.current = input;

  useEffect(() => {
    if (!input.enabled) return;
    function onKey(event: KeyboardEvent) {
      const game = latest.current;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const down = event.type === "keydown";
      if (game.playing) {
        if (event.key === "Escape") {
          event.preventDefault();
          game.onExit();
          return;
        }
        if (typing(event.target)) return;
        event.preventDefault();
        if (game.paused && down && (event.code === "Comma" || event.code === "Period")) {
          if (event.code === "Period") game.post({ type: "locus-game-step", dir: 1 });
          else if (game.canStepBack) game.post({ type: "locus-game-step", dir: -1 });
          return;
        }
        game.post({ type: "locus-game-input", code: event.code, key: event.key, down });
        return;
      }
      if (!down || typing(event.target)) return;
      const shortcuts: Record<string, () => void> = {
        r: () => game.post({ type: "locus-game-reset" }),
        p: game.onPause,
        d: game.onDebug,
        m: game.onMute,
      };
      const action = shortcuts[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      action();
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  }, [input.enabled]);
}
