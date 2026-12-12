import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clockListenerCount,
  formatToolDuration,
  subscribeClock,
  toolCallTiming,
} from "./toolTiming";

describe("formatToolDuration", () => {
  it("formats compactly", () => {
    expect(formatToolDuration(400)).toBe("0s");
    expect(formatToolDuration(12_000)).toBe("12s");
    expect(formatToolDuration(64_000)).toBe("1m 4s");
    expect(formatToolDuration(120_000)).toBe("2m");
    expect(formatToolDuration(3_720_000)).toBe("1h 2m");
    expect(formatToolDuration(3_600_000)).toBe("1h");
    expect(formatToolDuration(-5)).toBe("0s");
  });
});

describe("toolCallTiming", () => {
  const startedAt = "2020-01-01T00:00:00.000Z";
  const t0 = Date.parse(startedAt);

  it("shows live elapsed time while running", () => {
    expect(toolCallTiming({ startedAt }, t0 + 12_400)).toBe("12s");
  });

  it("shows the duration once done, hiding sub-second calls", () => {
    expect(toolCallTiming({ startedAt, finishedAt: "2020-01-01T00:01:04.000Z" }, 0)).toBe("1m 4s");
    expect(toolCallTiming({ startedAt, finishedAt: "2020-01-01T00:00:00.300Z" }, 0)).toBe(
      undefined,
    );
  });

  it("ignores bad timestamps", () => {
    expect(toolCallTiming({ startedAt: "nope" }, t0)).toBeUndefined();
  });
});

describe("subscribeClock", () => {
  afterEach(() => vi.useRealTimers());

  it("runs one interval for all listeners and stops when the last leaves", () => {
    vi.useFakeTimers();
    const a = vi.fn();
    const b = vi.fn();
    const stopA = subscribeClock(a);
    const stopB = subscribeClock(b);
    expect(clockListenerCount()).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    stopA();
    stopB();
    expect(clockListenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
