import { useEffect, useRef } from "react";
import {
  grafanaDashboardOpenUrl,
  grafanaLanguage,
  type GrafanaDatasourceSummary,
  type GrafanaExplorerStatus,
} from "@locus/shared";
import { EmptyHero } from "@/components/layout/EmptyHero";
import { IconArrowUpRight, IconRefresh } from "@/components/layout/Icons";
import { Select } from "@/components/layout/Select";
import { ErrorBanner, InlineError, Skeleton } from "@/components/layout/Skeleton";
import {
  loadGrafanaCatalog,
  refreshGrafanaAlerts,
  resetGrafanaZoom,
  setGrafanaRange,
  setGrafanaRefresh,
  showGrafanaView,
  useGrafana,
  type GrafanaView,
} from "@/lib/grafanaNav";
import { openSettings, useStore } from "@/state/store";
import { DashboardList } from "./GrafanaCatalog";
import { GrafanaAlerts } from "./GrafanaAlerts";
import { RangePicker, REFRESH_OPTIONS } from "./GrafanaControls";
import { GrafanaLogs } from "./GrafanaLogs";
import { GrafanaDashboard } from "./GrafanaPanels";
import { useGrafanaActions } from "./useGrafanaActions";
import { useGrafanaConnection } from "./useGrafanaConnection";
import { useGrafanaDashboard } from "./useGrafanaDashboard";
import { useGrafanaLogs } from "./useGrafanaLogs";
import "./grafana.css";

const ALERT_POLL_MS = 60_000;

/** Datasources the log search can query, the default one first. */
export function logSources(status: GrafanaExplorerStatus | null): GrafanaDatasourceSummary[] {
  return (status?.datasources ?? [])
    .filter((row) => row.type === "loki" || /elasticsearch|opensearch/.test(row.type))
    .sort(
      (a, b) =>
        Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)) ||
        Number(a.type === "loki") - Number(b.type === "loki"),
    );
}

