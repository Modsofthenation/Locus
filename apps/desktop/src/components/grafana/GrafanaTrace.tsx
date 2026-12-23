import { grafanaValueText, type GrafanaSpan, type GrafanaTraceHop } from "@locus/shared";
import { CopyButton } from "./GrafanaControls";

interface SpanRow {
  span: GrafanaSpan;
  depth: number;
  start: number;
}

/** Spans under their parents, oldest first. A span whose parent is missing starts a new root. */
export function traceRows(spans: GrafanaSpan[]): SpanRow[] {
  const ids = new Set(spans.flatMap((row) => (row.spanId ? [row.spanId] : [])));
  const children = new Map<string, GrafanaSpan[]>();
  const roots: GrafanaSpan[] = [];
  for (const span of spans) {
    const parent = span.parentSpanId;
    if (parent && parent !== span.spanId && ids.has(parent)) {
      children.set(parent, [...(children.get(parent) ?? []), span]);
    } else roots.push(span);
  }
  const out: SpanRow[] = [];
  const seen = new Set<GrafanaSpan>();
  const walk = (rows: GrafanaSpan[], depth: number) => {
    for (const span of [...rows].sort((a, b) => startOf(a) - startOf(b))) {
      if (seen.has(span)) continue;
      seen.add(span);
      out.push({ span, depth, start: startOf(span) });
      if (span.spanId) walk(children.get(span.spanId) ?? [], depth + 1);
    }
  };
  walk(roots, 0);
  // Spans that name each other as parent have no root. Show them rather than lose them.
  walk(
    spans.filter((span) => !seen.has(span)),
    0,
  );
  return out;
}

function startOf(span: GrafanaSpan): number {
  const t = span.start ? Date.parse(span.start) : Number.NaN;
  return Number.isNaN(t) ? 0 : t;
}

export function GrafanaTrace({ hop }: { hop: GrafanaTraceHop }) {
  const rows = traceRows(hop.spans);
  const known = rows.filter((row) => row.start > 0);
  const from = Math.min(...known.map((row) => row.start));
  const to = Math.max(...known.map((row) => row.start + (row.span.durationMs ?? 0)));
  const total = known.length ? Math.max(1, to - from) : 0;
  const failed = rows.filter((row) => row.span.error).length;
  return (
    <section className="grafana-trace" aria-label="Trace">
      <header>
        <h4>Trace</h4>
        <span className="muted">
          {rows.length
            ? `${rows.length} ${rows.length === 1 ? "span" : "spans"} · ${grafanaValueText(total, "ms")}`
            : "No spans"}
          {failed ? ` · ${failed} failed` : ""}
        </span>
        <CopyButton text={hop.traceId} label="Copy ID" />
      </header>
      {hop.error ? <p className="muted">{hop.error}</p> : null}
      {rows.length ? (
        <ol>
          {rows.map(({ span, depth, start }, index) => {
            const left = total && start ? ((start - from) / total) * 100 : 0;
            const width = total ? Math.max(0.6, ((span.durationMs ?? 0) / total) * 100) : 0;
            return (
              <li
                key={span.spanId ?? index}
                className={span.error ? "failed" : ""}
                title={`${span.service ?? ""} ${span.operation ?? ""}`.trim()}
              >
                <span
                  className="grafana-span-name"
                  style={{ paddingLeft: `${Math.min(depth, 8) * 10}px` }}
                >
                  <strong>{span.service || "unknown"}</strong> {span.operation}
                </span>
                <span className="grafana-span-track" aria-hidden="true">
                  <i
                    style={{
                      left: `${Math.min(left, 99.4)}%`,
                      width: `${Math.min(width, 100 - left)}%`,
                    }}
                  />
                </span>
                <span className="grafana-span-time">
                  {span.error ? "Failed · " : ""}
                  {span.durationMs == null ? "" : grafanaValueText(span.durationMs, "ms")}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}
