import {
  formatGrafanaNumber,
  formatGrafanaValue,
  grafanaLastPoint,
  grafanaPanelIsStatic,
  grafanaTone,
  grafanaValueText,
  grafanaVariableValues,
  parseGrafanaAnnotations,
  parseGrafanaTime,
  parseGrafanaVariables,
  parseLabelValuesQuery,
  substituteGrafanaDeep,
  substituteGrafanaVariables,
  type GrafanaAnnotation,
  type GrafanaDashboardPanel,
  type GrafanaDashboardQueryResult,
  type GrafanaDashboardSection,
  type GrafanaDashboardVariable,
  type GrafanaDashboardView,
  type GrafanaGridPos,
  type GrafanaLogHitLite,
  type GrafanaPanelDisplay,
  type GrafanaPanelResult,
  type GrafanaPanelSeries,
  type GrafanaPanelTable,
  type GrafanaStat,
  type GrafanaThreshold,
  type GrafanaTone,
  type IntegrationAccount,
} from "@locus/shared";
import {
  grafanaJson,
  grafanaUsesBackendEsQuery,
  grafanaVersion,
  histogramInterval,
  listDatasources,
  queryGrafanaLogs,
  shouldFallBackToProxy,
  type GrafanaDatasource,
} from "./grafanaQuery.js";
import { parseLogFrame } from "./grafanaFrames.js";

const MAX_PANELS = 60;
const MAX_SERIES = 24;
const MAX_POINTS = 400;
const MAX_LOGS = 50;
const MAX_TABLE_ROWS = 50;
const MAX_TABLE_COLS = 12;
const QUERY_BATCH = 6;

export async function loadGrafanaDashboard(
  account: IntegrationAccount,
  uid: string,
  fetchFn: typeof fetch,
): Promise<GrafanaDashboardView> {
  const body = await grafanaJson(
    account,
    fetchFn,
    `/api/dashboards/uid/${encodeURIComponent(uid)}`,
  );
  return parseGrafanaDashboard(body, account.baseUrl, uid);
}

export async function queryGrafanaDashboard(
  account: IntegrationAccount,
  uid: string,
  input: { from?: string; to?: string; panelId?: number; variables?: Record<string, string> },
  fetchFn: typeof fetch,
): Promise<GrafanaDashboardQueryResult> {
  const raw = await grafanaJson(account, fetchFn, `/api/dashboards/uid/${encodeURIComponent(uid)}`);
  const view = parseGrafanaDashboard(raw, account.baseUrl, uid);
  const from = input.from?.trim() || view.from;
  const to = input.to?.trim() || view.to;
  const dash = asRecord(asRecord(raw).dashboard);
  const now = Date.now();
  const fromMs = parseGrafanaTime(from, now);
  const toMs = parseGrafanaTime(to, now, true);
  const datasources = await listDatasources(account, fetchFn).catch(() => []);
  const variables = await resolveQueryVariables(
    account,
    resolveLocalVariables(
      applyVariableOverrides(view.variables ?? [], input.variables),
      datasources,
      histogramInterval(fromMs, toMs),
    ),
    datasources,
    fetchFn,
  );
  // Overrides are already in `current`; a datasource or interval has been resolved from there.
  const values = grafanaVariableValues(variables);
  const withCurrent = variables.map((row) => ({
    ...row,
    // "All" expands to every option for the query. The control still has to say "All".
    current: row.current === "$__all" ? row.current : (values[row.name] ?? row.current),
  }));
  const wantedSource =
    input.panelId != null
      ? view.panels.filter((row) => row.id === input.panelId)
      : view.panels.slice(0, MAX_PANELS);
  const wanted = wantedSource.map((meta) => substitutePanelMeta(meta, values));
  const version = await grafanaVersion(account, fetchFn);
  const intervalMs = Math.max(1_000, Math.round((toMs - fromMs) / MAX_POINTS));
  const rawPanels = placeGrafanaPanels(dash).panels.map((row) => row.panel);
  const [panels, annotations] = await Promise.all([
    mapPool(wanted, QUERY_BATCH, async (meta) => {
      const rec =
        rawPanels.find((row) => Number(row.id) === meta.id) ??
        rawPanels.find((row) => String(row.title ?? "") === meta.title);
      return queryOnePanel({
        account,
        fetchFn,
        version,
        datasources,
        dash,
        panel: rec ?? {},
        meta,
        values,
        from,
        to,
        fromMs,
        toMs,
        intervalMs,
      });
    }),
    loadGrafanaAnnotations(account, fetchFn, uid, fromMs, toMs),
  ]);
  return { ...view, from, to, variables: withCurrent, annotations, panels };
}

