import { useMemo, type ReactNode } from "react";
import { type AgentSession, type ProductMode, sessionMatchesSurface } from "@locus/shared";
import { dedupeRecent } from "@/lib/dashboard";
import { useStore } from "@/state/store";
import { EmptyListNote } from "../EmptyHero";
import { agentMeta, SessionRow } from "./sessionList";
import { nestRaceAttempts, raceAttemptLabel, raceParentMeta, raceTaskTitle } from "./raceGroups";

/** Rows the Lite Home sidebar lists. */
const HOME_RECENT_LIMIT = 12;

/** Newest chats first (waiting ones on top), one row per project / workspace, no archived. */
export function homeRecentSessions(
  sessions: AgentSession[],
  mode: ProductMode,
  query: string,
  limit = HOME_RECENT_LIMIT,
): AgentSession[] {
  const q = query.trim().toLowerCase();
  const at = (row: AgentSession) => Date.parse(row.updatedAt) || 0;
  return dedupeRecent(
    sessions
      .filter(
        (row) =>
          !row.archived &&
          row.status !== "draft" &&
          !row.automationId &&
          sessionMatchesSurface(row, mode) &&
          (!q || row.title.toLowerCase().includes(q)),
      )
      .sort((a, b) => at(b) - at(a)),
  ).slice(0, limit);
}

/**
 * Lite UI Home sidebar: the main pane already lists what needs you, so the sidebar lists recent
 * agents to jump back into. Rows waiting on you keep the Needs-you dot (`sessionRowClass`).
 */
export function HomeRecentList(props: {
  query: string;
  mode: ProductMode;
  /** Shown instead of nothing before the first chat. */
  empty?: ReactNode;
}) {
  const { state, dispatch } = useStore();
  // One row per race: its attempts are summed up on the parent ("Race · 3 attempts").
  const rows = useMemo(
    () => nestRaceAttempts(homeRecentSessions(state.sessions, props.mode, props.query)),
    [state.sessions, props.mode, props.query],
  );
  if (!rows.length) {
    if (props.query) return <EmptyListNote>No matching agents</EmptyListNote>;
    return props.empty ? <>{props.empty}</> : null;
  }
  return (
    <div className="session-group" data-testid="home-recent">
      <p className="session-group-label">Recent</p>
      {rows.map(({ session: row, attempts }) => (
        <SessionRow
          key={row.id}
          session={row}
          selected={false}
          unread={state.unreadIds.includes(row.id)}
          attemptLabel={raceAttemptLabel(row)}
          meta={
            attempts.length
              ? raceParentMeta(attempts)
              : raceAttemptLabel(row)
                ? raceTaskTitle(row)
                : agentMeta(
                    row,
                    state.projects.find((project) => project.id === row.projectId)?.title,
                  )
          }
          onSelect={(id) => {
            dispatch({ type: "select", id });
            dispatch({ type: "inbox", open: false });
          }}
        />
      ))}
    </div>
  );
}
