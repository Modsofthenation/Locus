import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  grafanaValueText,
  type GrafanaAnnotation,
  type GrafanaPanelDisplay,
  type GrafanaPanelSeries,
} from "@locus/shared";
import {
  CHART_SLOTS,
  bandDomain,
  bandPaths,
  barPath,
  chartBands,
  chartInterval,
  chartTimes,
  nearestIndex,
  niceTicks,
  timeTicks,
} from "@/lib/grafanaChart";

const TOP = 10;
const BOTTOM = 20;
const RIGHT = 8;
const LABEL_PX = 6.6;
/** A shorter drag is a click with a shaky hand. */
const MIN_DRAG = 6;
const TOOLTIP_ROWS = 10;
const TOOLTIP_WIDTH = 260;
const THRESHOLD_NAME = { ok: "OK", warn: "Warning", danger: "Critical" } as const;

export function seriesColor(index: number): string {
  return index < CHART_SLOTS ? `var(--chart-${index + 1})` : "var(--muted)";
}

export function chartTime(t: number): string {
  return new Date(t).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function GrafanaChart(props: {
  label: string;
  series: GrafanaPanelSeries[];
  display?: GrafanaPanelDisplay;
  from?: number;
  to?: number;
  height: number;
  /** Series hidden from the legend, by position. */
  hidden?: ReadonlySet<number>;
  annotations?: GrafanaAnnotation[];
  onAnnotation?: (row: GrafanaAnnotation) => void;
  onZoom?: (from: number, to: number) => void;
  compact?: boolean;
}) {
  const { series, display, height } = props;
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const clip = useId().replace(/[^A-Za-z0-9_-]/g, "");
  const [cursor, setCursor] = useState<{ index: number; x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<{ start: number; end: number } | null>(null);

  const shown = useMemo(
    () => series.map((row, slot) => ({ row, slot })).filter(({ slot }) => !props.hidden?.has(slot)),
    [series, props.hidden],
  );
  const plot = useMemo(() => {
    const rows = shown.map(({ row }) => row);
    const times = chartTimes(rows);
    const bars = Boolean(display?.bars);
    const stacked = Boolean(display?.stacked) && rows.length > 1;
    const bands = chartBands(rows, times, stacked);
    let [min, max] = bandDomain(bands, {
      min: display?.min,
      max: display?.max,
      zero: bars || stacked,
    });
    const lines = display?.thresholdLines ? (display.thresholds ?? []) : [];
    // A limit just above the data is worth seeing. One far above it would flatten the line.
    for (const line of lines) if (line.value > max && line.value <= max * 1.5) max = line.value;
    const ticks = niceTicks(min, max, height < 120 ? 2 : 4, display?.unit);
    if (display?.min != null) min = display.min;
    else min = Math.min(min, ticks[0]!);
    if (display?.max != null) max = display.max;
    else max = Math.max(max, ticks[ticks.length - 1]!);
    const interval = chartInterval(times);
    const first = times[0] ?? 0;
    const last = times[times.length - 1] ?? 1;
    const from = props.from ?? first;
    // A bar covers the time after its stamp, so the newest one needs room.
    const to = Math.max(props.to ?? last, bars ? last + interval : last);
    return {
      times,
      bars,
      stacked,
      bands,
      min,
      max: max > min ? max : min + 1,
      ticks: ticks.filter((tick) => tick >= min && tick <= max),
      lines: lines.filter((line) => line.value >= min && line.value <= max),
      interval,
      from,
      to: to > from ? to : from + 1,
    };
  }, [shown, display, height, props.from, props.to]);

  const labels = plot.ticks.map((tick) => grafanaValueText(tick, display?.unit, display?.decimals));
  const left = Math.ceil(Math.max(0, ...labels.map((row) => row.length)) * LABEL_PX) + 10;
  const innerWidth = Math.max(20, width - left - RIGHT);
  const innerHeight = Math.max(20, height - TOP - BOTTOM);
  const x = (t: number) => left + ((t - plot.from) / (plot.to - plot.from)) * innerWidth;
  const y = (value: number) =>
    TOP + innerHeight - ((value - plot.min) / (plot.max - plot.min)) * innerHeight;
  const timeAt = (px: number) =>
    plot.from + (Math.min(Math.max(px - left, 0), innerWidth) / innerWidth) * (plot.to - plot.from);
  const foot = y(Math.min(Math.max(0, plot.min), plot.max));

  function local(event: PointerEvent): number {
    return event.clientX - (box.current?.getBoundingClientRect().left ?? 0);
  }
  function point(event: PointerEvent): void {
    const at = timeAt(local(event)) - (plot.bars ? plot.interval / 2 : 0);
    const index = nearestIndex(plot.times, at);
    if (index >= 0) setCursor({ index, x: event.clientX, y: event.clientY });
  }
  function onDown(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || (event.target as Element).closest("button")) return;
    point(event);
    if (!props.onZoom || event.pointerType === "touch") return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const px = local(event);
    setDrag({ start: px, end: px });
  }
  function onMove(event: PointerEvent): void {
    point(event);
    if (drag) setDrag({ start: drag.start, end: local(event) });
  }
  function onUp(): void {
    if (!drag) return;
    setDrag(null);
    if (Math.abs(drag.end - drag.start) < MIN_DRAG) return;
    const a = timeAt(Math.min(drag.start, drag.end));
    const b = timeAt(Math.max(drag.start, drag.end));
    if (b - a >= 1_000) props.onZoom?.(Math.round(a), Math.round(b));
  }
  function onKey(event: KeyboardEvent): void {
    if (event.key === "Escape" && (cursor || drag)) {
      event.stopPropagation();
      setCursor(null);
      setDrag(null);
      return;
    }
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step || !plot.times.length) return;
    event.preventDefault();
    const end = plot.times.length - 1;
    const index = cursor ? Math.min(end, Math.max(0, cursor.index + step)) : end;
    const rect = box.current?.getBoundingClientRect();
    setCursor({
      index,
      x: (rect?.left ?? 0) + x(plot.times[index]!),
      y: (rect?.top ?? 0) + TOP,
    });
  }

  const at = cursor ? plot.times[cursor.index] : undefined;
  const readings =
    at == null
      ? []
      : shown
          .flatMap(({ row, slot }) => {
            const value = row.points.find((entry) => entry.t === at)?.value;
            return value == null ? [] : [{ name: row.name, slot, value }];
          })
          .sort((a, b) => b.value - a.value);
  const slotWidth = (plot.interval / (plot.to - plot.from)) * innerWidth;
  const groups = plot.stacked ? 1 : Math.max(1, shown.length);
  const barWidth = Math.min(24, Math.max(1, (slotWidth - (slotWidth > 5 ? 2 : 0.5)) / groups));

  return (
    <div
      ref={box}
      className={`grafana-chart${props.onZoom ? " zooms" : ""}`}
      style={{ height }}
      role="group"
      aria-label={`${props.label} chart`}
      aria-description={
        props.onZoom
          ? "Left and Right read the values. Drag across the chart to zoom."
          : "Left and Right read the values."
      }
      tabIndex={0}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => setDrag(null)}
      onPointerLeave={() => (drag ? undefined : setCursor(null))}
      onBlur={() => setCursor(null)}
      onKeyDown={onKey}
    >
      <svg width={width} height={height} aria-hidden="true">
        <clipPath id={clip}>
          <rect x={left} y={0} width={innerWidth} height={TOP + innerHeight + 1} />
        </clipPath>
        {plot.ticks.map((tick, i) => (
          <g key={tick}>
            <line
              className="grafana-grid"
              x1={left}
              x2={left + innerWidth}
              y1={y(tick)}
              y2={y(tick)}
            />
            <text className="grafana-tick" x={left - 6} y={y(tick) + 4} textAnchor="end">
              {labels[i]}
            </text>
          </g>
        ))}
        {timeTicks(plot.from, plot.to, Math.max(2, Math.floor(innerWidth / 80))).map((tick) => {
          const px = x(tick.t);
          // A label hanging off the end would be cut in half.
          if (px < left + 12 || px > left + innerWidth - 14) return null;
          return (
            <text key={tick.t} className="grafana-tick" x={px} y={height - 5} textAnchor="middle">
              {tick.label}
            </text>
          );
        })}
        <g clipPath={`url(#${clip})`}>
          {plot.bands.map((band, order) => {
            const { row, slot } = shown[order]!;
            const color = seriesColor(slot);
            if (plot.bars) {
              const shift = plot.stacked ? 0 : order * barWidth;
              return (
                <g key={`${slot}:${row.name}`} fill={color} data-series={row.name}>
                  {band.map((entry) => {
                    if (!entry || entry.high === entry.low) return null;
                    const low = plot.stacked ? y(entry.low) - (entry.low ? 1 : 0) : foot;
                    return (
                      <path
                        key={entry.t}
                        className={entry.t === at ? "on" : undefined}
                        d={barPath(x(entry.t) + shift, barWidth, y(entry.high), low)}
                      />
                    );
                  })}
                </g>
              );
            }
            const paths = bandPaths(band, x, y);
            const base = plot.stacked ? paths.area : bandPaths(clampLow(band, plot.min), x, y).area;
            return (
              <g key={`${slot}:${row.name}`} data-series={row.name}>
                {plot.stacked || shown.length === 1 ? (
                  <path className="grafana-area" d={base} fill={color} />
                ) : null}
                <path className="grafana-line" d={paths.line} stroke={color} />
                {paths.dots.map((dot) => (
                  <circle key={dot.x} cx={dot.x} cy={dot.y} r={2.5} fill={color} />
                ))}
              </g>
            );
          })}
        </g>
        {plot.lines.map((line) => (
          <g key={line.value} className="grafana-threshold">
            <line x1={left} x2={left + innerWidth} y1={y(line.value)} y2={y(line.value)} />
            {props.compact ? null : (
              <text x={left + innerWidth - 2} y={y(line.value) - 4} textAnchor="end">
                {`${line.tone ? THRESHOLD_NAME[line.tone] : "Limit"} ${grafanaValueText(
                  line.value,
                  display?.unit,
                  display?.decimals,
                )}`}
              </text>
            )}
          </g>
        ))}
        {at != null ? (
          <g className="grafana-cursor">
            {plot.bars ? null : <line x1={x(at)} x2={x(at)} y1={TOP} y2={TOP + innerHeight} />}
            {plot.bars
              ? null
              : plot.bands.map((band, order) => {
                  const entry = band.find((item) => item?.t === at);
                  return entry ? (
                    <circle
                      key={shown[order]!.slot}
                      cx={x(at)}
                      cy={y(entry.high)}
                      r={4}
                      fill={seriesColor(shown[order]!.slot)}
                    />
                  ) : null;
                })}
          </g>
        ) : null}
        {drag && Math.abs(drag.end - drag.start) >= MIN_DRAG ? (
          <rect
            className="grafana-brush"
            x={Math.max(left, Math.min(drag.start, drag.end))}
            y={TOP}
            width={
              Math.min(left + innerWidth, Math.max(drag.start, drag.end)) -
              Math.max(left, Math.min(drag.start, drag.end))
            }
            height={innerHeight}
          />
        ) : null}
      </svg>
      {(props.annotations ?? [])
        .filter((row) => row.time >= plot.from && row.time <= plot.to)
        .map((row) => (
          <button
            key={row.id}
            type="button"
            className="grafana-annotation"
            style={{ left: x(row.time), height: TOP + innerHeight }}
            aria-label={row.text || "Annotation"}
            title={row.text}
            onClick={() => props.onAnnotation?.(row)}
          />
        ))}
      <span className="sr-only" aria-live="polite">
        {at != null && readings.length
          ? `${chartTime(at)}: ${readings
              .slice(0, 5)
              .map((row) => `${row.name} ${valueText(row.value, display)}`)
              .join(", ")}`
          : ""}
      </span>
      {cursor && at != null && readings.length && !drag
        ? createPortal(
            <div className="grafana-tooltip" style={tooltipPlace(cursor, readings.length)}>
              <p>{chartTime(at)}</p>
              <ul>
                {readings.slice(0, TOOLTIP_ROWS).map((row) => (
                  <li key={`${row.slot}:${row.name}`}>
                    <i style={{ background: seriesColor(row.slot) }} aria-hidden="true" />
                    <span>{row.name}</span>
                    <strong>{valueText(row.value, display)}</strong>
                  </li>
                ))}
              </ul>
              {readings.length > TOOLTIP_ROWS ? <p>{readings.length - TOOLTIP_ROWS} more</p> : null}
            </div>,
            // Stay inside the themed element, or the colours fall back to the default theme.
            box.current?.closest("[data-theme]") ?? document.body,
          )
        : null}
    </div>
  );
}