export function parseGrafanaDashboard(
  body: unknown,
  baseUrl: string,
  fallbackUid: string,
): GrafanaDashboardView {
  const root = asRecord(body);
  const dash = asRecord(root.dashboard);
  const meta = asRecord(root.meta);
  const uid =
    (typeof dash.uid === "string" && dash.uid) ||
    (typeof meta.uid === "string" && meta.uid) ||
    fallbackUid;
  const origin = baseUrl.replace(/\/+$/, "");
  const url = absoluteGrafanaUrl(
    (typeof meta.url === "string" && meta.url) || `/d/${encodeURIComponent(uid)}`,
    origin,
  );
  const time = asRecord(dash.time);
  const tags = Array.isArray(dash.tags)
    ? dash.tags.filter((tag): tag is string => typeof tag === "string")
    : undefined;
  const { panels, sections } = placeGrafanaPanels(dash);
  return {
    uid,
    title: typeof dash.title === "string" && dash.title.trim() ? dash.title.trim() : uid,
    url,
    tags,
    description: typeof dash.description === "string" ? dash.description : undefined,
    from: typeof time.from === "string" && time.from.trim() ? time.from.trim() : "now-1h",
    to: typeof time.to === "string" && time.to.trim() ? time.to.trim() : "now",
    variables: parseGrafanaVariables(dash),
    sections: sections.length ? sections : undefined,
    panelTotal: panels.length,
    panels: panels.slice(0, MAX_PANELS).map((row, index) => ({
      ...toDashboardPanel(row.panel, index),
      ...(row.sectionId ? { sectionId: row.sectionId } : {}),
    })),
  };
}

/** Panels in reading order with the row each one sits under. */
function placeGrafanaPanels(dash: Record<string, unknown>): {
  panels: Array<{ panel: Record<string, unknown>; sectionId?: string }>;
  sections: GrafanaDashboardSection[];
} {
  const panels: Array<{ panel: Record<string, unknown>; sectionId?: string }> = [];
  const sections: GrafanaDashboardSection[] = [];
  const open = (title: unknown, collapsed: unknown): string => {
    const id = `row-${sections.length + 1}`;
    sections.push({
      id,
      title: typeof title === "string" ? title.trim() : "",
      collapsed: collapsed === true,
    });
    return id;
  };
  const add = (rows: unknown[], sectionId?: string) => {
    for (const panel of flattenGrafanaPanels(rows)) panels.push({ panel, sectionId });
  };
  if (!Array.isArray(dash.panels)) {
    for (const row of (Array.isArray(dash.rows) ? dash.rows : []).map(asRecord)) {
      const sectionId = row.showTitle === true ? open(row.title, row.collapse) : undefined;
      add(Array.isArray(row.panels) ? row.panels : [], sectionId);
    }
    return { panels, sections };
  }
  let current: string | undefined;
  for (const row of dash.panels.map(asRecord).sort(byGridPos)) {
    if (row.type === "row") {
      current = open(row.title, row.collapsed);
      add(Array.isArray(row.panels) ? row.panels : [], current);
    } else add([row], current);
  }
  return { panels, sections };
}

function byGridPos(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const left = asRecord(a.gridPos);
  const right = asRecord(b.gridPos);
  // Old dashboards have no positions. Their saved order is the reading order.
  if (left.y == null || right.y == null) return 0;
  return intOr(left.y, 0) - intOr(right.y, 0) || intOr(left.x, 0) - intOr(right.x, 0);
}

