import type { GrafanaPanelSeries } from "@locus/shared";

/** Geometry for the Grafana charts. No DOM here, so it can be tested on its own. */
export type ChartPoint = { t: number; value: number | null };

/** Colours are given out in order and never reused. Later series are drawn muted. */
export const CHART_SLOTS = 8;

const BINARY_UNITS = new Set(["bytes", "kbytes", "mbytes", "gbytes", "binBps", "bits", "binbps"]);

/** Round axis values that cover `min` to `max`. The ends are the axis domain. */
export function niceTicks(min: number, max: number, count = 4, unit?: string): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  let lo = Math.min(min, max);
  let hi = Math.max(min, max);
  if (lo === hi) {
    if (lo === 0) hi = 1;
    else if (lo > 0) lo = 0;
    else hi = 0;
  }
  // Byte sizes step in powers of 1024, or the labels come out as 1.91 GiB.
  const largest = Math.max(Math.abs(lo), Math.abs(hi));
  const scale =
    unit && BINARY_UNITS.has(unit) && largest >= 1024
      ? 1024 ** Math.floor(Math.log(largest) / Math.log(1024))
      : 1;
  const step = niceStep((hi - lo) / scale / Math.max(1, count)) * scale;
  const first = Math.floor(lo / step + 1e-9);
  const last = Math.ceil(hi / step - 1e-9);
  const ticks: number[] = [];
  for (let i = first; i <= last; i++) ticks.push(Number((i * step).toPrecision(12)));
  return ticks;
}

function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / power;
  const nice = lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 2.5 ? 2.5 : lead <= 5 ? 5 : 10;
  return nice * power;
}

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TIME_STEPS = [
  SECOND,
  5 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  7 * DAY,
  14 * DAY,
  30 * DAY,
  90 * DAY,
  365 * DAY,
];

export function timeTicks(
  from: number,
  to: number,
  count = 6,
): Array<{ t: number; label: string }> {
  const span = to - from;
  if (!(span > 0)) return [];
  const step =
    TIME_STEPS.find((row) => span / row <= Math.max(1, count)) ??
    TIME_STEPS[TIME_STEPS.length - 1]!;
  // Line ticks up with the reader's clock, so a 6h step lands on 06:00 and not 04:00.
  const offset = new Date(from).getTimezoneOffset() * MINUTE;
  const out: Array<{ t: number; label: string }> = [];
  for (let t = Math.ceil((from - offset) / step) * step + offset; t <= to; t += step) {
    out.push({ t, label: tickLabel(t, step) });
  }
  return out;
}

function tickLabel(t: number, step: number): string {
  const date = new Date(t);
  const midnight = date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0;
  if (step >= DAY || (step >= HOUR && midnight)) {
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: step < MINUTE ? "2-digit" : undefined,
    hour12: false,
  });
}

/** Every timestamp any series has, in order. */
export function chartTimes(series: GrafanaPanelSeries[]): number[] {
  const times = new Set<number>();
  for (const row of series) for (const point of row.points) times.add(point.t);
  return [...times].sort((a, b) => a - b);
}

export function nearestIndex(times: number[], t: number): number {
  if (!times.length) return -1;
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && t - times[lo - 1]! <= times[lo]! - t ? lo - 1 : lo;
}

/** The usual distance between samples. Bars are this wide. */
export function chartInterval(times: number[]): number {
  if (times.length < 2) return MINUTE;
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]!;
}

export type ChartBand = Array<{ t: number; low: number; high: number } | null>;

/** Where each series starts and ends. Stacked series sit on the ones before them. */
export function chartBands(
  series: GrafanaPanelSeries[],
  times: number[],
  stacked: boolean,
): ChartBand[] {
  if (!stacked) {
    return series.map((row) =>
      row.points.map((point) =>
        point.value == null ? null : { t: point.t, low: 0, high: point.value },
      ),
    );
  }
  const up = new Map<number, number>();
  const down = new Map<number, number>();
  return series.map((row) => {
    const values = new Map(row.points.map((point) => [point.t, point.value]));
    return times.map((t) => {
      const value = values.get(t);
      if (value == null) return null;
      const base = value < 0 ? down : up;
      const low = base.get(t) ?? 0;
      base.set(t, low + value);
      return { t, low, high: low + value };
    });
  });
}

