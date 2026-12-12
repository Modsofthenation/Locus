import { useMemo } from "react";
import type { AgentSession } from "@locus/shared";
import type { SwarmTarget } from "@/lib/agentSwarm";
import {
  HISTORY_MS,
  formatDuration,
  formatSpend,
  swarmPulse,
  type SwarmHistoryEntry,
} from "@/lib/swarmMetrics";

const ACTIVITY_BUCKETS = 30;
const MAX_LANES = 3;

/** Stack runs into lanes so overlapping ones do not cover each other; the rest share the top. */
export function timelineLanes(entries: SwarmHistoryEntry[]): number[] {
  const ends: number[] = [];
  return entries.map((entry) => {
    let lane = ends.findIndex((end) => end <= entry.start);
    if (lane < 0) lane = ends.length < MAX_LANES ? ends.length : MAX_LANES - 1;
    ends[lane] = Math.max(ends[lane] ?? 0, entry.end);
    return lane;
  });
}

function entryLabel(entry: SwarmHistoryEntry, now: number): string {
  return [
    entry.title,
    entry.ok ? "finished" : "failed",
    `${formatDuration(now - entry.end)} ago`,
    `took ${formatDuration(entry.end - entry.start)}`,
    entry.usd != null ? formatSpend(entry.usd) : "",
    entry.pull != null ? `PR #${entry.pull}` : "",
    entry.detail ?? "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The last hour under the swarm: how busy it was (tool calls, faint bars) and each run that
 * finished or failed in it, as a bar from start to finish. A bar opens its run.
 */
export function SwarmTimeline(props: {
  entries: SwarmHistoryEntry[];
  sessions: AgentSession[];
  now: number;
  onOpen?: (target: SwarmTarget) => void;
}) {
  const { entries, now } = props;
  const from = now - HISTORY_MS;
  const pulse = useMemo(
    () => swarmPulse(props.sessions, now, HISTORY_MS, ACTIVITY_BUCKETS),
    [props.sessions, now],
  );
  const lanes = useMemo(() => timelineLanes(entries), [entries]);
  if (!entries.length && !pulse.total) return null;
  const peak = Math.max(1, ...pulse.buckets.map((b) => b.total));
  const failed = entries.filter((e) => !e.ok).length;
  const pct = (at: number) => Math.max(0, Math.min(100, ((at - from) / HISTORY_MS) * 100));
  return (
    <section className="swarm-timeline" data-testid="swarm-timeline" aria-label="The last hour">
      <header className="swarm-timeline-head">
        <span>Last hour</span>
        <span className="swarm-timeline-sum">
          {entries.length
            ? `${entries.length - failed} finished${failed ? ` · ${failed} failed` : ""}`
            : "Nothing finished"}
          {pulse.total ? ` · ${pulse.total} tool calls` : ""}
        </span>
      </header>
      <div className="swarm-timeline-track">
        <div className="swarm-timeline-activity" aria-hidden="true">
          {pulse.buckets.map((bucket, index) => (
            <span
              key={index}
              style={{ height: `${Math.round((bucket.total / peak) * 100)}%` }}
              title={`${bucket.total} tool call${bucket.total === 1 ? "" : "s"}`}
            />
          ))}
        </div>
        <ol className="swarm-timeline-runs">
          {entries.map((entry, index) => {
            const left = pct(entry.start);
            const width = Math.max(0.8, pct(entry.end) - left);
            const label = entryLabel(entry, now);
            return (
              <li
                key={entry.key}
                style={{
                  left: `${left}%`,
                  width: `${width}%`,
                  bottom: `${lanes[index]! * 9 + 4}px`,
                }}
              >
                <button
                  type="button"
                  className={`swarm-timeline-run kind-${entry.kind}${entry.ok ? " is-ok" : " is-failed"}${entry.pull != null ? " has-pull" : ""}`}
                  aria-label={label}
                  title={label}
                  disabled={!props.onOpen}
                  onClick={() => props.onOpen?.(entry.target)}
                />
              </li>
            );
          })}
        </ol>
      </div>
      <div className="swarm-timeline-axis" aria-hidden="true">
        <span>60m ago</span>
        <span>30m</span>
        <span>now</span>
      </div>
    </section>
  );
}
