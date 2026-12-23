import { useSyncExternalStore } from "react";
import type {
  GrafanaAlert,
  GrafanaDashboardHit,
  GrafanaExplorerStatus,
  GrafanaPin,
  GrafanaRecentQuery,
} from "@locus/shared";
import { api } from "@/lib/api";

/**
 * Where the Grafana pane is, and what the connected Grafana holds. It lives outside React so
 * the sidebar and the pane read the same thing, and so leaving the section keeps your place.
 */
export type GrafanaView = "dashboards" | "logs" | "alerts";

export interface GrafanaTimeRange {
  from: string;
  to: string;
}

export interface GrafanaNav {
  view: GrafanaView;
  dashboardUid: string | null;
  /** The one panel shown large, or null for the grid. */
  panelId: number | null;
  variables: Record<string, string>;
  /** Null uses the range saved with the dashboard. */
  dashRange: GrafanaTimeRange | null;
  logRange: GrafanaTimeRange;
  /** The range to go back to after zooming into a chart. Undefined when not zoomed. */
  dashUnzoom?: GrafanaTimeRange | null;
  logUnzoom?: GrafanaTimeRange;
  query: string;
  datasource: string;
  /** A search has been asked for. Until then the logs view waits. */
  searched: boolean;
  /** Changes on every search the user asks for, including the same one twice. */
  runId: number;
  refreshMs: number;
}

export interface GrafanaCatalog {
  phase: "idle" | "loading" | "ready";
  status: GrafanaExplorerStatus | null;
  dashboards: GrafanaDashboardHit[];
  alerts: GrafanaAlert[];
  pins: GrafanaPin[];
  recents: GrafanaRecentQuery[];
  errors: { status?: string; dashboards?: string; alerts?: string };
}

export interface GrafanaState {
  nav: GrafanaNav;
  catalog: GrafanaCatalog;
}

const STORE_KEY = "locus.grafana";
const VIEWS: GrafanaView[] = ["dashboards", "logs", "alerts"];

const EMPTY_CATALOG: GrafanaCatalog = {
  phase: "idle",
  status: null,
  dashboards: [],
  alerts: [],
  pins: [],
  recents: [],
  errors: {},
};

const FIRST_NAV: GrafanaNav = {
  view: "dashboards",
  dashboardUid: null,
  panelId: null,
  variables: {},
  dashRange: null,
  logRange: { from: "now-1h", to: "now" },
  query: "",
  datasource: "",
  searched: false,
  runId: 0,
  refreshMs: 0,
};

let current: GrafanaState = { nav: restoreNav(), catalog: EMPTY_CATALOG };
let loadedFor: string | null = null;
let loadId = 0;
/** What this window last ran, so coming back to the logs view does not log it as a new search. */
let ranId = 0;
const listeners = new Set<() => void>();

function publish(next: Partial<GrafanaState>): void {
  current = { ...current, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function grafanaState(): GrafanaState {
  return current;
}

export function useGrafana(): GrafanaState {
  return useSyncExternalStore(subscribe, grafanaState, grafanaState);
}

function restoreNav(): GrafanaNav {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) ?? "null") as Partial<
      Record<keyof GrafanaNav, unknown>
    > | null;
    if (!saved || typeof saved !== "object") return FIRST_NAV;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return {
      ...FIRST_NAV,
      view: VIEWS.find((view) => view === saved.view) ?? FIRST_NAV.view,
      dashboardUid: text(saved.dashboardUid) || null,
      query: text(saved.query),
      datasource: text(saved.datasource),
      refreshMs: typeof saved.refreshMs === "number" ? Math.max(0, saved.refreshMs) : 0,
    };
  } catch {
    return FIRST_NAV;
  }
}

function setNav(patch: Partial<GrafanaNav>): void {
  const nav = { ...current.nav, ...patch };
  try {
    const { view, dashboardUid, query, datasource, refreshMs } = nav;
    globalThis.localStorage?.setItem(
      STORE_KEY,
      JSON.stringify({ view, dashboardUid, query, datasource, refreshMs }),
    );
  } catch {
    // Private windows can refuse storage. The pane still works, it just forgets.
  }
  publish({ nav });
}

export function resetGrafanaNav(): void {
  loadedFor = null;
  loadId += 1;
  ranId = 0;
  try {
    globalThis.localStorage?.removeItem(STORE_KEY);
  } catch {
    // Nothing stored.
  }
  publish({ nav: FIRST_NAV, catalog: EMPTY_CATALOG });
}

export function showGrafanaView(view: GrafanaView): void {
  setNav({ view });
}

export function openGrafanaDashboard(
  uid: string,
  opts: {
    range?: GrafanaTimeRange;
    panelId?: number;
    variables?: Record<string, string>;
  } = {},
): void {
  const same = uid === current.nav.dashboardUid;
  setNav({
    view: "dashboards",
    dashboardUid: uid,
    panelId: opts.panelId ?? null,
    variables: opts.variables ?? (same ? current.nav.variables : {}),
    dashRange: opts.range ?? (same ? current.nav.dashRange : null),
    dashUnzoom: same && !opts.range ? current.nav.dashUnzoom : undefined,
  });
}

export function closeGrafanaDashboard(): void {
  setNav({
    dashboardUid: null,
    panelId: null,
    variables: {},
    dashRange: null,
    dashUnzoom: undefined,
  });
}