export function GrafanaPane() {
  const { state, dispatch } = useStore();
  const connected = useGrafanaConnection();
  const { nav, catalog } = useGrafana();
  const dashboard = useGrafanaDashboard(nav);
  const logs = useGrafanaLogs(nav);
  const actions = useGrafanaActions();
  const sources = logSources(catalog.status);
  const source = sources.find((row) => row.name === nav.datasource) ?? sources[0];
  const language = grafanaLanguage(source?.type);

  useEffect(() => {
    if (!connected) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshGrafanaAlerts();
    }, ALERT_POLL_MS);
    return () => window.clearInterval(id);
  }, [connected]);

  const openDashboard = nav.view === "dashboards" && nav.dashboardUid !== null;
  // A range that ended in the past cannot change, so there is nothing to refresh.
  const live = (nav.dashRange?.to ?? dashboard.result?.to ?? "now").startsWith("now");
  const reload = useRef(dashboard.reload);
  const loading = useRef(dashboard.loading);
  useEffect(() => {
    reload.current = dashboard.reload;
    loading.current = dashboard.loading;
  });
  useEffect(() => {
    if (!openDashboard || !live || nav.refreshMs <= 0) return;
    const id = window.setInterval(() => {
      if (!document.hidden && !loading.current) reload.current();
    }, nav.refreshMs);
    return () => window.clearInterval(id);
  }, [openDashboard, live, nav.refreshMs]);

  if (!state.config || (connected && catalog.phase !== "ready" && !catalog.status)) {
    return (
      <div className="grafana-pane" data-testid="grafana-booting">
        <Skeleton lines={4} label="Loading Grafana" />
      </div>
    );
  }
  if (!connected || catalog.status?.connected === false) {
    return (
      <div className="grafana-pane grafana-center grafana-empty">
        <div className="empty-card">
          <EmptyHero
            pose="rest"
            title="Connect Grafana"
            lead="Open dashboards, search logs, and hand a firing alert to an agent."
          />
          {/* Wide windows already show Add Grafana as the sidebar's primary button. */}
          <div className="empty-actions narrow-only">
            <button
              type="button"
              className="btn"
              onClick={() => openSettings(dispatch, "integrations")}
            >
              Add Grafana
            </button>
          </div>
        </div>
      </div>
    );
  }

  const zoomed = nav.view === "logs" ? Boolean(nav.logUnzoom) : nav.dashUnzoom !== undefined;
  const range =
    nav.view === "logs"
      ? nav.logRange
      : openDashboard
        ? (nav.dashRange ?? dashboard.result ?? { from: "now-6h", to: "now" })
        : null;
  const busy = nav.view === "logs" ? logs.loading : openDashboard ? dashboard.loading : false;
  const url =
    nav.view === "logs"
      ? logs.result?.explore_url
      : openDashboard && dashboard.result?.url
        ? grafanaDashboardOpenUrl(dashboard.result.url, dashboard.result.from, dashboard.result.to)
        : catalog.status?.baseUrl;
  const tabs: Array<{ id: GrafanaView; label: string; count?: number }> = [
    { id: "dashboards", label: "Dashboards" },
    { id: "logs", label: "Logs" },
    { id: "alerts", label: "Alerts", count: catalog.alerts.length },
  ];

  function onRefresh(): void {
    if (openDashboard) dashboard.reload();
    else if (nav.view === "logs") logs.reload();
    else void loadGrafanaCatalog();
  }

  return (
    <div className="grafana-pane">
      <div className="grafana-head">
        <div className="grafana-tabs" role="tablist" aria-label="Grafana">
          {tabs.map((tab, index) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`grafana-tab-${tab.id}`}
              aria-controls="grafana-view"
              aria-selected={nav.view === tab.id}
              tabIndex={nav.view === tab.id ? 0 : -1}
              onClick={() => showGrafanaView(tab.id)}
              onKeyDown={(event) => {
                const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                if (!step) return;
                event.preventDefault();
                const next = tabs[(index + step + tabs.length) % tabs.length]!;
                showGrafanaView(next.id);
                document.getElementById(`grafana-tab-${next.id}`)?.focus();
              }}
            >
              {tab.label}
              {tab.count ? <span className="grafana-count">{tab.count}</span> : null}
            </button>
          ))}
        </div>
        <div className="grafana-tools">
          {zoomed ? (
            <button type="button" className="btn ghost" onClick={resetGrafanaZoom}>
              Reset zoom
            </button>
          ) : null}
          {range ? <RangePicker range={range} onChange={setGrafanaRange} /> : null}
          <button
            type="button"
            className={`btn icon ghost${busy ? " is-busy" : ""}`}
            aria-label="Refresh"
            title="Refresh"
            disabled={busy || (nav.view === "logs" && !logs.result && !logs.error)}
            onClick={onRefresh}
          >
            <IconRefresh />
          </button>
          {openDashboard && live ? (
            <Select
              ariaLabel="Auto refresh"
              value={String(nav.refreshMs)}
              options={REFRESH_OPTIONS}
              onChange={(value) => setGrafanaRefresh(Number(value))}
            />
          ) : null}
          {url ? (
            <a
              className="btn icon ghost"
              href={url}
              target="_blank"
              rel="noreferrer"
              aria-label="Open in Grafana"
              title="Open in Grafana"
            >
              <IconArrowUpRight />
            </a>
          ) : null}
        </div>
      </div>
      {catalog.errors.status ? (
        <ErrorBanner
          message={`Grafana did not answer. ${catalog.errors.status}`}
          onRetry={() => void loadGrafanaCatalog()}
        />
      ) : null}
      {actions.error ? <InlineError message={actions.error} /> : null}
      <div
        id="grafana-view"
        className="grafana-view"
        role="tabpanel"
        aria-labelledby={`grafana-tab-${nav.view}`}
      >
        {nav.view === "logs" ? (
          <GrafanaLogs
            search={logs}
            sources={sources}
            source={source}
            language={language}
            actions={actions}
          />
        ) : nav.view === "alerts" ? (
          <GrafanaAlerts language={language} datasource={source?.name} actions={actions} />
        ) : openDashboard ? (
          <GrafanaDashboard key={nav.dashboardUid} data={dashboard} actions={actions} />
        ) : (
          <DashboardList />
        )}
      </div>
    </div>
  );
}
