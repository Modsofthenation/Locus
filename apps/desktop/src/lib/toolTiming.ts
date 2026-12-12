import type { ToolCall } from "@locus/shared";

/** Compact duration: "4s", "1m 4s", "1h 2m". */
export function formatToolDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return s ? `${m}m ${s}s` : `${m}m`;
}

/**
 * Elapsed time for a running call (live, from `now`) or its duration once done.
 * Done calls under a second show nothing; unknown or bad timestamps show nothing.
 */
export function toolCallTiming(
  call: Pick<ToolCall, "startedAt" | "finishedAt">,
  now: number,
): string | undefined {
  const start = Date.parse(call.startedAt);
  if (!Number.isFinite(start)) return undefined;
  if (call.finishedAt) {
    const end = Date.parse(call.finishedAt);
    if (!Number.isFinite(end) || end - start < 1000) return undefined;
    return formatToolDuration(end - start);
  }
  return formatToolDuration(now - start);
}

type Listener = (now: number) => void;
const listeners = new Set<Listener>();
let timer: ReturnType<typeof setInterval> | null = null;
let current = Date.now();

/** One shared 1s clock for every live timer; it only runs while something listens. */
export function subscribeClock(listener: Listener): () => void {
  listeners.add(listener);
  if (!timer) {
    current = Date.now();
    timer = setInterval(() => {
      current = Date.now();
      for (const fn of listeners) fn(current);
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/**
 * Current clock time, stable between ticks (a useSyncExternalStore snapshot must not change
 * between two reads with no update in between). Idle, it rounds to the second.
 */
export function clockNow(): number {
  return timer ? current : Math.floor(Date.now() / 1000) * 1000;
}

/** Listener count, for tests. */
export function clockListenerCount(): number {
  return listeners.size;
}
