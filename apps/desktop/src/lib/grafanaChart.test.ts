import { describe, expect, it } from "vitest";
import {
  bandDomain,
  bandPaths,
  chartBands,
  chartInterval,
  chartTimes,
  nearestIndex,
  niceTicks,
  rangeLabel,
  seriesStats,
  timeTicks,
} from "./grafanaChart";

const series = [
  {
    name: "a",
    points: [
      { t: 0, value: 1 },
      { t: 10, value: null },
      { t: 20, value: 3 },
      { t: 30, value: 4 },
    ],
  },
  {
    name: "b",
    points: [
      { t: 0, value: 2 },
      { t: 10, value: 5 },
      { t: 20, value: 1 },
    ],
  },
];

describe("grafana chart geometry", () => {
  it("picks round ticks that cover the data", () => {
    expect(niceTicks(0, 97)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(0, 0.3, 3)).toEqual([0, 0.1, 0.2, 0.3]);
    expect(niceTicks(-5, 5, 2)).toEqual([-5, 0, 5]);
    expect(niceTicks(0, 0)[0]).toBe(0);
    expect(niceTicks(Number.NaN, 1)).toEqual([0, 1]);
  });

  it("steps byte axes in powers of 1024", () => {
    const gib = 1024 ** 3;
    expect(niceTicks(0, 1.9 * gib, 2, "bytes").map((n) => n / gib)).toEqual([0, 1, 2]);
  });

  it("puts time ticks on the reader's clock", () => {
    const from = new Date(2026, 9, 21, 1, 10).getTime();
    const ticks = timeTicks(from, from + 24 * 3_600_000, 4);
    expect(ticks.map((row) => new Date(row.t).getHours())).toEqual([6, 12, 18, 0]);
    expect(ticks[0]!.label).toBe("06:00");
    expect(ticks[3]!.label).toContain("22");
    expect(timeTicks(5, 5)).toEqual([]);
  });

  it("breaks the line at a gap and keeps a lone point", () => {
    const [a] = chartBands(series, chartTimes(series), false);
    const paths = bandPaths(
      a!,
      (t) => t,
      (v) => v,
    );
    expect(paths.line).toBe("M20.0,3.0L30.0,4.0");
    expect(paths.dots).toEqual([{ x: 0, y: 1 }]);
  });

  it("stacks each series on the ones before it", () => {
    const [, b] = chartBands(series, chartTimes(series), true);
    expect(b).toEqual([
      { t: 0, low: 1, high: 3 },
      { t: 10, low: 0, high: 5 },
      { t: 20, low: 3, high: 4 },
      null,
    ]);
    expect(bandDomain(chartBands(series, chartTimes(series), true), { zero: true })).toEqual([
      0, 5,
    ]);
  });

  it("finds the nearest sample and the usual spacing", () => {
    expect(nearestIndex([0, 10, 20], 14)).toBe(1);
    expect(nearestIndex([0, 10, 20], 16)).toBe(2);
    expect(nearestIndex([0, 10, 20], 999)).toBe(2);
    expect(nearestIndex([], 1)).toBe(-1);
    expect(chartInterval([0, 10, 20, 500])).toBe(10);
  });

  it("leaves gaps out of the averages", () => {
    expect(seriesStats(series[0]!.points)).toEqual({ last: 4, min: 1, max: 4, avg: 8 / 3 });
    expect(seriesStats([{ t: 1, value: null }])).toEqual({});
  });

  it("names ranges in words", () => {
    expect(rangeLabel({ from: "now-6h", to: "now" })).toBe("Last 6 hours");
    expect(rangeLabel({ from: "now-1h", to: "now" })).toBe("Last 1 hour");
    expect(rangeLabel({ from: "now/d", to: "now" })).toBe("Today");
    expect(rangeLabel({ from: "now-3h", to: "now-1h" })).toBe("now-3h to now-1h");
  });
});
