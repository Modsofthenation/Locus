import { useEffect, useState } from "react";
import type { BrainMemory } from "@locus/shared";
import { api } from "@/lib/api";
import { useStore } from "@/state/store";
import { BrainReviewCard } from "./BrainReview";
import "./brain.css";

const suggested = (memories: BrainMemory[], sessionId: string) =>
  memories.filter(
    (row) => row.status === "pending" && row.origin === "compare" && row.sessionId === sessionId,
  );

/** After a merge in Compare: what Brain suggests remembering from the attempt that won. */
export function BrainPickSuggestions({ sessionId }: { sessionId: string }) {
  const { state, dispatch } = useStore();
  const [rows, setRows] = useState<BrainMemory[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The server works these out after the merge and announces them like any other change.
  useEffect(() => {
    let cancelled = false;
    void api
      .brain()
      .then((doc) => {
        if (!cancelled) setRows(suggested(doc.memories, sessionId));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [sessionId, state.brain?.updatedAt]);

  if (!rows.length) return null;
  return (
    <section
      className="brain-pick"
      data-testid="brain-pick"
      aria-label="Remember from this attempt"
    >
      <h3>Remember this from the attempt you picked?</h3>
      {error ? <p className="scrim-note is-danger">{error}</p> : null}
      {rows.map((row) => (
        <BrainReviewCard key={row.id} memory={row} busy={busy} act={act}>
          <button
            type="button"
            className="btn small primary"
            disabled={busy}
            onClick={() => void act(row.id, "keep")}
          >
            Keep
          </button>
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() => void act(row.id, "delete")}
          >
            Discard
          </button>
        </BrainReviewCard>
      ))}
    </section>
  );

  async function act(...args: Parameters<typeof api.brainMemory>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const doc = await api.brainMemory(...args);
      setRows(suggested(doc.memories, sessionId));
      dispatch({ type: "brain", brain: doc });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work");
      return false;
    } finally {
      setBusy(false);
    }
  }
}
