import { useMemo, useState, type CSSProperties } from "react";
import {
  grafanaDashboardOpenUrl,
  grafanaDisplayMessage,
  grafanaLanguage,
  grafanaPanelHeadline,
  grafanaPanelIsStatic,
  grafanaValueText,
  normalizeGrafanaLevel,
  parseGrafanaTime,
  stripGrafanaHighlights,
  type GrafanaAnnotation,
  type GrafanaDashboardQueryResult,
  type GrafanaDatasourceSummary,
  type GrafanaPanelResult,
  type GrafanaStat,
} from "@locus/shared";
import { EmptyHint } from "@/components/layout/EmptyHero";
import { IconChevron, IconClose, IconExpand } from "@/components/layout/Icons";
import { MenuItem, OverflowMenu } from "@/components/layout/OverflowMenu";
import { BusyButton, InlineError, Skeleton } from "@/components/layout/Skeleton";
import { blockMarkdownImages } from "@/components/workspace/WorkspacePreview";
import { seriesStats } from "@/lib/grafanaChart";
import {
  closeGrafanaDashboard,
  focusGrafanaPanel,
  searchGrafanaLogs,
  useGrafana,
  zoomGrafanaRange,
} from "@/lib/grafanaNav";
import { formatMarkdown } from "@/lib/markdown";
import { PinButton } from "./GrafanaCatalog";
import { chartTime, GrafanaChart, GrafanaLegend, seriesColor } from "./GrafanaChart";
import { CopyButton, copyText, VariableBar } from "./GrafanaControls";
import type { GrafanaActions } from "./useGrafanaActions";
import type { DashboardData } from "./useGrafanaDashboard";

const ROW_PX = 30;
const GAP_PX = 8;
const PANEL_CHROME = 48;
const FOCUS_HEIGHT = 340;
const VALUE_TYPES = new Set(["stat", "singlestat", "gauge", "bargauge", "piechart"]);

export function GrafanaDashboard(props: { data: DashboardData; actions: GrafanaActions }) {
  const { nav, catalog } = useGrafana();
  const { data, actions } = props;
  const { result } = data;
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState<GrafanaAnnotation | null>(null);
  const uid = nav.dashboardUid ?? "";
  const title =
    result?.title ??
    catalog.dashboards.find((row) => row.uid === uid)?.title ??
    catalog.pins.find((row) => row.uid === uid)?.title ??
    "Dashboard";
  const focused = result?.panels.find((panel) => panel.id === nav.panelId);
  const shared = { data, actions, onAnnotation: setNote };

  return (
    <div className={`grafana-dash${data.loading && result ? " is-stale" : ""}`}>
      <div className="grafana-dash-head">
        <button type="button" className="btn small ghost" onClick={closeGrafanaDashboard}>
          All dashboards
        </button>
        <h2 title={result?.description}>{title}</h2>
        <PinButton row={{ uid, title }} pinned={catalog.pins.some((pin) => pin.uid === uid)} />
      </div>
      {result ? <VariableBar variables={result.variables ?? []} values={nav.variables} /> : null}
      {data.error ? (
        <InlineError
          message={result ? `Could not refresh. ${data.error}` : data.error}
          onRetry={data.reload}
        />
      ) : null}
      {note ? <AnnotationCard note={note} actions={actions} onClose={() => setNote(null)} /> : null}
      {!result ? (
        data.error ? null : (
          <Skeleton lines={6} label="Loading dashboard" />
        )
      ) : focused ? (
        <FocusedPanel key={focused.id} panel={focused} result={result} {...shared} />
      ) : (
        <PanelGrid
          result={result}
          closed={closed}
          onToggle={(id, value) => setClosed((prev) => ({ ...prev, [id]: value }))}
          {...shared}
        />
      )}
    </div>
  );
}

type PanelShared = {
  data: DashboardData;
  actions: GrafanaActions;
  onAnnotation: (row: GrafanaAnnotation) => void;
};

