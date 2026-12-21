import { useCallback, useSyncExternalStore } from "react";
import { SLOW_TOOL_CALL_MS, type ToolCall } from "@locus/shared";
import { clockNow, subscribeClock, toolCallTiming } from "@/lib/toolTiming";

/** Live elapsed time while a call runs (shared 1s clock), its duration once done. */
export function ToolTiming({
  call,
}: {
  call: Pick<ToolCall, "startedAt" | "finishedAt" | "approval">;
}) {
  const running = !call.finishedAt;
  const now = useSyncExternalStore(
    useCallback(
      (notify: () => void) => (running ? subscribeClock(notify) : () => undefined),
      [running],
    ),
    clockNow,
  );
  const text = toolCallTiming(call, now);
  if (!text) return null;
  const start = Date.parse(call.startedAt);
  const end = call.finishedAt ? Date.parse(call.finishedAt) : now;
  // A call waiting on the operator is not slow; the wait is theirs.
  const waiting = call.approval === "needed" && !call.finishedAt;
  const slow =
    !waiting && Number.isFinite(start) && Number.isFinite(end) && end - start >= SLOW_TOOL_CALL_MS;
  return (
    <span
      className={`tool-chip-time${slow ? " slow" : ""}`}
      data-testid="tool-chip-time"
      title={slow ? "Slow call" : undefined}
    >
      {" · "}
      {text}
    </span>
  );
}
