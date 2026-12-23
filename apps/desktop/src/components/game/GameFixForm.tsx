import { formatRunStats, type GameRun } from "@locus/shared";
import { useState } from "react";

/** "Fix this": the run the operator just played, plus a line about what felt wrong. */
export function GameFixForm(props: {
  run: GameRun;
  note?: string;
  sending: boolean;
  onSend: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState(props.note ?? "");
  const { run } = props;
  return (
    <form
      className="game-fix"
      aria-label="Fix this run"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSend(note);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        props.onCancel();
      }}
    >
      {run.shot ? (
        <img className="game-fix-shot" alt="Your run" src={`data:image/png;base64,${run.shot}`} />
      ) : null}
      <div className="game-fix-body">
        <label htmlFor="game-fix-note">What felt wrong?</label>
        <input
          id="game-fix-note"
          value={note}
          maxLength={400}
          autoFocus
          placeholder="Optional. For example: the second jump is too far"
          onChange={(event) => setNote(event.target.value)}
        />
        <p className="meta">
          Sends your run: seed {run.seed}, {formatRunStats(run.stats)},{" "}
          {run.tape.length === 1 ? "1 input" : `${run.tape.length} inputs`}
          {run.errors.length
            ? `, ${run.errors.length === 1 ? "1 error" : `${run.errors.length} errors`}`
            : ""}
          {run.shot ? " and this shot" : ""}.
        </p>
      </div>
      <button type="submit" className="btn small primary" disabled={props.sending}>
        {props.sending ? "Sending…" : "Send to agent"}
      </button>
      <button type="button" className="btn small ghost" onClick={props.onCancel}>
        Cancel
      </button>
    </form>
  );
}
