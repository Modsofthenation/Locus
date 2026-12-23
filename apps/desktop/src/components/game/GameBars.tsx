import type { GameChange } from "./useGameSource";

export function GameErrorBar(props: {
  errors: string[];
  onFix: () => void;
  onDismiss: () => void;
}) {
  const more = props.errors.length - 1;
  return (
    <div className="game-bar is-bad" role="alert">
      <span>
        <strong>The game hit an error.</strong> {props.errors[0]}
        {more > 0 ? ` (and ${more} more)` : ""}
      </span>
      <button type="button" className="btn small" onClick={props.onFix}>
        Fix error
      </button>
      <button type="button" className="btn small ghost" onClick={props.onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

export function GameUpdateBar(props: { onLoad: () => void }) {
  return (
    <div className="game-bar" role="status">
      <span>
        <strong>New version ready.</strong> Your run keeps going until you load it.
      </span>
      <button type="button" className="btn small" onClick={props.onLoad}>
        Load
      </button>
    </div>
  );
}

/** What the last turn changed, with a way to compare it or go back. */
export function GameChangeBar(props: {
  change: GameChange;
  comparing: boolean;
  reverting: boolean;
  onCompare: () => void;
  onRevert: () => void;
  onKeep: () => void;
}) {
  const { change } = props;
  return (
    <div className="game-bar" role="status">
      <span>
        {change.reverted ? (
          <strong>You are back on the earlier version.</strong>
        ) : (
          <>
            <strong>The agent changed the game.</strong> {change.paths.slice(0, 6).join(", ")}
            {change.paths.length > 6 ? ` and ${change.paths.length - 6} more` : ""}
          </>
        )}
        {change.complete ? null : (
          <span className="meta"> Going back covers scripts and content, not art or sound.</span>
        )}
      </span>
      <button
        type="button"
        className={`btn small ${props.comparing ? "on" : ""}`}
        aria-pressed={props.comparing}
        onClick={props.onCompare}
      >
        Compare
      </button>
      <button
        type="button"
        className="btn small ghost"
        disabled={props.reverting}
        onClick={props.onRevert}
      >
        {props.reverting ? "Switching…" : change.reverted ? "Bring the change back" : "Revert"}
      </button>
      <button type="button" className="btn small ghost" onClick={props.onKeep}>
        Keep
      </button>
    </div>
  );
}

/** The studio's record could not be read or written. */
export function GameStudioErrorBar(props: { error: string; onRetry: () => void }) {
  return (
    <div className="game-bar is-bad" role="alert">
      <span>{props.error}</span>
      <button type="button" className="btn small" onClick={props.onRetry}>
        Try again
      </button>
    </div>
  );
}
