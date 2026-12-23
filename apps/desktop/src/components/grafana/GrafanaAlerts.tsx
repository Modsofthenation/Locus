import {
  grafanaAlertQuery,
  grafanaAlertRange,
  grafanaAlertSeverity,
  type GrafanaAlert,
  type GrafanaLanguage,
} from "@locus/shared";
import { EmptyHint } from "@/components/layout/EmptyHero";
import { IconArrowUpRight } from "@/components/layout/Icons";
import { BusyButton, InlineError } from "@/components/layout/Skeleton";
import { refreshGrafanaAlerts, searchGrafanaLogs, useGrafana } from "@/lib/grafanaNav";
import { formatAgo } from "@/lib/timeAgo";
import { openAlert } from "./GrafanaCatalog";
import type { GrafanaActions } from "./useGrafanaActions";

const SEVERITY = ["critical", "error", "warning", "info"] as const;
const SEVERITY_LABEL = { critical: "Critical", error: "Error", warning: "Warning", info: "Info" };

export function sortAlerts(alerts: GrafanaAlert[]): GrafanaAlert[] {
  const rank = (row: GrafanaAlert) => SEVERITY.indexOf(grafanaAlertSeverity(row));
  return [...alerts].sort(
    (a, b) => rank(a) - rank(b) || (b.startsAt ?? "").localeCompare(a.startsAt ?? ""),
  );
}

export function GrafanaAlerts(props: {
  language: GrafanaLanguage;
  datasource?: string;
  actions: GrafanaActions;
}) {
  const { catalog } = useGrafana();
  const rows = sortAlerts(catalog.alerts);
  const error = catalog.errors.alerts;
  if (!rows.length) {
    return error ? (
      <InlineError
        message={`Alerts did not load. ${error}`}
        onRetry={() => void refreshGrafanaAlerts()}
      />
    ) : (
      <EmptyHint title="Nothing is firing" lead="Alerts from Grafana appear here as they fire." />
    );
  }
  return (
    <div className="grafana-alerts">
      {error ? (
        <InlineError
          message={`This list may be old. ${error}`}
          onRetry={() => void refreshGrafanaAlerts()}
        />
      ) : null}
      <ul>
        {rows.map((row) => {
          const severity = grafanaAlertSeverity(row);
          const labels = Object.entries(row.labels).filter(
            ([key]) => !["alertname", "severity", "priority"].includes(key),
          );
          return (
            <li key={row.fingerprint} data-severity={severity}>
              <div className="grafana-alert-head">
                <span className="grafana-severity" data-severity={severity}>
                  {SEVERITY_LABEL[severity]}
                </span>
                <h3>{row.name}</h3>
                <span className="muted">
                  {row.state === "pending" ? "Pending" : "Firing"}
                  {row.startsAt ? ` · started ${formatAgo(row.startsAt)}` : ""}
                </span>
              </div>
              {row.summary ? <p>{row.summary}</p> : null}
              {labels.length ? (
                <ul className="grafana-labels" aria-label="Labels">
                  {labels.slice(0, 8).map(([key, value]) => (
                    <li key={key}>
                      {key}=<strong>{value}</strong>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="grafana-alert-actions">
                {row.dashboardUid ? (
                  <button type="button" className="btn small" onClick={() => openAlert(row)}>
                    {row.panelId ? "Open panel" : "Open dashboard"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    searchGrafanaLogs({
                      query: grafanaAlertQuery(row, props.language),
                      range: grafanaAlertRange(row),
                      datasource: props.datasource,
                    })
                  }
                >
                  Search logs
                </button>
                <BusyButton
                  className="btn small"
                  busy={props.actions.investigating}
                  busyLabel="Starting…"
                  onClick={() =>
                    void props.actions.investigate({
                      query: grafanaAlertQuery(row, props.language),
                      ...grafanaAlertRange(row),
                      language: props.language,
                      datasource: props.datasource,
                      exploreUrl: row.generatorUrl,
                      alert: row,
                    })
                  }
                >
                  Investigate
                </BusyButton>
                {row.generatorUrl && /^https?:/i.test(row.generatorUrl) ? (
                  <a
                    className="btn small ghost"
                    href={row.generatorUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open in Grafana <IconArrowUpRight />
                  </a>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
