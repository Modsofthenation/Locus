import { formatRunStats, type GameBoothNote } from "@locus/shared";
import { useCallback, useEffect, useState } from "react";
import { actionError } from "@/lib/actionError";
import { api, type GameFeedback } from "@/lib/api";

/** Notes and scores people sent from the play link. Reloads when a new one comes in. */
export function useGameFeedback(sessionId: string | undefined, enabled: boolean) {
  const [loaded, setLoaded] = useState<{ id: string; feedback: GameFeedback } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    if (!sessionId || !enabled) return;
    const id = sessionId;
    let cancelled = false;
    const load = () =>
      Promise.resolve()
        .then(() => api.gameFeedback(id))
        .then((feedback) => {
          if (!cancelled && feedback) setLoaded({ id, feedback });
        })
        .catch(() => undefined);
    const onFeedback = (event: Event) => {
      if ((event as CustomEvent<{ sessionId: string }>).detail.sessionId === id) void load();
    };
    void load();
    window.addEventListener("locus:game-feedback", onFeedback);
    return () => {
      cancelled = true;
      window.removeEventListener("locus:game-feedback", onFeedback);
    };
  }, [sessionId, enabled]);

  const mark = useCallback(
    async (noteId: string, done: boolean) => {
      if (!sessionId) return;
      setError(null);
      try {
        const feedback = await api.markGameFeedback(sessionId, noteId, done);
        setLoaded((current) =>
          current && current.id !== sessionId ? current : { id: sessionId, feedback },
        );
      } catch (err) {
        setError(actionError(err, "Could not update the feedback"));
      }
    },
    [sessionId],
  );

  const feedback = loaded && loaded.id === sessionId ? loaded.feedback : undefined;
  return {
    notes: feedback?.notes ?? [],
    build: feedback?.build,
    open: feedback?.notes.filter((note) => !note.done).length ?? 0,
    error,
    mark,
  };
}

export function GameFeedbackPanel(props: {
  notes: GameBoothNote[];
  /** The build players have now. */
  build?: string;
  error?: string | null;
  onReplay: (note: GameBoothNote) => void;
  onFix: (note: GameBoothNote) => void;
  onDone: (note: GameBoothNote, done: boolean) => void;
  onClose: () => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const newest = [...props.notes].reverse();
  const done = newest.filter((note) => note.done);
  const rows = showDone ? newest : newest.filter((note) => !note.done);
  return (
    <section className="game-studio game-feedback" aria-label="Tester feedback">
      <header className="game-play-link-head">
        <strong>Tester feedback</strong>
        <span className="control-cluster">
          {done.length ? (
            <button
              type="button"
              className={`btn small ghost ${showDone ? "on" : ""}`}
              aria-pressed={showDone}
              onClick={() => setShowDone((v) => !v)}
            >
              Show done ({done.length})
            </button>
          ) : null}
          <button
            type="button"
            className="btn small ghost"
            aria-label="Close tester feedback"
            onClick={props.onClose}
          >
            Close
          </button>
        </span>
      </header>
      {rows.length ? (
        <ul className="game-moments">
          {rows.map((note) => {
            const stats = [note.score, note.deaths, note.time].some((value) => value != null);
            return (
              <li key={note.id} className={note.done ? "is-done" : ""}>
                <span>
                  {note.note || "Posted a score"}{" "}
                  <span className="meta">
                    {[
                      note.handle || "Anonymous",
                      new Date(note.at).toLocaleString(),
                      stats ? formatRunStats(note) : "",
                      note.errors?.length ? "hit an error" : "",
                      props.build && note.build !== props.build ? "played an earlier version" : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn small ghost"
                  disabled={!note.tape?.length}
                  title={
                    note.tape?.length
                      ? "Watch this run on the current game"
                      : "No inputs came with this note"
                  }
                  onClick={() => props.onReplay(note)}
                >
                  Replay
                </button>
                <button type="button" className="btn small ghost" onClick={() => props.onFix(note)}>
                  Fix this
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => props.onDone(note, !note.done)}
                >
                  {note.done ? "Reopen" : "Done"}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p>
          {done.length
            ? "All done."
            : "Nothing yet. Share the play link, and notes and scores show up here."}
        </p>
      )}
      {props.error ? <span role="alert">{props.error}</span> : null}
    </section>
  );
}