export function flattenGrafanaPanels(
  panels: unknown[],
  out: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  for (const panel of panels) {
    const rec = asRecord(panel);
    const type = typeof rec.type === "string" ? rec.type : "";
    const nested = Array.isArray(rec.panels) ? rec.panels : [];
    if (type === "row") {
      flattenGrafanaPanels(nested, out);
      continue;
    }
    if (Object.keys(rec).length) out.push(rec);
    if (nested.length) flattenGrafanaPanels(nested, out);
  }
  return out;
}

export function parseGrafanaPanelFrames(
  body: unknown,
  panelType: string,
  panel: Record<string, unknown> = {},
): Pick<GrafanaPanelResult, "series" | "table" | "logs" | "stat" | "stats" | "error"> {
  const root = asRecord(body);
  if (root.message && !root.results) return { error: String(root.message) };
  const results = asRecord(root.results);
  const series: GrafanaPanelSeries[] = [];
  const logs: GrafanaLogHitLite[] = [];
  let table: GrafanaPanelTable | undefined;
  const errors: string[] = [];
  for (const entry of Object.values(results)) {
    const rec = asRecord(entry);
    if (typeof rec.error === "string" && rec.error.trim()) errors.push(rec.error.trim());
    const frames = Array.isArray(rec.frames) ? rec.frames : [];
    for (const frame of frames) {
      const parsed = parseOneFrame(frame, panelType, fieldOverrides(panel));
      if (parsed.series) series.push(...parsed.series);
      if (parsed.logs) logs.push(...parsed.logs);
      if (parsed.table && !table) table = parsed.table;
    }
  }
  const trimmed = series
    .map((row) => ({ ...row, points: row.points.slice(-MAX_POINTS) }))
    .slice(0, MAX_SERIES);
  const stats = panelStats(panelType, trimmed, table, panel);
  return {
    error: errors[0],
    series: trimmed.length ? trimmed : undefined,
    logs: logs.length ? logs.slice(0, MAX_LOGS) : undefined,
    table,
    stat: stats[0],
    stats: stats.length > 1 ? stats : undefined,
  };
}

/** Unit, thresholds, and draw style, from `fieldConfig` or the pre-7.4 graph options. */
export function grafanaPanelDisplay(
  panel: Record<string, unknown>,
): GrafanaPanelDisplay | undefined {
  const defaults = asRecord(asRecord(panel.fieldConfig).defaults);
  const custom = asRecord(defaults.custom);
  const legacyAxis = asRecord(Array.isArray(panel.yaxes) ? panel.yaxes[0] : undefined);
  const steps = asRecord(defaults.thresholds).steps;
  const absolute = asRecord(defaults.thresholds).mode !== "percentage";
  const min = numberOr(defaults.min);
  const max = numberOr(defaults.max);
  let baseTone: GrafanaTone | undefined;
  const thresholds: GrafanaThreshold[] = [];
  for (const step of (Array.isArray(steps) ? steps : []).map(asRecord)) {
    const tone = thresholdTone(step.color);
    const at = numberOr(step.value);
    if (at == null) baseTone = tone;
    else if (absolute) thresholds.push({ value: at, tone });
    else thresholds.push({ value: (min ?? 0) + (at / 100) * ((max ?? 100) - (min ?? 0)), tone });
  }
  const lineMode = asRecord(custom.thresholdsStyle).mode;
  const stacking = asRecord(custom.stacking).mode;
  const display: GrafanaPanelDisplay = {
    unit: stringOr(defaults.unit) ?? stringOr(legacyAxis.format) ?? stringOr(panel.format),
    decimals: numberOr(defaults.decimals) ?? numberOr(panel.decimals),
    min,
    max,
    baseTone,
    thresholds: thresholds.length ? thresholds : undefined,
    thresholdLines: (typeof lineMode === "string" && lineMode !== "off") || undefined,
    stacked:
      (typeof stacking === "string" && stacking !== "none") || panel.stack === true || undefined,
    bars: custom.drawStyle === "bars" || panel.bars === true || undefined,
  };
  const set = Object.entries(display).filter(([, value]) => value !== undefined);
  return set.length ? (Object.fromEntries(set) as GrafanaPanelDisplay) : undefined;
}