export function GrafanaLegend(props: {
  series: GrafanaPanelSeries[];
  hidden: ReadonlySet<number>;
  onToggle: (index: number) => void;
}) {
  if (props.series.length < 2) return null;
  return (
    <ul className="grafana-legend" aria-label="Series">
      {props.series.map((row, index) => (
        <li key={`${index}:${row.name}`}>
          <button
            type="button"
            aria-pressed={!props.hidden.has(index)}
            title={props.hidden.has(index) ? `Show ${row.name}` : `Hide ${row.name}`}
            onClick={() => props.onToggle(index)}
          >
            <i style={{ background: seriesColor(index) }} aria-hidden="true" />
            <span>{row.name}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function valueText(value: number, display?: GrafanaPanelDisplay): string {
  return grafanaValueText(value, display?.unit, display?.decimals);
}

/** An area is filled to the bottom of the axis, which is not always zero. */
function clampLow(
  band: ReturnType<typeof chartBands>[number],
  min: number,
): ReturnType<typeof chartBands>[number] {
  return min > 0 ? band.map((row) => (row ? { ...row, low: min } : null)) : band;
}

function tooltipPlace(
  cursor: { x: number; y: number },
  rows: number,
): { left: number; top: number; maxWidth: number } {
  const height = 44 + Math.min(rows, TOOLTIP_ROWS + 1) * 20;
  const right = cursor.x + 14 + TOOLTIP_WIDTH > window.innerWidth;
  return {
    left: Math.max(8, right ? cursor.x - 14 - TOOLTIP_WIDTH : cursor.x + 14),
    top: Math.max(8, Math.min(cursor.y + 14, window.innerHeight - height - 8)),
    maxWidth: TOOLTIP_WIDTH,
  };
}

function useWidth(ref: { current: HTMLElement | null }): number {
  const [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth) setWidth(el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}
