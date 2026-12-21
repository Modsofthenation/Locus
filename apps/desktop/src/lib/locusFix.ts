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
 * Start a Host agent on a worktree of the Locus source that triages a failure and fixes Locus
 * only when the bug is in Locus. The failure is `sessionId`'s, or, with no session, `error`
 * plus `context` from `source` (e.g. a provider self-test report). Selects the new agent.
 */
export async function runLocusFix(opts: {
  sessionId?: string;
  error?: string;
  context?: string;
  source?: string;
  /** The provider the fixing agent runs on; defaults to the failed agent's, then the first enabled. */
  providerId?: string;
  note?: string;
  config: LocusConfig | null | undefined;
  dispatch: Dispatch<Action>;
}): Promise<AgentSession> {
  const mode = parseProductMode(opts.config?.productMode);
  const session = await api.startLocusFix({
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    ...(opts.error ? { error: opts.error } : {}),
    ...(opts.context ? { context: opts.context } : {}),
    ...(opts.source ? { source: opts.source } : {}),
    ...(opts.providerId ? { providerId: opts.providerId } : {}),
    appVersion: APP_VERSION,
    ...(opts.note?.trim() ? { note: opts.note.trim() } : {}),
    surface: surfaceForProductMode(mode),
  });
  opts.dispatch({ type: "session", session });
  opts.dispatch({ type: "select", id: session.id });
  return session;
}