function thresholdTone(color: unknown): GrafanaTone | undefined {
  if (typeof color !== "string") return undefined;
  if (/red/i.test(color)) return "danger";
  if (/orange|yellow/i.test(color)) return "warn";
  if (/green/i.test(color)) return "ok";
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  if (!hex) return undefined;
  const [red, green, blue] = hex.slice(1).map((part) => Number.parseInt(part, 16)) as [
    number,
    number,
    number,
  ];
  if (blue > Math.max(red, green)) return undefined;
  if (green > red) return "ok";
  return green > red * 0.45 ? "warn" : "danger";
}

type FieldOverride = { unit?: string; decimals?: number; displayName?: string };

/** `byName` overrides. Regex and query matchers are left alone. */
function fieldOverrides(panel: Record<string, unknown>): Map<string, FieldOverride> {
  const config = asRecord(panel.fieldConfig);
  const out = new Map<string, FieldOverride>();
  for (const row of (Array.isArray(config.overrides) ? config.overrides : []).map(asRecord)) {
    const matcher = asRecord(row.matcher);
    if (matcher.id !== "byName" || typeof matcher.options !== "string") continue;
    const props = (Array.isArray(row.properties) ? row.properties : []).map(asRecord);
    const value = (id: string) => props.find((prop) => prop.id === id)?.value;
    out.set(matcher.options, {
      unit: stringOr(value("unit")),
      decimals: numberOr(value("decimals")),
      displayName: stringOr(value("displayName")),
    });
  }
  return out;
}

