import { useEffect, useState, useMemo, useRef } from "react";
import { sessionDisplayName, type AgentSession, type SwarmEvent } from "@locus/shared";
import { api } from "@/lib/api";
import { saveClip } from "@/lib/swarmRecord";
import { anonymousReplay, reviewEvents } from "@/lib/swarmReview";
import { formatDuration } from "@/lib/swarmMetrics";
import { pathsIn } from "@/lib/agentSwarm";

// Return the first index after the cursor, including simultaneous events together.
function upperBound(events: SwarmEvent[], at: number) {
  let lo = 0,
    hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid]!.at <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function sessionLabel(session: AgentSession) {
  return (
    sessionDisplayName(session)
      .replace(/\[\[paste:[^\]]*\]\]/gi, " ")
      .trim() || "Attachment"
  );
}

export function SwarmReplay({
  sessions,
  replay,
  onSelect,
}: {
  sessions: AgentSession[];
  replay: boolean;
  onSelect: (id: string) => void;
}) {
  const [archive, setArchive] = useState<{ days: number; events: SwarmEvent[] }>({
    days: 0,
    events: [],
  });
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(replay);
  const [agent, setAgent] = useState("");
  const [kind, setKind] = useState("all");
  const [cursor, setCursor] = useState<number | null>(null);
  const [speed, setSpeed] = useState(1);
  const [play, setPlay] = useState(false);
  useEffect(() => {
    if (!replay) return;
    let active = true;
    api
      .swarmJournal()
      .then((data) => {
        if (active) setArchive(data);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setSaving(false);
      });
    return () => {
      active = false;
    };
  }, [replay]);
  const scopedAgent = kind === "overlap" ? "" : agent;
  // Keep the full selected session history even when other runs fill the global cap.
  const history = useMemo(
    () =>
      reviewEvents(
        scopedAgent ? sessions.filter((s) => s.id === scopedAgent) : sessions,
        archive.events,
      ),
    [sessions, archive.events, scopedAgent],
  );
  const names = useMemo(() => new Map(sessions.map((s) => [s.id, sessionLabel(s)])), [sessions]);
  const events = useMemo(
    () =>
      history.filter(
        (e) =>
          (!agent || e.session === agent || (e.kind === "overlap" && e.peer === agent)) &&
          (kind === "all" || (kind === "errors" ? e.state === "failed" : e.kind === kind)),
      ),
    [history, kind, agent],
  );
  const firstError = useMemo(() => events.find((e) => e.state === "failed"), [events]);
  const list = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(60);
  function reset() {
    setPlay(false);
    setCursor(null);
    setLimit(60);
    list.current?.scrollTo?.(0, 0);
  }
  const details = useMemo(() => {
    const map = new Map<string, { text: string; duration?: number; paths: string[] }>();
    const wanted = new Set(history.map((e) => JSON.stringify([e.session, e.id])));
    for (const s of sessions)
      for (const m of s.messages)
        if (!m.hidden)
          for (const c of m.toolCalls ?? []) {
            const key = JSON.stringify([s.id, JSON.stringify([m.id, c.id])]);
            if (!wanted.has(key)) continue;
            map.set(key, {
              text: c.name,
              paths: pathsIn(c),
              duration: c.finishedAt
                ? Date.parse(c.finishedAt) - Date.parse(c.startedAt)
                : undefined,
            });
          }
    return map;
  }, [sessions, history]);
  const from = events[0]?.at ?? 0;
  const to = events.at(-1)?.at ?? 0;
  const at = replay ? Math.min(to, Math.max(from, cursor ?? to)) : to;
  useEffect(() => {
    if (!play || !replay) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const elapsed = (now - last) * speed;
      last = now;
      setCursor((v) => Math.min(to, (v ?? from) + elapsed));
    }, 100);
    return () => clearInterval(timer);
  }, [play, replay, speed, to, from]);
  useEffect(() => {
    if (at === to) setPlay(false);
  }, [at, to]);
  function seek(v: number) {
    list.current?.scrollTo?.(0, 0);
    setPlay(false);
    setCursor(v);
  }
  const kinds = useMemo(
    () => [...new Set([...history.map((e) => e.kind), "overlap"])].sort(),
    [history],
  );
  const track = useRef<HTMLDivElement>(null);
  const [bins, setBins] = useState(100);
  const hasTrack = replay && events.length > 0;
  useEffect(() => {
    if (!hasTrack || !track.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setBins(Math.max(1, Math.min(100, Math.floor(entry.contentRect.width / 10))));
    });
    observer.observe(track.current);
    return () => observer.disconnect();
  }, [hasTrack]);
  const markers = useMemo(() => {
    const marks = new Map<number, SwarmEvent>();
    for (const event of events) {
      const bucket = Math.round((bins * (event.at - from)) / Math.max(1, to - from));
      if (marks.get(bucket)?.state !== "failed") marks.set(bucket, event);
    }
    return [...marks].map(([bucket, event]) => ({
      x: (100 * bucket) / bins,
      event,
      label: new Date(event.at).toLocaleString() + " · " + event.kind + " " + event.state,
    }));
  }, [events, from, to, bins]);
  const end = upperBound(events, at);
  const previous = upperBound(events, Math.ceil(at) - 1) - 1;
  const visible = useMemo(
    () =>
      events
        .slice(Math.max(0, end - limit), end)
        .reverse()
        .map((event) => {
          const stamp = new Date(event.at);
          return { event, time: stamp.toLocaleTimeString(), date: stamp.toLocaleString() };
        }),
    [events, end, limit],
  );
  return (
    <div className="swarm-review">
      <div className="swarm-tools swarm-event-filters">
        <select
          aria-label="Event session"
          value={agent}
          onChange={(e) => {
            setAgent(e.target.value);
            setKind("all");
            reset();
          }}
        >
          <option value="">All sessions</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {names.get(s.id)}
            </option>
          ))}
        </select>
        <select
          aria-label="Event category"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            reset();
          }}
        >
          <option value="all">All events</option>
          <option value="errors">Failures</option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {k[0]!.toUpperCase() + k.slice(1)}
            </option>
          ))}
        </select>
        <span>
          {events.length.toLocaleString()} {events.length === 1 ? "event" : "events"}
        </span>
        {replay && (
          <>
            <button
              disabled={!events.length}
              onClick={() =>
                saveClip(
                  new Blob([JSON.stringify(anonymousReplay(events))], { type: "application/json" }),
                  "swarm-replay.json",
                )
              }
            >
              Export anonymous JSON
            </button>
            <label>
              Local archive{" "}
              <select
                disabled={saving || error}
                value={archive.days}
                onChange={(e) => {
                  setSaving(true);
                  api
                    .swarmJournal(+e.target.value)
                    .then(setArchive)
                    .catch(() => setError(true))
                    .finally(() => setSaving(false));
                }}
              >
                {[0, 1, 7, 30].map((n) => (
                  <option key={n} value={n}>
                    {n ? n + (n === 1 ? " day" : " days") : "Off · clear"}
                  </option>
                ))}
              </select>
            </label>
            {error && <span role="alert">Archive unavailable. Showing session history.</span>}
          </>
        )}
      </div>
      {hasTrack && (
        <>
          <div className="swarm-tools swarm-playback">
            <button
              disabled={from === to}
              onClick={() => {
                if (at === to) setCursor(from);
                list.current?.scrollTo?.(0, 0);
                setPlay(!play);
              }}
            >
              {play ? "Pause" : "Play"}
            </button>
            <select
              aria-label="Replay speed"
              value={speed}
              onChange={(e) => setSpeed(+e.target.value)}
            >
              {[1, 2, 5, 10].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
            <button disabled={previous < 0} onClick={() => seek(events[previous]!.at)}>
              Previous
            </button>
            <button disabled={end >= events.length} onClick={() => seek(events[end]!.at)}>
              Next
            </button>
            <button disabled={!firstError} onClick={() => firstError && seek(firstError.at)}>
              First error
            </button>
            <button disabled={cursor === null} onClick={reset}>
              Latest
            </button>
            <time>{new Date(at).toLocaleString()}</time>
          </div>
          <div className="swarm-scrubber">
            <div ref={track} className="swarm-track" role="group" aria-label="Event markers">
              {markers.map(({ x, event, label }) => (
                <button
                  key={x}
                  style={{
                    left: x + "%",
                    background:
                      event.state === "failed" || event.kind === "overlap"
                        ? "var(--danger)"
                        : event.kind === "edit"
                          ? "var(--accent)"
                          : event.kind === "test"
                            ? "var(--ok)"
                            : "var(--muted)",
                  }}
                  tabIndex={-1}
                  aria-label={"Seek to " + label}
                  title={label}
                  onClick={() => seek(event.at)}
                />
              ))}
              <i style={{ left: (100 * (at - from)) / Math.max(1, to - from) + "%" }} />
            </div>
            <input
              type="range"
              aria-label="Replay time"
              aria-valuetext={new Date(at).toLocaleString()}
              min={from}
              max={to}
              disabled={from === to}
              value={at}
              onChange={(e) => seek(+e.target.value)}
            />
            <div className="swarm-scale">
              <time>{new Date(from).toLocaleString()}</time>
              <time>{new Date(to).toLocaleString()}</time>
            </div>
          </div>
        </>
      )}
      {events.length === 0 ? (
        <p role="status">
          {saving
            ? "Loading history…"
            : agent || kind !== "all"
              ? "No events match these filters."
              : "No recorded activity yet."}
        </p>
      ) : (
        <div
          ref={list}
          className="swarm-events"
          role="region"
          aria-label="Recorded activity"
          tabIndex={0}
        >
          {visible.map(({ event: e, time, date }) => {
            const detail = details.get(JSON.stringify([e.session, e.id]));
            const label =
              (e.peer ? (names.get(e.peer) ?? "Peer") + " → " : "") + names.get(e.session);
            const info = [
              detail?.duration != null && (e.state === "finish" || e.state === "failed")
                ? formatDuration(detail.duration)
                : null,
              detail?.paths.length ? detail.paths.join(", ") : detail?.text,
            ]
              .filter(Boolean)
              .join(" · ");

            return (
              <div
                key={JSON.stringify([e.session, e.id, e.kind, e.state, e.peer])}
                className="swarm-event"
                data-state={e.state}
              >
                {replay ? (
                  <button
                    className="swarm-stamp"
                    title={"Seek to " + date}
                    onClick={() => seek(e.at)}
                  >
                    {time}
                  </button>
                ) : (
                  <time title={date}>{time}</time>
                )}
                <span className="swarm-event-kind">
                  {e.kind}{" "}
                  {e.state === "start" ? "started" : e.state === "finish" ? "finished" : e.state}
                </span>
                <button
                  className="swarm-event-session"
                  title={label}
                  onClick={() => onSelect(e.session)}
                >
                  {label}
                </button>
                {info && (
                  <span className="swarm-event-detail" title={info}>
                    {info}
                  </span>
                )}
              </div>
            );
          })}
          {end > limit && <button onClick={() => setLimit(limit + 60)}>Earlier events</button>}
        </div>
      )}
    </div>
  );
}