export function bandDomain(
  bands: ChartBand[],
  opts: { min?: number; max?: number; zero?: boolean } = {},
): [number, number] {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const band of bands) {
    for (const row of band) {
      if (!row) continue;
      lo = Math.min(lo, row.high, opts.zero ? row.low : row.high);
      hi = Math.max(hi, row.high);
    }
  }
  if (!Number.isFinite(lo)) return [opts.min ?? 0, opts.max ?? 1];
  if (opts.zero || (lo > 0 && lo < hi / 2)) lo = Math.min(0, lo);
  if (opts.zero) hi = Math.max(0, hi);
  return [opts.min ?? lo, opts.max ?? hi];
}

/** SVG paths for one series. A gap in the data is a gap in the line. */
export function bandPaths(
  band: ChartBand,
  x: (t: number) => number,
  y: (value: number) => number,
): { line: string; area: string; dots: Array<{ x: number; y: number }> } {
  const runs: Array<Array<{ t: number; low: number; high: number }>> = [[]];
  for (const row of band) {
    if (row) runs[runs.length - 1]!.push(row);
    else if (runs[runs.length - 1]!.length) runs.push([]);
  }
  const at = (t: number, value: number) => `${x(t).toFixed(1)},${y(value).toFixed(1)}`;
  const line: string[] = [];
  const area: string[] = [];
  const dots: Array<{ x: number; y: number }> = [];
  for (const run of runs) {
    if (run.length === 1) dots.push({ x: x(run[0]!.t), y: y(run[0]!.high) });
    if (run.length < 2) continue;
    const top = run.map((row) => at(row.t, row.high)).join("L");
    line.push(`M${top}`);
    const back = [...run].reverse().map((row) => at(row.t, row.low));
    area.push(`M${top}L${back.join("L")}Z`);
  }
  return { line: line.join(""), area: area.join(""), dots };
}

/** A bar with a rounded data end and a flat foot. */
export function barPath(x: number, width: number, top: number, foot: number): string {
  const up = top <= foot;
  const r = Math.min(4, width / 2, Math.abs(foot - top));
  const s = up ? r : -r;
  const n = (value: number) => value.toFixed(1);
  return (
    `M${n(x)},${n(foot)}V${n(top + s)}Q${n(x)},${n(top)} ${n(x + r)},${n(top)}` +
    `H${n(x + width - r)}Q${n(x + width)},${n(top)} ${n(x + width)},${n(top + s)}V${n(foot)}Z`
  );
}

export function seriesStats(points: ChartPoint[]): {
  last?: number;
  min?: number;
  max?: number;
  avg?: number;
} {
  const values = points.flatMap((point) => (point.value == null ? [] : [point.value]));
  if (!values.length) return {};
  let min = values[0]!;
  let max = values[0]!;
  let sum = 0;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
  }
  return { last: values[values.length - 1], min, max, avg: sum / values.length };
}

const RANGE_WORDS: Record<string, string> = {
  s: "seconds",
  m: "minutes",
  h: "hours",
  d: "days",
  w: "weeks",
  M: "months",
  y: "years",
};

/** "Last 6 hours", "Today", or the two times. */
export function rangeLabel(range: { from: string; to: string }): string {
  const from = range.from.trim();
  const to = range.to.trim() || "now";
  const last = /^now-(\d+)([smhdwMy])$/.exec(from);
  if (last && to === "now") {
    const words = RANGE_WORDS[last[2]!]!;
    return `Last ${last[1]} ${last[1] === "1" ? words.slice(0, -1) : words}`;
  }
  if (from === "now/d" && (to === "now" || to === "now/d")) return "Today";
  if (from === "now-1d/d" && to === "now-1d/d") return "Yesterday";
  if (from === "now/w" && (to === "now" || to === "now/w")) return "This week";
  return `${timeLabel(from)} to ${timeLabel(to)}`;
}

function timeLabel(value: string): string {
  if (value.startsWith("now")) return value;
  const t = /^\d{13}$/.test(value) ? Number(value) : Date.parse(value);
  if (Number.isNaN(t)) return value;
  const date = new Date(t);
  const time = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? time
    : `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}