export function summarizeTargetQuery(target: Record<string, unknown>): string | undefined {
  for (const key of ["expr", "query", "rawSql", "instantQuery", "luceneQuery"]) {
    const value = target[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function toDashboardPanel(rec: Record<string, unknown>, index: number): GrafanaDashboardPanel {
  const grid = asRecord(rec.gridPos);
  const targets = Array.isArray(rec.targets) ? rec.targets.map(asRecord) : [];
  const options = asRecord(rec.options);
  const text =
    (typeof options.content === "string" && options.content) ||
    (typeof rec.content === "string" && rec.content) ||
    undefined;
  const queries = targets
    .filter((row) => row.hide !== true)
    .map(summarizeTargetQuery)
    .filter((row): row is string => Boolean(row));
  return {
    id: typeof rec.id === "number" ? rec.id : index + 1,
    title:
      typeof rec.title === "string" && rec.title.trim()
        ? rec.title.trim()
        : typeof rec.type === "string"
          ? rec.type
          : `Panel ${index + 1}`,
    type: typeof rec.type === "string" && rec.type.trim() ? rec.type.trim() : "graph",
    description: typeof rec.description === "string" ? rec.description : undefined,
    gridPos: parseGridPos(grid, index),
    datasource: datasourceLabel(rec.datasource ?? targets[0]?.datasource),
    queries,
    text,
    display: grafanaPanelDisplay(rec),
  };
}

function parseGridPos(grid: Record<string, unknown>, index: number): GrafanaGridPos {
  return {
    x: intOr(grid.x, 0),
    y: intOr(grid.y, index * 8),
    w: Math.max(1, intOr(grid.w, 24)),
    h: Math.max(2, intOr(grid.h, 8)),
  };
}

async function queryOnePanel(input: {
  account: IntegrationAccount;
  fetchFn: typeof fetch;
  version: string;
  datasources: GrafanaDatasource[];
  dash: Record<string, unknown>;
  panel: Record<string, unknown>;
  meta: GrafanaDashboardPanel;
  values: Record<string, string>;
  from: string;
  to: string;
  fromMs: number;
  toMs: number;
  intervalMs: number;
}): Promise<GrafanaPanelResult> {
  const base: GrafanaPanelResult = { ...input.meta };
  if (input.meta.text?.trim() && grafanaPanelIsStatic(input.meta.type)) {
    return { ...base, text: input.meta.text };
  }
  if (grafanaPanelIsStatic(input.meta.type)) return base;
  const targets = (Array.isArray(input.panel.targets) ? input.panel.targets : [])
    .map(asRecord)
    .filter((row) => row.hide !== true)
    .map((row) => substituteGrafanaDeep(row, input.values));
  if (!targets.length) return { ...base, text: input.meta.text };
  const panelRef = substituteGrafanaDeep(
    input.panel.datasource ?? input.dash.datasource,
    input.values,
  );
  const queries = targets.map((target) =>
    buildQuery(target, panelRef, input.datasources, input.intervalMs),
  );
  try {
    const body = await grafanaJson(input.account, input.fetchFn, "/api/ds/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from: input.from, to: input.to, queries }),
    });
    return { ...base, ...parseGrafanaPanelFrames(body, input.meta.type, input.panel) };
  } catch (err) {
    if (shouldFallBackToProxy(err) || !grafanaUsesBackendEsQuery(input.version)) {
      const fallback = await elasticsearchFallback(input, targets);
      if (fallback) return { ...base, ...fallback };
    }
    return {
      ...base,
      error: err instanceof Error ? err.message : "Panel query failed",
    };
  }
}

function buildQuery(
  target: Record<string, unknown>,
  panelRef: unknown,
  datasources: GrafanaDatasource[],
  intervalMs: number,
): Record<string, unknown> {
  const ref = target.datasource ?? panelRef;
  const ds =
    resolveDatasourceRef(ref, datasources) ??
    // A panel with no datasource, or "default", runs on the default one.
    (ref == null || ref === "default" ? datasources.find((row) => row.isDefault) : undefined);
  const query: Record<string, unknown> = { ...target };
  delete query.hide;
  if (ds?.uid) query.datasource = { type: ds.type, uid: ds.uid };
  if (ds?.id != null) query.datasourceId = ds.id;
  query.intervalMs = intervalMs;
  query.maxDataPoints = MAX_POINTS;
  if (typeof query.refId !== "string" || !query.refId) query.refId = "A";
  return query;
}

async function elasticsearchFallback(
  input: {
    account: IntegrationAccount;
    fetchFn: typeof fetch;
    datasources: GrafanaDatasource[];
    panel: Record<string, unknown>;
    meta: GrafanaDashboardPanel;
    from: string;
    to: string;
  },
  targets: Record<string, unknown>[],
): Promise<Pick<GrafanaPanelResult, "series" | "logs" | "stat"> | undefined> {
  const lucene = targets.map(summarizeTargetQuery).find(Boolean);
  const ds = resolveDatasourceRef(
    targets[0]?.datasource ?? input.panel.datasource,
    input.datasources,
  );
  if (!lucene) return undefined;
  if (ds?.type && ds.type !== "elasticsearch") return undefined;
  try {
    const mode =
      input.meta.type === "logs" ? "logs" : input.meta.type === "stat" ? "count" : "both";
    const result = await queryGrafanaLogs(
      input.account,
      {
        query: lucene,
        from: input.from,
        to: input.to,
        mode,
        datasource: ds?.name || ds?.uid,
      },
      input.fetchFn,
    );
    const series = result.histogram?.length
      ? [
          {
            name: "count",
            points: result.histogram.map((row) => ({ t: row.t, value: row.count })),
          },
        ]
      : undefined;
    return {
      series,
      logs: result.logs,
      stat:
        result.count != null
          ? { value: formatGrafanaNumber(result.count) }
          : panelStats(input.meta.type, series ?? [], undefined)[0],
    };
  } catch {
    return undefined;
  }
}

function resolveDatasourceRef(
  raw: unknown,
  datasources: GrafanaDatasource[],
): GrafanaDatasource | undefined {
  if (typeof raw === "string" && raw.trim() && !raw.startsWith("--")) {
    return datasources.find(matchesDatasource(raw.trim()));
  }
  const rec = asRecord(raw);
  const uid = typeof rec.uid === "string" ? rec.uid : "";
  const name = typeof rec.name === "string" ? rec.name : "";
  if (uid && !uid.startsWith("--")) {
    return datasources.find(matchesDatasource(uid)) ?? { name: uid, type: String(rec.type ?? "") };
  }
  if (name && !name.startsWith("--")) return datasources.find(matchesDatasource(name));
  return undefined;
}

function matchesDatasource(needle: string): (row: GrafanaDatasource) => boolean {
  return (row) =>
    row.uid === needle || row.name === needle || (row.id != null && String(row.id) === needle);
}

function parseOneFrame(
  frame: unknown,
  panelType: string,
  overrides: Map<string, FieldOverride>,
): Pick<GrafanaPanelResult, "series" | "table" | "logs"> {
  const root = asRecord(frame);
  const schema = asRecord(root.schema);
  const fields = Array.isArray(schema.fields) ? schema.fields.map(asRecord) : [];
  const data = asRecord(root.data);
  const values = Array.isArray(data.values) ? data.values : [];
  const meta = asRecord(schema.meta);
  const vis = String(
    meta.preferredVisualisationType ?? asRecord(meta.custom).preferredVisualisationType ?? "",
  );
  const n = Math.max(0, ...values.map((col) => (Array.isArray(col) ? col.length : 0)));
  const timeIdx = fields.findIndex(
    (field) => field.type === "time" || /time/i.test(String(field.name ?? "")),
  );
  const lineIdx = fields.findIndex((field) => /^(?:line|message)$/i.test(String(field.name ?? "")));
  const numberIdxs = numberFieldIndexes(fields, values, timeIdx);
  const isLogs =
    vis === "logs" || panelType === "logs" || (lineIdx >= 0 && (timeIdx >= 0 || vis === "logs"));
  if (isLogs) {
    const logs = parseLogFrame(fields, values, MAX_LOGS);
    return { logs: logs.length ? logs : undefined };
  }
  if (timeIdx >= 0 && numberIdxs.length && panelType !== "table" && panelType !== "table-old") {
    const times = asArray(values[timeIdx]).map(Number);
    const series: GrafanaPanelSeries[] = [];
    for (const idx of numberIdxs) {
      const points: GrafanaPanelSeries["points"] = [];
      const col = asArray(values[idx]);
      for (let i = 0; i < times.length; i++) {
        const t = times[i]!;
        // `null` is a gap, not a zero.
        const value = col[i] == null ? Number.NaN : Number(col[i]);
        if (Number.isFinite(t)) points.push({ t, value: Number.isFinite(value) ? value : null });
      }
      if (points.some((point) => point.value != null)) {
        series.push({
          name: fieldName(fields[idx]!, schema.name),
          points: points.slice(-MAX_POINTS),
        });
      }
      if (series.length >= MAX_SERIES) break;
    }
    if (series.length) return { series };
  }
  if (!n || !fields.length) return {};
  const shown = fields.slice(0, MAX_TABLE_COLS);
  const columnStyle = shown.map((field) => overrides.get(fieldName(field, undefined)));
  const columns = shown.map(
    (field, idx) => columnStyle[idx]?.displayName ?? fieldName(field, undefined),
  );
  const rows: string[][] = [];
  for (let i = 0; i < Math.min(n, MAX_TABLE_ROWS); i++) {
    rows.push(
      columns.map((_, col) => formatCell(fields[col], asArray(values[col])[i], columnStyle[col])),
    );
  }
  return { table: { columns, rows } };
}

function numberFieldIndexes(
  fields: Record<string, unknown>[],
  values: unknown[],
  timeIdx: number,
): number[] {
  const typed = fields
    .map((field, idx) =>
      idx !== timeIdx && (field.type === "number" || field.type === "int" || field.type === "float")
        ? idx
        : -1,
    )
    .filter((idx) => idx >= 0);
  if (typed.length) return typed;
  const guessed: number[] = [];
  fields.forEach((_, idx) => {
    if (idx === timeIdx) return;
    const col = asArray(values[idx]);
    if (col.length && col.every((value) => value == null || typeof value === "number")) {
      guessed.push(idx);
    }
  });
  return guessed;
}

const STAT_PANELS = new Set(["stat", "singlestat", "gauge", "bargauge", "piechart"]);

/** The reduced value of each series, for panels that show numbers and not a graph. */
function panelStats(
  panelType: string,
  series: GrafanaPanelSeries[],
  table: GrafanaPanelTable | undefined,
  panel: Record<string, unknown> = {},
): GrafanaStat[] {
  const single = series.length === 1 && series[0]!.points.length === 1;
  if (series.length && (STAT_PANELS.has(panelType) || single)) {
    const display = grafanaPanelDisplay(panel);
    const calcs = asRecord(asRecord(panel.options).reduceOptions).calcs;
    const calc = Array.isArray(calcs) ? String(calcs[0]) : "";
    return series.flatMap((row) => {
      const raw = reducePoints(row.points, calc);
      if (raw == null) return [];
      return [
        {
          ...(series.length > 1 ? { name: row.name } : {}),
          ...formatGrafanaValue(raw, display?.unit, display?.decimals),
          raw,
          tone: grafanaTone(raw, display),
        },
      ];
    });
  }
  const cell = panelType === "stat" ? table?.rows[0]?.find(Boolean) : undefined;
  return cell ? [{ value: cell }] : [];
}

function reducePoints(points: GrafanaPanelSeries["points"], calc: string): number | undefined {
  const values = points.flatMap((point) => (point.value == null ? [] : [point.value]));
  if (!values.length) return undefined;
  if (calc === "mean") return values.reduce((sum, value) => sum + value, 0) / values.length;
  if (calc === "sum" || calc === "total") return values.reduce((sum, value) => sum + value, 0);
  if (calc === "max") return Math.max(...values);
  if (calc === "min") return Math.min(...values);
  if (calc === "first" || calc === "firstNotNull") return values[0];
  return grafanaLastPoint(points)?.value;
}

function fieldName(field: Record<string, unknown>, schemaName: unknown): string {
  const config = asRecord(field.config);
  if (typeof config.displayNameFromDS === "string" && config.displayNameFromDS.trim()) {
    return config.displayNameFromDS.trim();
  }
  if (typeof config.displayName === "string" && config.displayName.trim()) {
    return config.displayName.trim();
  }
  const labels = asRecord(field.labels);
  const values = Object.values(labels).filter((row): row is string => typeof row === "string");
  if (values.length) return values.join(" ");
  if (typeof field.name === "string" && field.name && field.name !== "Value") return field.name;
  if (typeof schemaName === "string" && schemaName.trim()) return schemaName.trim();
  return typeof field.name === "string" ? field.name : "Value";
}

function formatCell(
  field: Record<string, unknown> | undefined,
  value: unknown,
  style?: FieldOverride,
): string {
  if (value == null) return "";
  if (field?.type === "time") return formatTime(value) ?? String(value);
  if (typeof value === "number") {
    const config = asRecord(field?.config);
    return grafanaValueText(
      value,
      style?.unit ?? stringOr(config.unit),
      style?.decimals ?? numberOr(config.decimals),
    );
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function formatTime(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && value.trim()) return value.trim();
  return undefined;
}

function datasourceLabel(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() && !value.startsWith("--")) return value.trim();
  const rec = asRecord(value);
  if (typeof rec.name === "string" && rec.name.trim() && !rec.name.startsWith("--")) {
    return rec.name.trim();
  }
  if (typeof rec.uid === "string" && rec.uid.trim() && !rec.uid.startsWith("--"))
    return rec.uid.trim();
  return undefined;
}

function absoluteGrafanaUrl(url: string, origin: string): string {
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  return `${origin}${url.startsWith("/") ? url : `/${url}`}`;
}

async function mapPool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  }
  return out;
}

