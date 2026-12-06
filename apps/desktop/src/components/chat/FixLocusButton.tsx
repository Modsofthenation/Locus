import { useState } from "react";
import type { AgentSession } from "@locus/shared";
import { runLocusFix } from "@/lib/locusFix";
import { showErrorNotice } from "@/lib/notice";
import { useStore } from "@/state/store";

/**
 * Beside a failed agent's error: start a Host agent on the Locus source that checks whether the
 * failure is a Locus bug, and fixes it with a test only if it is.
 */
export function FixLocusButton({ session }: { session: Pick<AgentSession, "id"> }) {
  const { state, dispatch } = useStore();
  const [starting, setStarting] = useState(false);
  async function start() {
    setStarting(true);
    try {
      await runLocusFix({ sessionId: session.id, config: state.config, dispatch });
    } catch (err) {
      showErrorNotice(err, "Could not start the Locus fix");
    } finally {
      setStarting(false);
    }
  }
  return (
    <button
      type="button"
      className="btn small"
      data-testid="fix-locus"
      disabled={starting}
      title="Start an agent on the Locus source that checks whether this failure is a Locus bug and fixes it if so"
      onClick={() => void start()}
    >
      {starting ? "Starting…" : "Fix in Locus"}
    </button>
  );
}
