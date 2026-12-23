import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  extractLogSignals,
  grafanaDefaultQuery,
  grafanaDisplayMessage,
  grafanaFilterQuery,
  heuristicGrafanaBriefing,
  normalizeGrafanaLevel,
  parseGrafanaTime,
  splitGrafanaHighlights,
  stripGrafanaHighlights,
  type GrafanaBriefing,
  type GrafanaDatasourceSummary,
  type GrafanaLanguage,
  type GrafanaLogLevel,
  type GrafanaRepoLink,
  type GrafanaTraceHop,
} from "@locus/shared";
import { EmptyHint } from "@/components/layout/EmptyHero";
import { IconStar } from "@/components/layout/Icons";
import { Select } from "@/components/layout/Select";
import { BusyButton, InlineError, Skeleton } from "@/components/layout/Skeleton";
import { api } from "@/lib/api";
import {
  loadGrafanaCatalog,
  saveGrafanaRecent,
  searchGrafanaLogs,
  setGrafanaDatasource,
  useGrafana,
  zoomGrafanaRange,
} from "@/lib/grafanaNav";
import { RecentRow } from "./GrafanaCatalog";
import { chartTime, GrafanaChart } from "./GrafanaChart";
import { CopyButton } from "./GrafanaControls";
import { GrafanaTrace } from "./GrafanaTrace";
import type { GrafanaActions } from "./useGrafanaActions";
import type { LogLine, LogSearch } from "./useGrafanaLogs";

const LEVELS: GrafanaLogLevel[] = ["error", "warn", "info", "debug", "unknown"];
const LEVEL_LABEL: Record<GrafanaLogLevel, string> = {
  error: "Error",
  warn: "Warn",
  info: "Info",
  debug: "Debug",
  unknown: "Other",
};
const VOLUME_DISPLAY = { bars: true, min: 0, decimals: 0 };