function substitutePanelMeta(
  meta: GrafanaDashboardPanel,
  values: Record<string, string>,
): GrafanaDashboardPanel {
  if (!Object.keys(values).length) return meta;
  return {
    ...meta,
    title: substituteGrafanaVariables(meta.title, values),
    queries: meta.queries.map((query) => substituteGrafanaVariables(query, values)),
    text: meta.text ? substituteGrafanaVariables(meta.text, values) : meta.text,
  };
}

function applyVariableOverrides(
  variables: GrafanaDashboardVariable[],
  override?: Record<string, string>,
): GrafanaDashboardVariable[] {
  if (!override) return variables;
  return variables.map((row) =>
    Object.prototype.hasOwnProperty.call(override, row.name)
      ? { ...row, current: override[row.name] ?? "" }
      : row,
  );
}

/** Fill in the variables Grafana's own UI works out: `$datasource` pickers and auto intervals. */
function resolveLocalVariables(
  variables: GrafanaDashboardVariable[],
  datasources: GrafanaDatasource[],
  autoInterval: string,
): GrafanaDashboardVariable[] {
  return variables.map((row) => {
    if (row.type === "interval") {
      const options = row.options.filter((option) => !option.value.startsWith("$__auto"));
      const current = row.current.startsWith("$__auto") ? autoInterval : row.current;
      return { ...row, options, current };
    }
    if (row.type !== "datasource") return row;
    const usable = datasources.filter((ds) => ds.uid && (!row.query || ds.type === row.query));
    const picked =
      usable.find((ds) => ds.uid === row.current || ds.name === row.current) ??
      usable.find((ds) => ds.isDefault) ??
      usable[0];
    return {
      ...row,
      options: usable.map((ds) => ({ text: ds.name, value: ds.uid! })),
      current: picked?.uid ?? row.current,
    };
  });
}