function PanelGrid(
  props: PanelShared & {
    result: GrafanaDashboardQueryResult;
    closed: Record<string, boolean>;
    onToggle: (id: string, closed: boolean) => void;
  },
) {
  const { result } = props;
  if (!result.panels.length) {
    return <EmptyHint title="No panels" lead="This dashboard is empty in Grafana." />;
  }
  const loose = result.panels.filter((panel) => !panel.sectionId);
  const hiddenPanels = (result.panelTotal ?? 0) - result.panels.length;
  return (
    <>
      {loose.length ? <PanelCells panels={loose} {...props} /> : null}
      {(result.sections ?? []).map((section) => {
        const panels = result.panels.filter((panel) => panel.sectionId === section.id);
        const closed = props.closed[section.id] ?? section.collapsed;
        return (
          <section key={section.id} className="grafana-section">
            <h3>
              <button
                type="button"
                aria-expanded={!closed}
                onClick={() => props.onToggle(section.id, !closed)}
              >
                <IconChevron expanded={!closed} />
                {section.title || "Row"}
                <span className="muted">
                  {panels.length} {panels.length === 1 ? "panel" : "panels"}
                </span>
              </button>
            </h3>
            {closed ? null : <PanelCells panels={panels} {...props} />}
          </section>
        );
      })}
      {hiddenPanels > 0 ? (
        <p className="muted grafana-note">
          Showing the first {result.panels.length} of {result.panelTotal} panels. Open the dashboard
          in Grafana for the rest.
        </p>
      ) : null}
    </>
  );
}

function PanelCells(
  props: PanelShared & { panels: GrafanaPanelResult[]; result: GrafanaDashboardQueryResult },
) {
  const panels = [...props.panels].sort(
    (a, b) => a.gridPos.y - b.gridPos.y || a.gridPos.x - b.gridPos.x,
  );
  return (
    <div className="grafana-grid-cells">
      {panels.map((panel) => (
        <PanelCard key={panel.id} {...props} panel={panel} />
      ))}
    </div>
  );
}

function PanelCard(
  props: PanelShared & { panel: GrafanaPanelResult; result: GrafanaDashboardQueryResult },
) {
  const { panel } = props;
  const w = Math.min(24, Math.max(1, panel.gridPos.w || 12));
  const x = Math.min(24 - w, Math.max(0, panel.gridPos.x));
  const h = Math.max(2, panel.gridPos.h || 8);
  const style = {
    "--col": `${x + 1} / span ${w}`,
    "--rows": h,
  } as CSSProperties;
  const height = h * ROW_PX + (h - 1) * GAP_PX - PANEL_CHROME;
  return (
    <article
      className={`grafana-panel${w <= 6 ? " small" : ""}`}
      style={style}
      aria-label={panel.title || "Panel"}
    >
      <header>
        <h4 title={panel.description || panel.title}>{panel.title || "Untitled"}</h4>
        {grafanaPanelIsStatic(panel.type) ? null : <PanelMenu {...props} />}
      </header>
      <PanelBody {...props} height={height} />
    </article>
  );
}

/** Only log panels hold a query the log search can run. The rest are PromQL, SQL, and so on. */
export function panelLogSource(
  panel: GrafanaPanelResult,
  datasources: GrafanaDatasourceSummary[],
): GrafanaDatasourceSummary | undefined {
  if (panel.type !== "logs" || !panel.queries[0]?.trim()) return undefined;
  const source = datasources.find(
    (row) => row.name === panel.datasource || row.uid === panel.datasource,
  );
  return source && (source.type === "loki" || /elasticsearch|opensearch/.test(source.type))
    ? source
    : undefined;
}

function usePanelActions({
  panel,
  result,
  actions,
}: {
  panel: GrafanaPanelResult;
  result: GrafanaDashboardQueryResult;
  actions: GrafanaActions;
}) {
  const { catalog } = useGrafana();
  const query = panel.queries[0]?.trim() ?? "";
  const source = panelLogSource(panel, catalog.status?.datasources ?? []);
  return {
    query,
    searchLogs: source
      ? () =>
          searchGrafanaLogs({
            query,
            range: { from: result.from, to: result.to },
            datasource: source.name,
          })
      : undefined,
    investigate: query
      ? () =>
          void actions.investigate({
            query,
            from: result.from,
            to: result.to,
            note: `${panel.title}: ${grafanaPanelHeadline(panel)}`,
            logs: panel.logs,
            links: (result.annotations ?? [])
              .filter((row) => !row.panelId || row.panelId === panel.id)
              .flatMap((row) => row.links ?? []),
            exploreUrl: result.url,
            panelType: panel.type,
            ...(source
              ? { language: grafanaLanguage(source.type), datasource: source.name }
              : { datasource: panel.datasource }),
          })
      : undefined,
    openUrl: result.url ? panelUrl(result, panel.id) : undefined,
  };
}

