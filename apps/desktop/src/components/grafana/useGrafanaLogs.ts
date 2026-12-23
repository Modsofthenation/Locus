import { useCallback, useEffect, useRef, useState } from "react";
import type { GrafanaLogHitLite } from "@locus/shared";
import { api } from "@/lib/api";
import { claimGrafanaRun, refreshGrafanaRecents, type GrafanaNav } from "@/lib/grafanaNav";

export const LOG_PAGE = 100;

export type LogResult = Awaited<ReturnType<typeof api.grafanaQuery>>;
export type LogLine = GrafanaLogHitLite & { key: string };

export interface LogSearch {
  result: LogResult | null;
  lines: LogLine[];
  loading: boolean;
  error: string | null;
  /** There may be lines older than the ones loaded. */
  more: boolean;
  loadingMore: boolean;
  moreError: string | null;
  loadMore: () => void;
  reload: () => void;
}

export function useGrafanaLogs(nav: GrafanaNav): LogSearch {
  const [result, setResult] = useState<LogResult | null>(null);
  const [lines, setLines] = useState<LogLine[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const latest = useRef(0);
  const loadedKey = useRef("");
  const { query, datasource, logRange, runId, searched } = nav;
  const active = nav.view === "logs" && searched && Boolean(query);
  const key = JSON.stringify([runId, logRange]);

  const load = useCallback(async () => {
    const id = ++latest.current;
    loadedKey.current = key;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    setMoreError(null);
    const remember = claimGrafanaRun(runId);
    try {
      const next = await api.grafanaQuery({
        query,
        from: logRange.from,
        to: logRange.to,
        datasource: datasource || undefined,
        limit: LOG_PAGE,
        enrich: true,
        remember,
      });
      if (id !== latest.current) return;
      const page = mergeLines([], next.logs ?? []);
      setResult(next);
      setLines(page);
      setMore(page.length >= LOG_PAGE);
      if (remember) void refreshGrafanaRecents();
    } catch (err) {
      if (id !== latest.current) return;
      setError(err instanceof Error ? err.message : "The search failed");
      setResult(null);
      setLines([]);
      setMore(false);
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [key, query, datasource, logRange, runId]);

  useEffect(() => {
    if (active && loadedKey.current !== key) void load();
  }, [active, key, load]);

  useEffect(
    () => () => {
      latest.current += 1;
      loadedKey.current = "";
    },
    [],
  );

  async function loadMore(): Promise<void> {
    const oldest = lines[lines.length - 1]?.timestamp;
    const at = oldest ? Date.parse(oldest) : Number.NaN;
    if (!result || loadingMore || Number.isNaN(at)) return;
    const id = latest.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      // The end is inclusive, so lines sharing the last timestamp come back and are dropped.
      const older = await api.grafanaQuery({
        query: result.lucene,
        from: result.from,
        to: new Date(at).toISOString(),
        datasource: result.datasource?.name || datasource || undefined,
        limit: LOG_PAGE,
        mode: "logs",
        remember: false,
      });
      if (id !== latest.current) return;
      const rows = older.logs ?? [];
      const next = mergeLines(lines, rows);
      setLines(next);
      setMore(rows.length >= LOG_PAGE && next.length > lines.length);
    } catch (err) {
      if (id !== latest.current) return;
      setMoreError(err instanceof Error ? err.message : "Could not load older lines");
    } finally {
      if (id === latest.current) setLoadingMore(false);
    }
  }

  return {
    result: searched ? result : null,
    lines: searched ? lines : [],
    loading,
    error: searched ? error : null,
    more,
    loadingMore,
    moreError,
    loadMore: () => void loadMore(),
    reload: () => void load(),
  };
}

/** Add a page of older lines, leaving out the ones already there. Exported for tests. */
export function mergeLines(have: LogLine[], page: GrafanaLogHitLite[]): LogLine[] {
  const seen = new Set(have.map(identity));
  const out = [...have];
  for (const row of page) {
    // Two identical lines in one page are two lines. Only a repeat of an earlier page goes.
    if (seen.has(identity(row))) continue;
    out.push({ ...row, key: `${out.length}` });
  }
  return out;
}

function identity(row: GrafanaLogHitLite): string {
  const id = row.source?._id ?? row.source?.id;
  return `${row.timestamp ?? ""}|${typeof id === "string" ? id : ""}|${row.message ?? ""}`;
}