async function resolveQueryVariables(
  account: IntegrationAccount,
  variables: GrafanaDashboardVariable[],
  datasources: GrafanaDatasource[],
  fetchFn: typeof fetch,
): Promise<GrafanaDashboardVariable[]> {
  const out: GrafanaDashboardVariable[] = [];
  for (const variable of variables) {
    if (variable.type !== "query" || variable.options.length || !variable.query) {
      out.push(variable);
      continue;
    }
    const known = grafanaVariableValues([...out, variable]);
    const query = substituteGrafanaVariables(variable.query, known);
    const dsUid = substituteGrafanaVariables(variable.datasourceUid ?? "", known);
    const dsName = substituteGrafanaVariables(variable.datasource ?? "", known);
    const parsed = parseLabelValuesQuery(query);
    const ds = datasources.find(
      (row) =>
        (row.uid && (row.uid === dsUid || row.uid === dsName)) ||
        (dsName && row.name === dsName) ||
        (!dsUid && !dsName && row.isDefault),
    );
    if (!parsed || !ds?.uid || (ds.type !== "prometheus" && ds.type !== "loki")) {
      out.push({ ...variable, query });
      continue;
    }
    try {
      const values = await prometheusLabelValues(account, fetchFn, ds.uid, parsed);
      const options = values.map((value) => ({ text: value, value }));
      const current =
        variable.current &&
        (variable.current === "$__all" || values.includes(variable.current) || !values.length)
          ? variable.current
          : (options[0]?.value ?? variable.current);
      out.push({ ...variable, query, options, current });
    } catch {
      out.push({ ...variable, query });
    }
  }
  return out;
}

