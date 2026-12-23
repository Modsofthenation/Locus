import {
  canvasIframeSandbox,
  formatRunStats,
  parseGameErrors,
  parseGameStats,
  type GameRun,
  type GameRunStats,
} from "@locus/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { canvasFrameSrc, useCanvasFrameHtml } from "@/lib/canvasFrame";

/** A page to show directly, or an address when the game needs one to load its modules. */
export type GameVersionPage = { html: string } | { src: string; isolated: boolean };

type Side = "before" | "after";
type SideState = { ready: boolean; stats?: GameRunStats; errors: string[]; done: boolean };

const START: SideState = { ready: false, errors: [], done: false };

function VersionFrame(props: {
  label: string;
  page: GameVersionPage;
  state: SideState;
  frameRef: React.RefObject<HTMLIFrameElement | null>;
}) {
  const { page } = props;
  const served = "src" in page ? page : undefined;
  useCanvasFrameHtml("html" in page ? page.html : null, props.frameRef);
  return (
    <figure className="game-compare-side">
      <figcaption>
        <strong>{props.label}</strong>{" "}
        <span className="meta">
          {props.state.stats ? formatRunStats(props.state.stats) : "Loading…"}
        </span>
        {props.state.errors.length ? (
          <span className="game-compare-error" title={props.state.errors.join("\n")}>
            {props.state.errors[0]}
          </span>
        ) : null}
      </figcaption>
      <iframe
        ref={props.frameRef}
        title={`${props.label} version`}
        sandbox={canvasIframeSandbox(served?.isolated ?? false)}
        src={served?.src ?? canvasFrameSrc()}
      />
    </figure>
  );
}

/** Both versions of the game side by side, driven by the same seed and inputs. */
export function GameCompareView(props: {
  before: GameVersionPage;
  after: GameVersionPage;
  labels: Record<Side, string>;
  run?: Pick<GameRun, "seed" | "tape">;
  onClose: () => void;
}) {
  const beforeRef = useRef<HTMLIFrameElement | null>(null);
  const afterRef = useRef<HTMLIFrameElement | null>(null);
  const [sides, setSides] = useState<Record<Side, SideState>>({ before: START, after: START });
  const started = useRef(false);
  const run = props.run?.tape.length ? props.run : undefined;

  const post = useCallback((data: Record<string, unknown>) => {
    for (const ref of [beforeRef, afterRef]) ref.current?.contentWindow?.postMessage(data, "*");
  }, []);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const side: Side | undefined =
        event.source && event.source === beforeRef.current?.contentWindow
          ? "before"
          : event.source && event.source === afterRef.current?.contentWindow
            ? "after"
            : undefined;
      const data = event.data as { type?: string; stats?: unknown; errors?: unknown } | null;
      if (!side || !data) return;
      const patch = (next: Partial<SideState>) =>
        setSides((current) => ({ ...current, [side]: { ...current[side], ...next } }));
      if (data.type === "locus-game-errors") {
        patch({ ready: true, errors: parseGameErrors(data.errors) });
      }
      if (data.type === "locus-game-stats") {
        // Keep the result at the end of the replay; the game goes on running after it.
        setSides((current) =>
          current[side].done
            ? current
            : { ...current, [side]: { ...current[side], stats: parseGameStats(data.stats) } },
        );
      }
      if (data.type === "locus-game-replay-done") {
        patch({ done: true, stats: parseGameStats(data.stats) });
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const ready = sides.before.ready && sides.after.ready;
  useEffect(() => {
    if (ready) return;
    const id = window.setInterval(() => post({ type: "locus-game-stats-request" }), 250);
    return () => window.clearInterval(id);
  }, [ready, post]);

  const replay = useCallback(() => {
    if (!run) return;
    setSides((current) => ({
      before: { ...current.before, done: false },
      after: { ...current.after, done: false },
    }));
    post({ type: "locus-game-mute", on: true });
    post({ type: "locus-game-replay", tape: run.tape, seed: run.seed, reset: true });
  }, [run, post]);

  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    replay();
  }, [ready, replay]);

  return (
    <div className="game-compare" data-testid="game-compare">
      <div className="game-compare-bar" role="toolbar" aria-label="Compare versions">
        <span className="meta">
          {run
            ? "Your last run, replayed on both. Games that ignore the seed can still differ."
            : "Play a run first to replay it here. You can also play each side."}
        </span>
        {run ? (
          <button type="button" className="btn small" disabled={!ready} onClick={replay}>
            Replay again
          </button>
        ) : null}
        <button type="button" className="btn small ghost" onClick={props.onClose}>
          Close compare
        </button>
      </div>
      <div className="game-compare-body">
        <VersionFrame
          label={props.labels.before}
          page={props.before}
          state={sides.before}
          frameRef={beforeRef}
        />
        <VersionFrame
          label={props.labels.after}
          page={props.after}
          state={sides.after}
          frameRef={afterRef}
        />
      </div>
    </div>
  );
}
