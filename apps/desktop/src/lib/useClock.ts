import { useCallback, useSyncExternalStore } from "react";

/**
 * One shared timer per period: every component reading `useClock(1000)` re-renders on the same
 * tick, and nothing else does. Lets a list of "3m 12s" labels tick without re-rendering (or
 * re-deriving) the list itself. The timer runs only while something is subscribed.
 */
type Ticker = { now: number; listeners: Set<() => void>; timer?: number };

const tickers = new Map<number, Ticker>();

function ticker(period: number): Ticker {
  let entry = tickers.get(period);
  if (!entry) {
    entry = { now: Date.now(), listeners: new Set() };
    tickers.set(period, entry);
  }
  return entry;
}

function subscribe(period: number, listener: () => void): () => void {
  const entry = ticker(period);
  entry.listeners.add(listener);
  if (entry.timer == null) {
    entry.now = Date.now();
    entry.timer = window.setInterval(() => {
      entry.now = Date.now();
      for (const fn of [...entry.listeners]) fn();
    }, period);
  }
  return () => {
    entry.listeners.delete(listener);
    if (!entry.listeners.size && entry.timer != null) {
      window.clearInterval(entry.timer);
      entry.timer = undefined;
    }
  };
}

/** The time, updated every `period` ms while `enabled`. Disabled, it holds its last value. */
export function useClock(period = 1000, enabled = true): number {
  const listen = useCallback(
    (listener: () => void) => (enabled ? subscribe(period, listener) : () => undefined),
    [period, enabled],
  );
  return useSyncExternalStore(listen, () => ticker(period).now);
}