async function prometheusLabelValues(
  account: IntegrationAccount,
  fetchFn: typeof fetch,
  uid: string,
  parsed: { metric?: string; label: string },
): Promise<string[]> {
  if (parsed.metric) {
    const body = await grafanaJson(
      account,
      fetchFn,
      `/api/datasources/uid/${encodeURIComponent(uid)}/resources/api/v1/series?match[]=${encodeURIComponent(parsed.metric)}`,
    );
    const data = asRecord(body).data;
    if (!Array.isArray(data)) return [];
    const values = new Set<string>();
    for (const row of data) {
      const value = asRecord(row)[parsed.label];
      if (typeof value === "string" && value.trim()) values.add(value.trim());
    }
    return [...values].slice(0, 200);
  }
  const body = await grafanaJson(
    account,
    fetchFn,
    `/api/datasources/uid/${encodeURIComponent(uid)}/resources/api/v1/label/${encodeURIComponent(parsed.label)}/values`,
  );
  const data = asRecord(body).data;
  return Array.isArray(data)
    ? data
        .filter((row): row is string => typeof row === "string" && Boolean(row.trim()))
        .slice(0, 200)
    : [];
}

async function loadGrafanaAnnotations(
  account: IntegrationAccount,
  fetchFn: typeof fetch,
  uid: string,
  fromMs: number,
  toMs: number,
): Promise<GrafanaAnnotation[]> {
  try {
    const body = await grafanaJson(
      account,
      fetchFn,
      `/api/annotations?from=${fromMs}&to=${toMs}&dashboardUID=${encodeURIComponent(uid)}&limit=100`,
    );
    return parseGrafanaAnnotations(body);
  } catch {
    return [];
  }
}

function numberOr(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringOr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function intOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