export function GrafanaLogs(props: {
  search: LogSearch;
  sources: GrafanaDatasourceSummary[];
  source?: GrafanaDatasourceSummary;
  language: GrafanaLanguage;
  actions: GrafanaActions;
}) {
  const { nav, catalog } = useGrafana();
  const { search, language, source, actions } = props;
  const { result, lines } = search;
  const [draft, setDraft] = useState(nav.query);
  const [levels, setLevels] = useState<ReadonlySet<GrafanaLogLevel>>(new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState(false);

  // The query also changes from outside: a filter, an alert, or a saved search.
  useEffect(() => setDraft(nav.query), [nav.query, nav.runId]);
  useEffect(() => {
    setPicked(null);
    setDetail(false);
    setLevels(new Set());
  }, [result]);

  const counts = useMemo(() => {
    const out = new Map<GrafanaLogLevel, number>();
    for (const row of lines) {
      const level = normalizeGrafanaLevel(row.level);
      out.set(level, (out.get(level) ?? 0) + 1);
    }
    return out;
  }, [lines]);
  const shown = levels.size
    ? lines.filter((row) => levels.has(normalizeGrafanaLevel(row.level)))
    : lines;
  const line = lines.find((row) => row.key === picked);
  const recent = catalog.recents.find((row) => row.query === nav.query);
  const range = useMemo(() => {
    if (!result) return null;
    try {
      return {
        from: parseGrafanaTime(result.from),
        to: parseGrafanaTime(result.to, undefined, true),
      };
    } catch {
      return null;
    }
  }, [result]);

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    if (draft.trim()) searchGrafanaLogs({ query: draft, datasource: source?.name });
  }

  if (!props.sources.length) {
    return (
      <EmptyHint
        title="No logs to search"
        lead="This Grafana has no Loki or Elasticsearch datasource the token can use."
      />
    );
  }
  return (
    <div className="grafana-logs">
      <form className="grafana-search" onSubmit={onSubmit}>
        {props.sources.length > 1 ? (
          <Select
            align="left"
            ariaLabel="Log datasource"
            value={source?.name ?? ""}
            options={props.sources.map((row) => ({
              value: row.name,
              label: row.name,
              hint: row.type === "loki" ? "Loki" : "Elasticsearch",
            }))}
            onChange={(name) => {
              const next = props.sources.find((row) => row.name === name);
              const same = next && (next.type === "loki") === (language === "logql");
              // Lucene means nothing to Loki, so a query does not follow you across.
              setGrafanaDatasource(name, same ? draft : "");
            }}
          />
        ) : null}
        <input
          className="grafana-query-input grafana-mono"
          aria-label={language === "logql" ? "LogQL query" : "Lucene query"}
          placeholder={grafanaDefaultQuery(language)}
          value={draft}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
        />
        {result && recent ? (
          <button
            type="button"
            className={`btn icon ghost${recent.saved ? " on" : ""}`}
            aria-pressed={Boolean(recent.saved)}
            aria-label={recent.saved ? "Remove from saved searches" : "Save this search"}
            title={recent.saved ? "Remove from saved" : "Save search"}
            onClick={() =>
              void saveGrafanaRecent(recent.id, !recent.saved).catch(
                () => void loadGrafanaCatalog(),
              )
            }
          >
            <IconStar filled={Boolean(recent.saved)} />
          </button>
        ) : null}
        <BusyButton
          type="submit"
          className="btn primary"
          busy={search.loading}
          busyLabel="Searching…"
          disabled={!draft.trim()}
        >
          Search
        </BusyButton>
      </form>

      {search.error ? <InlineError message={search.error} onRetry={search.reload} /> : null}
      {!result ? (
        search.loading ? (
          <Skeleton lines={8} label="Searching logs" />
        ) : search.error ? null : (
          <LogsStart language={language} datasource={source?.name} />
        )
      ) : (
        <div className={`grafana-split${detail ? " show-detail" : ""}`}>
          <div className={`grafana-results${search.loading ? " is-stale" : ""}`}>
            {result.histogram?.length ? (
              <GrafanaChart
                label="Log volume"
                series={[
                  {
                    name: "Lines",
                    points: result.histogram.map((row) => ({ t: row.t, value: row.count })),
                  },
                ]}
                display={VOLUME_DISPLAY}
                from={range?.from}
                to={range?.to}
                height={96}
                onZoom={zoomGrafanaRange}
              />
            ) : null}
            <div className="grafana-results-head">
              <p>
                <strong>{(result.count ?? lines.length).toLocaleString()}</strong>{" "}
                {result.count === 1 ? "line" : "lines"}
                {(result.count ?? 0) > lines.length ? (
                  <span className="muted"> · newest {lines.length.toLocaleString()} loaded</span>
                ) : null}
              </p>
              {counts.size > 1 ? (
                <div
                  className="grafana-chips"
                  role="group"
                  aria-label="Filter loaded lines by level"
                >
                  {LEVELS.filter((level) => counts.has(level)).map((level) => (
                    <button
                      key={level}
                      type="button"
                      className="grafana-chip"
                      data-level={level}
                      aria-pressed={levels.has(level)}
                      onClick={() => {
                        const next = new Set(levels);
                        if (!next.delete(level)) next.add(level);
                        setLevels(next);
                      }}
                    >
                      {LEVEL_LABEL[level]} <span>{counts.get(level)}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              <button
                type="button"
                className="btn small grafana-summary-open"
                onClick={() => {
                  setPicked(null);
                  setDetail(true);
                }}
              >
                Summary
              </button>
            </div>
            {lines.length ? (
              <ol className="grafana-lines">
                {shown.map((row) => (
                  <LineRow
                    key={row.key}
                    row={row}
                    active={row.key === picked}
                    onPick={() => {
                      setPicked(row.key);
                      setDetail(true);
                    }}
                  />
                ))}
              </ol>
            ) : (
              <EmptyHint
                title="No lines match"
                lead="Try a wider time range, or remove part of the query."
              />
            )}
            {search.moreError ? (
              <InlineError message={search.moreError} onRetry={search.loadMore} />
            ) : search.more ? (
              <BusyButton
                className="btn small grafana-older"
                busy={search.loadingMore}
                busyLabel="Loading…"
                onClick={search.loadMore}
              >
                Load older lines
              </BusyButton>
            ) : lines.length > 20 ? (
              <p className="muted grafana-note">Start of the range</p>
            ) : null}
          </div>
          <aside className="grafana-inspect" aria-label={line ? "Log line" : "Summary"}>
            <div className="grafana-inspect-tabs">
              <button
                type="button"
                className="btn small ghost grafana-inspect-back"
                onClick={() => setDetail(false)}
              >
                All lines
              </button>
              {line ? (
                <button
                  type="button"
                  className="btn small ghost grafana-inspect-summary"
                  onClick={() => setPicked(null)}
                >
                  Summary
                </button>
              ) : null}
            </div>
            {line ? (
              <LineDetail
                key={line.key}
                line={line}
                search={search}
                language={language}
                actions={actions}
              />
            ) : (
              <SearchSummary
                key={`${nav.runId}:${result.from}`}
                search={search}
                language={language}
                actions={actions}
              />
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

function LogsStart({ language, datasource }: { language: GrafanaLanguage; datasource?: string }) {
  const { catalog } = useGrafana();
  const example = grafanaDefaultQuery(language);
  const recents = catalog.recents.slice(0, 6);
  return (
    <div className="grafana-start">
      <EmptyHint
        title="Search your logs"
        lead={
          language === "logql"
            ? "Write LogQL, or start from recent errors."
            : "Write a Lucene query, or start from recent errors."
        }
        action={
          <button
            type="button"
            className="btn"
            onClick={() => searchGrafanaLogs({ query: example, datasource })}
          >
            Show errors
          </button>
        }
      />
      {recents.length ? (
        <section aria-label="Earlier searches">
          <h3>Earlier searches</h3>
          {recents.map((row) => (
            <RecentRow key={row.id} row={row} />
          ))}
        </section>
      ) : null}
    </div>
  );
}

function LineRow(props: { row: LogLine; active: boolean; onPick: () => void }) {
  const { row } = props;
  const level = normalizeGrafanaLevel(row.level);
  return (
    <li>
      <button
        type="button"
        className={`grafana-line-row${props.active ? " active" : ""}`}
        data-level={level}
        aria-current={props.active || undefined}
        onClick={props.onPick}
      >
        <time dateTime={row.timestamp} title={row.timestamp}>
          {row.timestamp ? shortTime(row.timestamp) : "—"}
        </time>
        <span className="grafana-level">{level === "unknown" ? "" : LEVEL_LABEL[level]}</span>
        <span className="grafana-message">
          <Highlighted text={grafanaDisplayMessage(row)} />
        </span>
      </button>
    </li>
  );
}

function shortTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const date = new Date(t);
  const time = date.toLocaleTimeString(undefined, { hour12: false });
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

function Highlighted({ text }: { text: string }) {
  return (
    <>
      {splitGrafanaHighlights(text).map((part, index) =>
        part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
      )}
    </>
  );
}

function RepoLinks({ links, actions }: { links: GrafanaRepoLink[]; actions: GrafanaActions }) {
  if (!links.length) return null;
  return (
    <section>
      <h4>In your repos</h4>
      <div className="grafana-links">
        {links.map((link) => (
          <button
            key={`${link.repoId}:${link.url}:${link.line ?? ""}`}
            type="button"
            className="btn small"
            title={link.reason}
            onClick={() => actions.openLink(link)}
          >
            <span>
              {link.repoName}
              {link.path ? ` · ${link.path}${link.line ? `:${link.line}` : ""}` : ""}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function QueryList(props: { title: string; queries: string[]; datasource?: string }) {
  if (!props.queries.length) return null;
  return (
    <section>
      <h4>{props.title}</h4>
      <div className="grafana-links">
        {props.queries.map((query) => (
          <button
            key={query}
            type="button"
            className="btn small grafana-mono"
            onClick={() => searchGrafanaLogs({ query, datasource: props.datasource })}
          >
            <span>{query}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function SearchSummary(props: {
  search: LogSearch;
  language: GrafanaLanguage;
  actions: GrafanaActions;
}) {
  const { search, language, actions } = props;
  const result = search.result!;
  const [written, setWritten] = useState<GrafanaBriefing | null>(null);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState("");
  const logs = result.logs ?? [];
  const quick = useMemo(
    () => heuristicGrafanaBriefing(result.logs ?? [], "", { language, query: result.lucene }),
    [result, language],
  );
  const brief = written ?? quick;
  const links = result.links ?? result.trace?.links ?? [];
  const queries = [...new Set([...brief.nextQueries, ...(result.trace?.suggestedQueries ?? [])])]
    .filter((query) => query !== result.lucene)
    .slice(0, 6);

  async function write(): Promise<void> {
    setWriting(true);
    await actions.attempt(async () => {
      setWritten(
        await api.grafanaBrief({
          query: result.lucene,
          from: result.from,
          to: result.to,
          logs,
          language,
        }),
      );
    });
    setWriting(false);
  }

  function onInvestigate(event: FormEvent): void {
    event.preventDefault();
    void actions.investigate({
      query: result.lucene,
      from: result.from,
      to: result.to,
      note: note.trim() || undefined,
      logs,
      links,
      exploreUrl: result.explore_url,
      language,
      datasource: result.datasource?.name,
    });
  }

  return (
    <div className="grafana-inspect-body">
      {logs.length ? (
        <section className="grafana-brief">
          <div className="grafana-brief-head">
            <h4>Summary</h4>
            <span className="grafana-severity" data-severity={brief.severity}>
              {brief.severity[0]!.toUpperCase() + brief.severity.slice(1)}
            </span>
          </div>
          <p>{brief.summary}</p>
          {brief.hypotheses.length ? (
            <ul>
              {brief.hypotheses.map((row) => (
                <li key={row}>{row}</li>
              ))}
            </ul>
          ) : null}
          {written?.nextSteps.length ? (
            <>
              <h4>Next steps</h4>
              <ul>
                {written.nextSteps.map((row) => (
                  <li key={row}>{row}</li>
                ))}
              </ul>
            </>
          ) : null}
          {written ? null : (
            <BusyButton
              className="btn small"
              busy={writing}
              busyLabel="Reading the logs…"
              onClick={() => void write()}
            >
              Write a fuller brief
            </BusyButton>
          )}
        </section>
      ) : null}
      <RepoLinks links={links} actions={actions} />
      <QueryList title="Look at next" queries={queries} datasource={result.datasource?.name} />
      {result.traceHop ? <GrafanaTrace hop={result.traceHop} /> : null}
      <form className="grafana-investigate" onSubmit={onInvestigate}>
        <h4>Investigate</h4>
        <textarea
          rows={3}
          aria-label="What should the agent look at?"
          placeholder="Anything the agent should know, like a deploy or a customer report"
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <BusyButton
          type="submit"
          className="btn primary"
          busy={actions.investigating}
          busyLabel="Starting…"
        >
          Start an agent
        </BusyButton>
      </form>
    </div>
  );
}

/** Nested fields as `kubernetes.labels.app`, the way both query languages name them. */
export function logFields(source?: Record<string, unknown>): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = [];
  const walk = (value: unknown, key: string, depth: number) => {
    if (value == null || value === "") return;
    if (typeof value === "object" && !Array.isArray(value) && depth < 5) {
      for (const [name, child] of Object.entries(value)) {
        walk(child, key ? `${key}.${name}` : name, depth + 1);
      }
      return;
    }
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    out.push({ key, value: stripGrafanaHighlights(text) });
  };
  walk(source ?? {}, "", 0);
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

function LineDetail(props: {
  line: LogLine;
  search: LogSearch;
  language: GrafanaLanguage;
  actions: GrafanaActions;
}) {
  const { line, search, language, actions } = props;
  const result = search.result!;
  const datasource = result.datasource?.name;
  const [links, setLinks] = useState<GrafanaRepoLink[]>([]);
  const [hop, setHop] = useState<GrafanaTraceHop | null>(null);
  const [tracing, setTracing] = useState(false);
  const message = stripGrafanaHighlights(grafanaDisplayMessage(line));
  const fields = useMemo(() => logFields(line.source), [line.source]);
  const traceId = useMemo(
    () => extractLogSignals([line]).find((row) => row.kind === "trace")?.value,
    [line],
  );

  useEffect(() => {
    let alive = true;
    // Links are a bonus. Without them the line still reads fine.
    api.grafanaTrace({ logs: [line] }).then(
      (next) => {
        if (alive) setLinks(next.links);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [line]);

  async function showTrace(id: string): Promise<void> {
    setTracing(true);
    await actions.attempt(async () => setHop(await api.grafanaTraceHop({ traceId: id })));
    setTracing(false);
  }

  const filter = (key: string, value: string, exclude: boolean) =>
    searchGrafanaLogs({
      query: grafanaFilterQuery(result.lucene, { key, value, exclude }, language),
      datasource,
    });

  return (
    <div className="grafana-inspect-body">
      <section>
        <p className="muted">
          {line.timestamp ? chartTime(Date.parse(line.timestamp)) : "No time"}
          {line.level ? ` · ${line.level}` : ""}
        </p>
        <pre className="grafana-full">{message}</pre>
        <div className="grafana-links">
          <BusyButton
            className="btn small primary"
            busy={actions.investigating}
            busyLabel="Starting…"
            onClick={() =>
              void actions.investigate({
                query: result.lucene,
                from: result.from,
                to: result.to,
                logs: [line],
                links,
                exploreUrl: result.explore_url,
                language,
                datasource,
              })
            }
          >
            Investigate this line
          </BusyButton>
          {traceId && !hop ? (
            <BusyButton
              className="btn small"
              busy={tracing}
              busyLabel="Finding trace…"
              onClick={() => void showTrace(traceId)}
            >
              Show trace
            </BusyButton>
          ) : null}
          <CopyButton text={message} label="Copy" />
        </div>
      </section>
      {hop ? <GrafanaTrace hop={hop} /> : null}
      <RepoLinks links={links} actions={actions} />
      {fields.length ? (
        <section>
          <h4>Fields</h4>
          <dl className="grafana-fields">
            {fields.map(({ key, value }) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
                {/* A long value is a message, and an exact match on one finds only itself. */}
                {value.length <= 200 ? (
                  <span>
                    <button
                      type="button"
                      aria-label={`Only ${key} ${value}`}
                      title="Only lines with this value"
                      onClick={() => filter(key, value, false)}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      aria-label={`Exclude ${key} ${value}`}
                      title="Leave out lines with this value"
                      onClick={() => filter(key, value, true)}
                    >
                      −
                    </button>
                  </span>
                ) : null}
              </div>
            ))}
          </dl>
          <details>
            <summary>JSON</summary>
            <pre className="grafana-full">{JSON.stringify(line.source, null, 2)}</pre>
          </details>
        </section>
      ) : null}
    </div>
  );
}
