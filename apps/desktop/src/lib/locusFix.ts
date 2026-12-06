import type { Dispatch } from "react";
import {
  parseProductMode,
  surfaceForProductMode,
  type AgentSession,
  type LocusConfig,
} from "@locus/shared";
import { api } from "@/lib/api";
import { APP_VERSION } from "@/lib/appInfo";
import type { Action } from "@/state/store";

/**
 * Start a Host agent on a worktree of the Locus source that triages `sessionId`'s failure and
 * fixes Locus only when the bug is in Locus. Selects the new agent.
 */
export async function runLocusFix(opts: {
  sessionId: string;
  note?: string;
  config: LocusConfig | null | undefined;
  dispatch: Dispatch<Action>;
}): Promise<AgentSession> {
  const mode = parseProductMode(opts.config?.productMode);
  const session = await api.startLocusFix({
    sessionId: opts.sessionId,
    appVersion: APP_VERSION,
    ...(opts.note?.trim() ? { note: opts.note.trim() } : {}),
    surface: surfaceForProductMode(mode),
  });
  opts.dispatch({ type: "session", session });
  opts.dispatch({ type: "select", id: session.id });
  return session;
}
