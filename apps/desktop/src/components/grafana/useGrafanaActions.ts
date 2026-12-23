import { useState } from "react";
import type { GrafanaRepoLink } from "@locus/shared";
import { api } from "@/lib/api";
import { loadLastAgent, pickProvider } from "@/lib/lastAgent";
import { useStore } from "@/state/store";

type InvestigateInput = Omit<
  Parameters<typeof api.grafanaInvestigate>[0],
  "providerId" | "model" | "repoId"
>;

export interface GrafanaActions {
  investigate: (input: InvestigateInput) => Promise<void>;
  investigating: boolean;
  error: string | null;
  openLink: (link: GrafanaRepoLink) => void;
  /** Run something small and show why if it fails. */
  attempt: (call: () => Promise<unknown>) => Promise<void>;
}

export function useGrafanaActions(): GrafanaActions {
  const { state, dispatch } = useStore();
  const [investigating, setInvestigating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function attempt(call: () => Promise<unknown>): Promise<void> {
    setError(null);
    try {
      await call();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work");
    }
  }

  async function investigate(input: InvestigateInput): Promise<void> {
    if (investigating) return;
    const prefs = loadLastAgent();
    const provider = pickProvider(state.config?.providers ?? [], prefs);
    setInvestigating(true);
    await attempt(async () => {
      const created = await api.grafanaInvestigate({
        ...input,
        links: input.links?.length ? input.links : undefined,
        repoId: input.links?.[0]?.repoId,
        providerId: provider?.id,
        model: prefs.model || provider?.defaultModel,
      });
      dispatch({ type: "select", id: created.sessionId });
    });
    setInvestigating(false);
  }

  function openLink(link: GrafanaRepoLink): void {
    const matches = state.sessions.filter((row) => row.repoId === link.repoId && !row.archived);
    const session =
      matches.find((row) => row.runtime === "host" || row.kind === "ide") ?? matches[0];
    if (!session || !link.path) {
      dispatch({ type: "selectRepo", id: link.repoId });
      return;
    }
    dispatch({ type: "select", id: session.id });
    dispatch({
      type: "openWorkspace",
      open: {
        sessionId: session.id,
        path: link.path,
        line: link.line,
        follow: true,
        at: Date.now(),
      },
    });
  }

  return {
    investigate,
    investigating,
    error,
    openLink,
    attempt,
  };
}
