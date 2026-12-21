import {
  WORKER_COUNT_MAX,
  WORKER_COUNT_MIN,
  WORKER_GROUP_MAX,
  lastUserPrompt,
  sessionRuntime,
  type AgentSession,
  type WorkerPickStat,
  type WorktreeAgentSpec,
} from "@locus/shared";
import { useEffect, useState } from "react";
import { rowsFromPastWinners } from "@/lib/workerCompare";
import { useStore } from "@/state/store";
import { api } from "@/lib/api";
import { Modal } from "@/components/layout/Modal";
import { AgentRows } from "@/components/workers/AgentRows";

export function WorkersModal({
  session,
  onClose,
  initialPrompt,
}: {
  initialPrompt?: string;
  session: AgentSession;
  onClose: () => void;
}) {
  const { state, dispatch } = useStore();
  const providers = state.config?.providers ?? [];
  const host = sessionRuntime(session) === "host";
  const max = host ? WORKER_GROUP_MAX : WORKER_COUNT_MAX;
  const [rows, setRows] = useState<WorktreeAgentSpec[]>(() =>
    Array.from({ length: 3 }, () => ({ providerId: session.providerId, model: session.model })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prompt = initialPrompt ?? lastUserPrompt(session.messages);
  const count = rows.length;
  const [winners, setWinners] = useState<WorkerPickStat[]>([]);
  const providerName = (id: string) => providers.find((p) => p.id === id)?.name ?? id;

  useEffect(() => {
    let live = true;
    api
      .workerPickSuggestions(session.id)
      .then((rows) => {
        if (live) setWinners(rows);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [session.id]);

  async function start() {
    if (!prompt) return;
    setBusy(true);
    setError(null);
    try {
      const workers = await api.spawnWorkers(session.id, { prompt, agents: rows });
      for (const worker of workers) dispatch({ type: "session", session: worker });
      try {
        dispatch({ type: "session", session: await api.session(session.id) });
      } catch {
        /* hub session.updated still refreshes the parent banner */
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not spawn workers");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal titleId="workers-title" onClose={onClose} portal>
      <h2 id="workers-title">Run in parallel</h2>
      <p className="modal-lead">
        {host
          ? `Run this prompt on ${count} agents, each in its own git worktree and branch off this checkout. Mix providers and CLIs (Claude Code, Codex, …), then merge the one you want from the board.`
          : `Snapshot this workspace and run this prompt on ${count} isolated Docker containers. Keep one, archive the rest.`}
      </p>
      {initialPrompt && <blockquote className="race-prompt">{initialPrompt}</blockquote>}
      {winners.length ? (
        <div className="workers-compare-bar" data-testid="workers-past-winners">
          <span className="hint">
            Past winners here:{" "}
            {winners
              .map(
                (row) =>
                  `${providerName(row.providerId)} · ${row.model} (won ${row.wins} of ${row.races})`,
              )
              .join(", ")}
          </span>
          <button
            type="button"
            className="btn small"
            onClick={() =>
              setRows((current) => rowsFromPastWinners(winners, current, 3).slice(0, max))
            }
          >
            Race these
          </button>
        </div>
      ) : null}
      <AgentRows providers={providers} rows={rows} onChange={setRows} max={max} />
      {count < WORKER_COUNT_MIN ? (
        <p className="hint">Add at least {WORKER_COUNT_MIN} agents.</p>
      ) : null}
      {error && <p className="scrim-note is-danger">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={busy || !prompt || count < WORKER_COUNT_MIN || count > max}
          onClick={() => void start()}
        >
          {busy ? "Starting…" : `Start ${count} agents`}
        </button>
      </div>
    </Modal>
  );
}
