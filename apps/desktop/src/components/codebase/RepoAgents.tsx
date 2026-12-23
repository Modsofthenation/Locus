import type { AgentSession, Automation, LinkedRepo } from "@locus/shared";
import { formatAgo } from "@/lib/timeAgo";
import { useStore } from "@/state/store";
import type { RepoActions } from "./useRepoActions";

function kindLabel(session: AgentSession): string {
  if (session.kind === "review") return "Review";
  if (session.kind === "setup") return "Setup";
  return session.model;
}

/** Agents working on this repo and the jobs that start more of them. */
export function RepoAgents(props: {
  repo: LinkedRepo;
  agents: AgentSession[];
  jobs: Automation[];
  actions: RepoActions;
}) {
  const { dispatch } = useStore();
  const agents = [...props.agents].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <div className="codebase-body">
      <section className="cb-section">
        <header>
          <h3>Agents</h3>
          <button
            type="button"
            className="btn small"
            disabled={props.actions.busy}
            onClick={() => void props.actions.startAgent(false)}
          >
            Start agent
          </button>
        </header>
        {agents.length ? (
          <ul className="cb-rows">
            {agents.map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  className="pr-row"
                  onClick={() => dispatch({ type: "select", id: session.id })}
                >
                  <span className={`dot ${session.status}`} />
                  <span className="cb-row-main">
                    <strong>{session.title}</strong>
                    <span className="meta">
                      {kindLabel(session)}
                      {session.pull?.number ? ` · #${session.pull.number}` : ""}
                    </span>
                  </span>
                  <span className="hint">{formatAgo(session.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">No agents on this repo yet.</p>
        )}
      </section>
      <section className="cb-section">
        <header>
          <h3>Jobs</h3>
          <button
            type="button"
            className="btn small"
            onClick={() => dispatch({ type: "newAutomation", open: true })}
          >
            New job
          </button>
        </header>
        {props.jobs.length ? (
          <ul className="cb-rows">
            {props.jobs.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="pr-row"
                  onClick={() => dispatch({ type: "selectAutomation", id: item.id })}
                >
                  <span className={`check-dot ${item.enabled ? "ok" : "muted"}`} aria-hidden />
                  <span className="cb-row-main">
                    <strong>{item.name}</strong>
                    <span className="meta">{item.enabled ? "On" : "Paused"}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">No jobs on this repo yet.</p>
        )}
      </section>
    </div>
  );
}
