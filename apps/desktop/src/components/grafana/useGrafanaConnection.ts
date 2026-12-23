import { useEffect } from "react";
import { ensureGrafanaCatalog } from "@/lib/grafanaNav";
import { useStore } from "@/state/store";

/** True when a Grafana account is set up. Loads its catalog, once for each account. */
export function useGrafanaConnection(): boolean {
  const { state } = useStore();
  const account = (state.config?.integrations ?? []).find((row) => row.kind === "grafana");
  const key = account ? `${account.id}|${account.baseUrl}|${account.token ?? ""}` : "";
  const connected = Boolean(account?.token?.trim());
  useEffect(() => {
    if (connected) ensureGrafanaCatalog(key);
  }, [connected, key]);
  return connected;
}
