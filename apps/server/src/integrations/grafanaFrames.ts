import { stripGrafanaHighlights } from "@locus/shared";

/** Log line read out of a Grafana data frame. `source` is flat: one entry per field. */
export interface GrafanaFrameLog {
  timestamp?: string;
  level?: string;
  message?: string;
  source: Record<string, unknown>;
}

const LINE_FIELD = /^(?:line|message|body|content)$/i;
const LEVEL_FIELD =
  /^(?:level|lvl|severity|loglevel|log[._]level|logger[._]level|fields[._]level|detected_level|severity_text)$/i;
/** Columns Grafana adds for its own use. */
const INTERNAL_FIELD = /^(?:id|_id|_index|_type|sort|highlight|tsNs|labelTypes|_source|labels)$/;
const LEVEL_IN_TEXT =
  /\b(?:level|severity|lvl)["']?\s*[=:]\s*["']?(fatal|critical|crit|error|err|warning|warn|info|notice|debug|trace)\b/i;
const LEADING_LEVEL = /\b(FATAL|CRITICAL|ERROR|WARNING|WARN|INFO|DEBUG|TRACE)\b/;

export function parseLogFrame(
  fields: Record<string, unknown>[],
  values: unknown[],
  limit = Number.POSITIVE_INFINITY,
): GrafanaFrameLog[] {
  const names = fields.map((field, idx) => String(field.name ?? idx));
  const columns = fields.map((_, idx) => (Array.isArray(values[idx]) ? values[idx] : []));
  const timeIdx = firstIndex(
    fields.findIndex((field) => field.type === "time"),
    names.findIndex((name) => /time/i.test(name)),
  );
  const lineIdx = firstIndex(
    names.findIndex((name) => LINE_FIELD.test(name)),
    fields.findIndex((field, idx) => idx !== timeIdx && field.type === "string"),
  );
  const rows = Math.min(limit, Math.max(0, ...columns.map((col) => col.length)));
  const out: GrafanaFrameLog[] = [];
  for (let i = 0; i < rows; i++) {
    const source: Record<string, unknown> = {};
    for (const [idx, name] of names.entries()) {
      const value = columns[idx]![i];
      if (value == null || value === "" || idx === timeIdx || idx === lineIdx) continue;
      if ((name === "labels" || name === "_source") && typeof value === "object") {
        for (const [key, item] of Object.entries(value)) source[key] ??= item;
      } else if (!INTERNAL_FIELD.test(name)) {
        source[name] = value;
      }
    }
    const line = lineIdx >= 0 ? columns[lineIdx]![i] : undefined;
    const message = line == null ? undefined : String(line);
    out.push({
      timestamp: frameTime(timeIdx >= 0 ? columns[timeIdx]![i] : undefined),
      level: levelOf(source, message),
      message,
      source,
    });
  }
  return out;
}

function levelOf(source: Record<string, unknown>, message?: string): string | undefined {
  for (const [key, value] of Object.entries(source)) {
    if (LEVEL_FIELD.test(key) && typeof value === "string" && value.trim()) return value.trim();
  }
  for (const key of ["logger", "log", "fields"]) {
    const nested = source[key];
    if (nested && typeof nested === "object") {
      const level = (nested as Record<string, unknown>).level;
      if (typeof level === "string" && level.trim()) return level.trim();
    }
  }
  if (!message) return undefined;
  const head = stripGrafanaHighlights(message).slice(0, 400);
  return (LEVEL_IN_TEXT.exec(head) ?? LEADING_LEVEL.exec(head.slice(0, 80)))?.[1]?.toLowerCase();
}

function firstIndex(...candidates: number[]): number {
  return candidates.find((idx) => idx >= 0) ?? -1;
}

function frameTime(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "number") return String(value);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}
