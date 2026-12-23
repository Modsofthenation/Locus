import type { GameReleaseCheck } from "@locus/shared";

/** Release checks, each miss with the one thing to do about it. */
export function GameReleaseList(props: {
  checks: GameReleaseCheck[];
  /** A request is already on its way to the agent. */
  sending: boolean;
  playtesting: boolean;
  onPlaytest: () => void;
  onFix: (row: GameReleaseCheck) => void;
  onDismiss?: () => void;
}) {
  return (
    <div className="game-release">
      <ul aria-label="Release check">
        {props.checks.map((row) => (
          <li key={row.id} className={row.ok ? "is-ok" : row.pending ? "" : "is-bad"}>
            <span>
              {row.ok ? "ok" : row.pending ? "not checked" : "miss"} {row.label}
              {row.ok || !row.detail ? null : <span className="meta"> {row.detail}</span>}
            </span>
            {row.ok ? null : row.pending ? (
              <button
                type="button"
                className="btn small"
                disabled={props.playtesting}
                onClick={props.onPlaytest}
              >
                {props.playtesting ? "Playtesting…" : "Run playtest"}
              </button>
            ) : (
              <button
                type="button"
                className="btn small ghost"
                aria-label={`Fix ${row.label}`}
                disabled={props.sending}
                onClick={() => props.onFix(row)}
              >
                Fix
              </button>
            )}
          </li>
        ))}
      </ul>
      {props.onDismiss ? (
        <button type="button" className="btn small ghost" onClick={props.onDismiss}>
          Dismiss
        </button>
      ) : null}
    </div>
  );
}