function panelUrl(result: GrafanaDashboardQueryResult, panelId: number): string {
  const url = grafanaDashboardOpenUrl(result.url ?? "", result.from, result.to);
  return `${url}${url.includes("?") ? "&" : "?"}viewPanel=${panelId}`;
}

function PanelMenu(
  props: PanelShared & { panel: GrafanaPanelResult; result: GrafanaDashboardQueryResult },
) {
  const { panel } = props;
  const { query, searchLogs, investigate, openUrl } = usePanelActions(props);
  return (
    <div className="grafana-panel-tools">
      <button
        type="button"
        className="btn icon ghost"
        aria-label={`View ${panel.title}`}
        title="View"
        onClick={() => focusGrafanaPanel(panel.id)}
      >
        <IconExpand />
      </button>
      <OverflowMenu title="Panel actions" ariaLabel={`Actions for ${panel.title}`}>
        {searchLogs ? <MenuItem onClick={searchLogs}>Search these logs</MenuItem> : null}
        {investigate ? (
          <MenuItem disabled={props.actions.investigating} onClick={investigate}>
            Investigate
          </MenuItem>
        ) : null}
        {query ? <MenuItem onClick={() => void copyText(query)}>Copy query</MenuItem> : null}
        {openUrl ? (
          <MenuItem onClick={() => window.open(openUrl, "_blank", "noreferrer")}>
            Open in Grafana
          </MenuItem>
        ) : null}
      </OverflowMenu>
    </div>
  );
}

