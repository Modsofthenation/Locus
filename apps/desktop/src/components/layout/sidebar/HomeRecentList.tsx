import { useMemo } from "react";
import { type AgentSession, type ProductMode, sessionMatchesSurface } from "@locus/shared";
import { dedupeRecent } from "@/lib/dashboard";
import { useStore } from "@/state/store";
import { EmptyListNote } from "../EmptyHero";
import { agentMeta, SessionRow } from "./sessionList";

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
export function HomeRecentList(props: { query: string; mode: ProductMode }) {
  const { state, dispatch } = useStore();
  const rows = useMemo(
    () => homeRecentSessions(state.sessions, props.mode, props.query),
    [state.sessions, props.mode, props.query],
  );
  if (!rows.length) {
    // Nothing to list before the first chat; only a search miss needs words.
    return props.query ? <EmptyListNote>No matching agents</EmptyListNote> : null;
  }
  return (
    <div className="session-group" data-testid="home-recent">
      <p className="session-group-label">Recent</p>
      {rows.map((row) => (
        <SessionRow
          key={row.id}
          session={row}
          selected={false}
          unread={state.unreadIds.includes(row.id)}
          meta={agentMeta(
            row,
            state.projects.find((project) => project.id === row.projectId)?.title,
          )}
          onSelect={(id) => {
            dispatch({ type: "select", id });
            dispatch({ type: "inbox", open: false });
          }}
        />
      ))}
    </div>
  );
}
