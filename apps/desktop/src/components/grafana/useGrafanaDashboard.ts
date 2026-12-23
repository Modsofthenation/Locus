import { useCallback, useEffect, useRef, useState } from "react";
import type { GrafanaDashboardQueryResult } from "@locus/shared";
import { api } from "@/lib/api";
import type { GrafanaNav } from "@/lib/grafanaNav";

export interface DashboardData {
  result: GrafanaDashboardQueryResult | null;
  loading: boolean;
  error: string | null;
  loadedAt: number;
  reload: () => void;
  reloadPanel: (panelId: number) => Promise<void>;
}

/** The open dashboard with every panel run. It loads when shown and when its inputs change. */
export function useGrafanaDashboard(nav: GrafanaNav): DashboardData {
  const [result, setResult] = useState<GrafanaDashboardQueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const latest = useRef(0);
  const loadedKey = useRef("");
  const { dashboardUid: uid, dashRange: range, variables } = nav;
  const active = nav.view === "dashboards" && uid !== null;
  const key = JSON.stringify([uid, range, variables]);

  const input = useCallback(
    () => ({
      ...(range ? { from: range.from, to: range.to } : {}),
      ...(Object.keys(variables).length ? { variables } : {}),
    }),
    [range, variables],
  );

  const load = useCallback(async () => {
    if (!uid) return;
    const id = ++latest.current;
    loadedKey.current = key;
    setLoading(true);
    setError(null);
    try {
      const next = await api.grafanaDashboardQuery(uid, input());
      if (id !== latest.current) return;
      setResult(next);
      setLoadedAt(Date.now());
    } catch (err) {
      if (id !== latest.current) return;
      setError(err instanceof Error ? err.message : "Could not load the dashboard");
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [uid, key, input]);

  useEffect(() => {
    if (active && loadedKey.current !== key) void load();
  }, [active, key, load]);

  useEffect(
    () => () => {
      latest.current += 1;
      // Strict mode mounts twice. The second mount has to load again.
      loadedKey.current = "";
    },
    [],
  );

  const reloadPanel = useCallback(
    async (panelId: number) => {
      if (!uid) return;
      const id = latest.current;
      const next = await api.grafanaDashboardQuery(uid, { ...input(), panelId });
      const panel = next.panels.find((row) => row.id === panelId);
      if (!panel || id !== latest.current) return;
      setResult((prev) =>
        prev
          ? { ...prev, panels: prev.panels.map((row) => (row.id === panelId ? panel : row)) }
          : prev,
      );
    },
    [uid, input],
  );

  return {
    // Another dashboard's panels must not show under this one's name while it loads.
    result: result && result.uid === uid ? result : null,
    loading,
    error,
    loadedAt,
    reload: () => void load(),
    reloadPanel,
  };
}