function PanelBody(
  props: PanelShared & {
    panel: GrafanaPanelResult;
    result: GrafanaDashboardQueryResult;
    height: number;
    focused?: boolean;
    hidden?: ReadonlySet<number>;
  },
) {
  const { panel, result } = props;
  const [own, setOwn] = useState<ReadonlySet<number>>(new Set());
  const [retrying, setRetrying] = useState(false);
  const range = useMemo(() => {
    try {
      return {
        from: parseGrafanaTime(result.from),
        to: parseGrafanaTime(result.to, undefined, true),
      };
    } catch {
      return {};
    }
    // A refresh brings a new result with the same relative range, and the axis has to move.
  }, [result]);

  if (panel.error) {
    return (
      <InlineError
        message={panel.error}
        retryLabel={retrying ? "Retrying…" : "Retry"}
        onRetry={() => {
          if (retrying) return;
          setRetrying(true);
          void props.actions
            .attempt(() => props.data.reloadPanel(panel.id))
            .finally(() => setRetrying(false));
        }}
      />
    );
  }
  if (panel.text != null) return <MarkdownPanel text={panel.text} />;
  const stats = panel.stats?.length ? panel.stats : panel.stat ? [panel.stat] : [];
  if (VALUE_TYPES.has(panel.type) && stats.length) {
    return <ValuePanel panel={panel} stats={stats} />;
  }
  const series = panel.series ?? [];
  if (series.some((row) => row.points.length)) {
    const hidden = props.hidden ?? own;
    const legend = series.length > 1 && !props.focused;
    return (
      <div className="grafana-plot">
        <GrafanaChart
          label={panel.title || "Panel"}
          series={series}
          display={panel.display}
          from={range.from}
          to={range.to}
          height={Math.max(90, props.height - (legend ? 26 : 0))}
          hidden={hidden}
          compact={!props.focused && panel.gridPos.w <= 6}
          annotations={(result.annotations ?? []).filter(
            (row) => !row.panelId || row.panelId === panel.id,
          )}
          onAnnotation={props.onAnnotation}
          onZoom={zoomGrafanaRange}
        />
        {legend ? (
          <GrafanaLegend
            series={series}
            hidden={own}
            onToggle={(index) => setOwn(toggle(own, index))}
          />
        ) : null}
      </div>
    );
  }
  if (panel.table?.rows.length) return <TablePanel table={panel.table} />;
  if (panel.logs?.length) {
    return (
      <ul className="grafana-panel-logs">
        {panel.logs.map((row, index) => (
          <li key={index} data-level={normalizeGrafanaLevel(row.level)}>
            <time>{row.timestamp ? clock(row.timestamp) : ""}</time>
            <span>{stripGrafanaHighlights(grafanaDisplayMessage(row))}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (stats.length) return <ValuePanel panel={panel} stats={stats} />;
  return (
    <p className="grafana-nodata">
      {grafanaPanelIsStatic(panel.type) ? "This panel only shows in Grafana" : "No data"}
    </p>
  );
}

function clock(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleTimeString(undefined, { hour12: false });
}

function toggle(set: ReadonlySet<number>, index: number): ReadonlySet<number> {
  const next = new Set(set);
  if (!next.delete(index)) next.add(index);
  return next;
}

function MarkdownPanel({ text }: { text: string }) {
  const html = useMemo(() => blockMarkdownImages(formatMarkdown(text)).html, [text]);
  return <div className="grafana-md pr-md" dangerouslySetInnerHTML={{ __html: html }} />;
}

function statText(row: GrafanaStat) {
  return (
    <>
      {row.value}
      {row.unit ? <small> {row.unit}</small> : null}
    </>
  );
}

function ValuePanel({ panel, stats }: { panel: GrafanaPanelResult; stats: GrafanaStat[] }) {
  if (panel.type === "bargauge" || panel.type === "piechart") {
    return <RankedBars stats={stats} share={panel.type === "piechart"} />;
  }
  const gauge = panel.type === "gauge";
  const line = stats.length === 1 && !gauge ? panel.series?.[0] : undefined;
  return (
    <div className={`grafana-stats${stats.length > 1 ? " many" : ""}`}>
      {stats.map((row, index) => (
        <div key={index} className="grafana-stat" data-tone={row.tone}>
          {stats.length > 1 && row.name ? <span>{row.name}</span> : null}
          <strong>{statText(row)}</strong>
          {row.tone && row.tone !== "ok" ? (
            <em>{row.tone === "danger" ? "Critical" : "Warning"}</em>
          ) : null}
          {gauge ? <Meter panel={panel} row={row} /> : null}
        </div>
      ))}
      {line && line.points.length > 1 ? <Sparkline points={line.points} /> : null}
    </div>
  );
}

function Meter({ panel, row }: { panel: GrafanaPanelResult; row: GrafanaStat }) {
  if (row.raw == null) return null;
  const min = panel.display?.min ?? 0;
  const max = panel.display?.max ?? (panel.display?.unit === "percentunit" ? 1 : 100);
  const at = Math.min(1, Math.max(0, (row.raw - min) / (max - min || 1)));
  const text = (value: number) => grafanaValueText(value, panel.display?.unit);
  return (
    <span className="grafana-meter">
      <span
        role="meter"
        aria-label={row.name || panel.title}
        aria-valuenow={row.raw}
        aria-valuemin={min}
        aria-valuemax={max}
      >
        <i style={{ width: `${at * 100}%` }} />
      </span>
      <small>
        <span>{text(min)}</span>
        <span>{text(max)}</span>
      </small>
    </span>
  );
}

function RankedBars({ stats, share }: { stats: GrafanaStat[]; share: boolean }) {
  const rows = [...stats].sort((a, b) => (b.raw ?? 0) - (a.raw ?? 0));
  const most = Math.max(0, ...rows.map((row) => row.raw ?? 0));
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.raw ?? 0), 0);
  return (
    <ul className="grafana-ranked">
      {rows.map((row, index) => (
        <li key={index} data-tone={row.tone}>
          <span>{row.name || "Value"}</span>
          <strong>
            {statText(row)}
            {share && total ? (
              <small> {Math.round((Math.max(0, row.raw ?? 0) / total) * 100)}%</small>
            ) : null}
          </strong>
          <i aria-hidden="true">
            <b style={{ width: `${most ? (Math.max(0, row.raw ?? 0) / most) * 100 : 0}%` }} />
          </i>
        </li>
      ))}
    </ul>
  );
}

function Sparkline({ points }: { points: Array<{ t: number; value: number | null }> }) {
  const rows = points.flatMap((point) =>
    point.value == null ? [] : [{ t: point.t, value: point.value }],
  );
  if (rows.length < 2) return null;
  const values = rows.map((row) => row.value);
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const from = rows[0]!.t;
  const wide = rows[rows.length - 1]!.t - from || 1;
  const d = rows
    .map((row) => {
      const x = ((row.t - from) / wide) * 100;
      const y = 26 - ((row.value - min) / span) * 24;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join("L");
  return (
    <svg
      className="grafana-spark"
      viewBox="0 0 100 28"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={`M${d}`} />
    </svg>
  );
}

function TablePanel({ table }: { table: NonNullable<GrafanaPanelResult["table"]> }) {
  const numeric = table.columns.map((_, i) =>
    table.rows.every((row) => !row[i] || /^[-+$€£¥]?[\d.,]+\s*[%\w/µ]*$/.test(row[i])),
  );
  return (
    <div className="grafana-table" tabIndex={0} role="region" aria-label="Table">
      <table>
        <thead>
          <tr>
            {table.columns.map((name, i) => (
              <th key={i} className={numeric[i] ? "num" : ""}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {table.columns.map((_, i) => (
                <td key={i} className={numeric[i] ? "num" : ""}>
                  {row[i]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FocusedPanel(
  props: PanelShared & { panel: GrafanaPanelResult; result: GrafanaDashboardQueryResult },
) {
  const { panel, actions } = props;
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const { searchLogs, investigate, openUrl } = usePanelActions(props);
  const series = panel.series ?? [];
  const value = (n?: number) =>
    n == null ? "—" : grafanaValueText(n, panel.display?.unit, panel.display?.decimals);
  return (
    <section className="grafana-focus" aria-label={panel.title}>
      <div className="grafana-focus-head">
        <button type="button" className="btn small ghost" onClick={() => focusGrafanaPanel(null)}>
          All panels
        </button>
        <h3>{panel.title}</h3>
        {searchLogs ? (
          <button type="button" className="btn small" onClick={searchLogs}>
            Search these logs
          </button>
        ) : null}
        {investigate ? (
          <BusyButton
            className="btn small primary"
            busy={actions.investigating}
            busyLabel="Starting…"
            onClick={investigate}
          >
            Investigate
          </BusyButton>
        ) : null}
        {openUrl ? (
          <a className="btn small ghost" href={openUrl} target="_blank" rel="noreferrer">
            Open in Grafana
          </a>
        ) : null}
      </div>
      {panel.description ? <p className="muted">{panel.description}</p> : null}
      <PanelBody {...props} height={FOCUS_HEIGHT} focused hidden={hidden} />
      {series.length ? (
        <div className="grafana-table">
          <table>
            <thead>
              <tr>
                <th>Series</th>
                <th className="num">Last</th>
                <th className="num">Min</th>
                <th className="num">Max</th>
                <th className="num">Average</th>
              </tr>
            </thead>
            <tbody>
              {series.map((row, index) => {
                const stats = seriesStats(row.points);
                return (
                  <tr key={index} className={hidden.has(index) ? "off" : ""}>
                    <td>
                      <button
                        type="button"
                        className="grafana-key"
                        aria-pressed={!hidden.has(index)}
                        title={hidden.has(index) ? `Show ${row.name}` : `Hide ${row.name}`}
                        onClick={() => setHidden(toggle(hidden, index))}
                      >
                        <i style={{ background: seriesColor(index) }} aria-hidden="true" />
                        {row.name}
                      </button>
                    </td>
                    <td className="num">{value(stats.last)}</td>
                    <td className="num">{value(stats.min)}</td>
                    <td className="num">{value(stats.max)}</td>
                    <td className="num">{value(stats.avg)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {panel.queries
        .filter((row) => row.trim())
        .map((row, index) => (
          <div key={index} className="grafana-query-text">
            <code>{row}</code>
            <CopyButton text={row} label="Copy" />
          </div>
        ))}
    </section>
  );
}

function AnnotationCard(props: {
  note: GrafanaAnnotation;
  actions: GrafanaActions;
  onClose: () => void;
}) {
  const { note } = props;
  return (
    <aside className="grafana-note-card" aria-label="Annotation">
      <div>
        <p>{note.text || "Annotation"}</p>
        <p className="muted">
          {chartTime(note.time)}
          {note.timeEnd && note.timeEnd > note.time ? ` to ${chartTime(note.timeEnd)}` : ""}
          {note.tags.length ? ` · ${note.tags.join(" · ")}` : ""}
        </p>
        {note.links?.length ? (
          <div className="grafana-links">
            {note.links.map((link) => (
              <button
                key={`${link.repoId}:${link.url}`}
                type="button"
                className="btn small ghost"
                title={link.reason}
                onClick={() => props.actions.openLink(link)}
              >
                {link.repoName}
                {link.path ? ` · ${link.path}` : ""}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        className="btn icon ghost"
        aria-label="Close annotation"
        onClick={props.onClose}
      >
        <IconClose />
      </button>
    </aside>
  );
}