export function focusGrafanaPanel(panelId: number | null): void {
  setNav({ panelId });
}

export function setGrafanaVariable(name: string, value: string): void {
  setNav({ variables: { ...current.nav.variables, [name]: value } });
}

export function searchGrafanaLogs(input: {
  query: string;
  range?: GrafanaTimeRange;
  datasource?: string;
}): void {
  setNav({
    view: "logs",
    query: input.query.trim(),
    datasource: input.datasource ?? current.nav.datasource,
    logRange: input.range ?? current.nav.logRange,
    logUnzoom: input.range ? undefined : current.nav.logUnzoom,
    searched: true,
    runId: current.nav.runId + 1,
  });
}

export function setGrafanaDatasource(datasource: string, query: string): void {
  setNav({ datasource, query, searched: false });
}

/** True the first time a search is run, false when the pane only came back to it. */
export function claimGrafanaRun(runId: number): boolean {
  if (runId === ranId) return false;
  ranId = runId;
  return true;
}

export function grafanaRange(nav: GrafanaNav = current.nav): GrafanaTimeRange | null {
  return nav.view === "logs" ? nav.logRange : nav.dashRange;
}

export function setGrafanaRange(range: GrafanaTimeRange): void {
  if (current.nav.view === "logs") setNav({ logRange: range, logUnzoom: undefined });
  else setNav({ dashRange: range, dashUnzoom: undefined });
}

export function zoomGrafanaRange(fromMs: number, toMs: number): void {
  const range = { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
  const { nav } = current;
  if (nav.view === "logs") {
    setNav({ logRange: range, logUnzoom: nav.logUnzoom ?? nav.logRange });
  } else {
    setNav({
      dashRange: range,
      dashUnzoom: nav.dashUnzoom === undefined ? nav.dashRange : nav.dashUnzoom,
    });
  }
}

export function resetGrafanaZoom(): void {
  const { nav } = current;
  if (nav.view === "logs") {
    if (nav.logUnzoom) setNav({ logRange: nav.logUnzoom, logUnzoom: undefined });
  } else if (nav.dashUnzoom !== undefined) {
    setNav({ dashRange: nav.dashUnzoom, dashUnzoom: undefined });
  }
}

export function setGrafanaRefresh(refreshMs: number): void {
  setNav({ refreshMs });
}

/** Load once per connected Grafana. A changed address or token loads again. */
export function ensureGrafanaCatalog(connection: string): void {
  if (loadedFor === connection) return;
  const changed = loadedFor !== null;
  loadedFor = connection;
  if (changed) {
    // Another Grafana has other dashboards and datasources, so nothing here carries over.
    setNav({ ...FIRST_NAV, view: current.nav.view, refreshMs: current.nav.refreshMs });
    publish({ catalog: EMPTY_CATALOG });
  }
  void loadGrafanaCatalog();
}

export async function loadGrafanaCatalog(): Promise<void> {
  const id = ++loadId;
  publish({ catalog: { ...current.catalog, phase: "loading" } });
  const [status, dashboards, alerts, pins, recents] = await Promise.all([
    settle(() => api.grafanaStatus()),
    settle(() => api.grafanaDashboards()),
    settle(() => api.grafanaAlerts()),
    settle(() => api.grafanaPins()),
    settle(() => api.grafanaRecents()),
  ]);
  if (id !== loadId) return;
  publish({
    catalog: {
      phase: "ready",
      status: status.value ?? null,
      dashboards: dashboards.value ?? [],
      alerts: alerts.value ?? [],
      pins: pins.value ?? [],
      recents: recents.value ?? [],
      errors: {
        status: status.error ?? status.value?.error,
        dashboards: dashboards.error,
        alerts: alerts.error,
      },
    },
  });
}

export async function refreshGrafanaAlerts(): Promise<void> {
  const id = loadId;
  const alerts = await settle(() => api.grafanaAlerts());
  if (id !== loadId) return;
  const { catalog } = current;
  publish({
    catalog: {
      ...catalog,
      // Keep the last known list on a failed poll. The error says it may be old.
      alerts: alerts.value ?? catalog.alerts,
      errors: { ...catalog.errors, alerts: alerts.error },
    },
  });
}

export async function refreshGrafanaRecents(): Promise<void> {
  const rows = await settle(() => api.grafanaRecents());
  if (rows.value) publish({ catalog: { ...current.catalog, recents: rows.value } });
}

export async function saveGrafanaRecent(id: string, saved: boolean): Promise<void> {
  const recents = await api.grafanaSaveRecent(id, saved);
  publish({ catalog: { ...current.catalog, recents } });
}

export async function removeGrafanaRecent(id: string): Promise<void> {
  const recents = await api.grafanaRemoveRecent(id);
  publish({ catalog: { ...current.catalog, recents } });
}

export async function toggleGrafanaPin(row: { uid: string; title: string }): Promise<void> {
  const pinned = current.catalog.pins.some((pin) => pin.uid === row.uid);
  const pins = pinned
    ? await api.grafanaUnpin(row.uid)
    : await api.grafanaPin({ uid: row.uid, title: row.title });
  publish({ catalog: { ...current.catalog, pins } });
}

async function settle<T>(load: () => Promise<T>): Promise<{ value?: T; error?: string }> {
  try {
    return { value: await load() };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Grafana did not answer" };
  }
}
