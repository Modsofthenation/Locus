import { useState } from "react";
import {
  grafanaAlertRange,
  grafanaAlertSeverity,
  type GrafanaAlert,
  type GrafanaDashboardHit,
  type GrafanaRecentQuery,
} from "@locus/shared";
import { EmptyHint, EmptyListNote } from "@/components/layout/EmptyHero";
import { IconPin } from "@/components/layout/Icons";
import { MenuItem, OverflowMenu } from "@/components/layout/OverflowMenu";
import { SearchField } from "@/components/layout/SearchField";
import { InlineError, Skeleton } from "@/components/layout/Skeleton";
import { rangeLabel } from "@/lib/grafanaChart";
import {
  loadGrafanaCatalog,
  openGrafanaDashboard,
  removeGrafanaRecent,
  saveGrafanaRecent,
  searchGrafanaLogs,
  showGrafanaView,
  toggleGrafanaPin,
  useGrafana,
} from "@/lib/grafanaNav";
import { formatAgo } from "@/lib/timeAgo";
import { useGrafanaConnection } from "./useGrafanaConnection";
import "./grafana.css";

const SIDEBAR_ALERTS = 5;
const SIDEBAR_RECENTS = 6;

export function openAlert(alert: GrafanaAlert): void {
  if (alert.dashboardUid) {
    openGrafanaDashboard(alert.dashboardUid, {
      range: grafanaAlertRange(alert),
      panelId: alert.panelId,
    });
  } else {
    showGrafanaView("alerts");
  }
}

export function runRecent(row: GrafanaRecentQuery): void {
  searchGrafanaLogs({
    query: row.query,
    range: { from: row.from || "now-1h", to: row.to || "now" },
    datasource: row.datasource,
  });
}

export function matchDashboards(rows: GrafanaDashboardHit[], filter: string, tag = "") {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (tag && !row.tags?.includes(tag)) return false;
    const text = `${row.title} ${row.folderTitle ?? ""} ${(row.tags ?? []).join(" ")}`;
    return words.every((word) => text.toLowerCase().includes(word));
  });
}

export function byFolder(rows: GrafanaDashboardHit[]) {
  const folders = new Map<string, GrafanaDashboardHit[]>();
  for (const row of rows) {
    const folder = row.folderTitle?.trim() || "General";
    folders.set(folder, [...(folders.get(folder) ?? []), row]);
  }
  return [...folders].map(([folder, items]) => ({ folder, items }));
}

/** The app sidebar while Grafana is open: what is firing, then the ways back to your work. */
export function GrafanaCatalog({ filter }: { filter: string }) {
  const connected = useGrafanaConnection();
  const { nav, catalog } = useGrafana();
  if (!connected) return null;
  if (catalog.phase !== "ready" && !catalog.status) {
    return (
      <div className="session-list">
        <Skeleton lines={5} label="Loading Grafana" />
      </div>
    );
  }
  const q = filter.trim().toLowerCase();
  const has = (text: string) => !q || text.toLowerCase().includes(q);
  const alerts = catalog.alerts.filter((row) => has(`${row.name} ${row.summary ?? ""}`));
  const recents = catalog.recents
    .filter((row) => has(row.query))
    .sort((a, b) => Number(Boolean(b.saved)) - Number(Boolean(a.saved)));
  const dashboards = matchDashboards(catalog.dashboards, filter);
  const pinned = new Set(catalog.pins.map((pin) => pin.uid));
  // A pin can outlive the search results, for example in a folder this token cannot list.
  const pins = catalog.pins
    .map((pin) => catalog.dashboards.find((row) => row.uid === pin.uid) ?? pin)
    .filter((row) => has(row.title));
  const rest = dashboards.filter((row) => !pinned.has(row.uid));
  const openUid = nav.view === "dashboards" ? nav.dashboardUid : null;

  if (q && !alerts.length && !recents.length && !pins.length && !rest.length) {
    return <EmptyListNote>Nothing matches “{filter.trim()}”</EmptyListNote>;
  }
  return (
    <div className="session-list grafana-catalog">
      {alerts.length ? (
        <section aria-label="Firing alerts">
          <p className="session-group-label">Firing</p>
          {alerts.slice(0, SIDEBAR_ALERTS).map((row) => (
            <button
              key={row.fingerprint}
              type="button"
              className="session-item grafana-side-alert"
              onClick={() => openAlert(row)}
            >
              <span className="grafana-dot" data-severity={grafanaAlertSeverity(row)} />
              <span>
                <span className="title">
                  <span className="title-text">{row.name}</span>
                </span>
                <span className="meta">
                  {row.startsAt ? formatAgo(row.startsAt) : row.state}
                  {row.labels.service ? ` · ${row.labels.service}` : ""}
                </span>
              </span>
            </button>
          ))}
          {alerts.length > SIDEBAR_ALERTS ? (
            <button
              type="button"
              className="btn small ghost"
              onClick={() => showGrafanaView("alerts")}
            >
              All {alerts.length} alerts
            </button>
          ) : null}
        </section>
      ) : null}
      {pins.length ? (
        <section aria-label="Pinned dashboards">
          <p className="session-group-label">Pinned</p>
          {pins.map((row) => (
            <DashboardRow key={row.uid} row={row} active={openUid === row.uid} />
          ))}
        </section>
      ) : null}
      {recents.length ? (
        <section aria-label="Log searches">
          <p className="session-group-label">Log searches</p>
          {recents
            .slice(0, q ? undefined : Math.max(SIDEBAR_RECENTS, savedCount(recents)))
            .map((row) => (
              <RecentRow
                key={row.id}
                row={row}
                active={nav.view === "logs" && nav.searched && nav.query === row.query}
              />
            ))}
        </section>
      ) : null}
      {byFolder(rest).map(({ folder, items }) => (
        <section key={folder} aria-label={folder}>
          <p className="session-group-label">{folder}</p>
          {items.map((row) => (
            <DashboardRow key={row.uid} row={row} active={openUid === row.uid} />
          ))}
        </section>
      ))}
      {catalog.errors.dashboards ? (
        <InlineError
          message={`Dashboards did not load. ${catalog.errors.dashboards}`}
          onRetry={() => void loadGrafanaCatalog()}
        />
      ) : null}
    </div>
  );
}

function savedCount(rows: GrafanaRecentQuery[]): number {
  return rows.filter((row) => row.saved).length;
}

function DashboardRow({ row, active }: { row: { uid: string; title: string }; active: boolean }) {
  return (
    <button
      type="button"
      className={`session-item grafana-side-row${active ? " active" : ""}`}
      aria-current={active || undefined}
      title={row.title}
      onClick={() => openGrafanaDashboard(row.uid)}
    >
      <span className="title">
        <span className="title-text">{row.title}</span>
      </span>
    </button>
  );
}

export function RecentRow({ row, active }: { row: GrafanaRecentQuery; active?: boolean }) {
  return (
    <div className={`session-item grafana-recent${active ? " active" : ""}`}>
      <button
        type="button"
        aria-current={active || undefined}
        title={row.query}
        onClick={() => runRecent(row)}
      >
        <span className="title-text grafana-mono">{row.query}</span>
        <span className="meta">
          {row.saved ? "Saved · " : ""}
          {rangeLabel(row)}
          {row.count != null ? ` · ${row.count.toLocaleString()}` : ""}
        </span>
      </button>
      <OverflowMenu title="Search actions" ariaLabel={`Actions for ${row.query}`}>
        <MenuItem onClick={() => void saveGrafanaRecent(row.id, !row.saved).catch(reload)}>
          {row.saved ? "Remove from saved" : "Save search"}
        </MenuItem>
        <MenuItem danger onClick={() => void removeGrafanaRecent(row.id).catch(reload)}>
          Delete
        </MenuItem>
      </OverflowMenu>
    </div>
  );
}

/** The list was out of date, for example edited in another window. */
function reload(): void {
  void loadGrafanaCatalog();
}

/** The dashboards view with nothing open. On a phone this is the only way to browse. */
export function DashboardList() {
  const { catalog } = useGrafana();
  const [filter, setFilter] = useState("");
  const [tag, setTag] = useState("");
  const pinned = new Set(catalog.pins.map((pin) => pin.uid));
  const rows = matchDashboards(catalog.dashboards, filter, tag);
  const counts = new Map<string, number>();
  for (const row of catalog.dashboards) {
    for (const name of row.tags ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const tags = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12);
  if (catalog.errors.dashboards && !catalog.dashboards.length) {
    return (
      <InlineError
        message={`Dashboards did not load. ${catalog.errors.dashboards}`}
        onRetry={() => void loadGrafanaCatalog()}
      />
    );
  }
  if (!catalog.dashboards.length) {
    return (
      <EmptyHint
        title="No dashboards"
        lead="This token cannot see any. Check its folder permissions in Grafana."
      />
    );
  }
  const groups = [
    { folder: "Pinned", items: rows.filter((row) => pinned.has(row.uid)) },
    ...byFolder(rows.filter((row) => !pinned.has(row.uid))),
  ].filter((group) => group.items.length);
  return (
    <div className="grafana-browse">
      <div className="grafana-browse-head">
        <SearchField
          placeholder="Search dashboards"
          aria-label="Search dashboards"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        {tags.length ? (
          <div className="grafana-chips" role="group" aria-label="Dashboard tags">
            {tags.map(([name, count]) => (
              <button
                key={name}
                type="button"
                className="grafana-chip"
                aria-pressed={tag === name}
                onClick={() => setTag(tag === name ? "" : name)}
              >
                {name} <span>{count}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {groups.length ? (
        groups.map(({ folder, items }) => (
          <section key={folder}>
            <h3>{folder}</h3>
            <ul className="grafana-cards">
              {items.map((row) => (
                <li key={row.uid}>
                  <button type="button" onClick={() => openGrafanaDashboard(row.uid)}>
                    <strong>{row.title}</strong>
                    <span>{row.tags?.slice(0, 4).join(" · ") || "No tags"}</span>
                  </button>
                  <PinButton row={row} pinned={pinned.has(row.uid)} />
                </li>
              ))}
            </ul>
          </section>
        ))
      ) : (
        <EmptyHint title="No dashboards match" lead="Try another word, or clear the tag." />
      )}
    </div>
  );
}

export function PinButton(props: { row: { uid: string; title: string }; pinned: boolean }) {
  const label = props.pinned ? `Unpin ${props.row.title}` : `Pin ${props.row.title}`;
  return (
    <button
      type="button"
      className={`btn icon ghost grafana-pin${props.pinned ? " on" : ""}`}
      aria-label={label}
      aria-pressed={props.pinned}
      title={props.pinned ? "Unpin" : "Pin"}
      onClick={() => void toggleGrafanaPin(props.row).catch(reload)}
    >
      <IconPin filled={props.pinned} />
    </button>
  );
}
