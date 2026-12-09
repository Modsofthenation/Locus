import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { AgentSession, Automation, AutomationRun, SlackReviewActive } from "@locus/shared";
import {
  LANE_LABEL,
  buildSwarm,
  filterSwarm,
  formatElapsed,
  isLive,
  readSwarmHidden,
  rosterOrder,
  swarmLabel,
  swarmStatusLine,
  writeSwarmHidden,
  type SwarmFilter,
  type SwarmKind,
  type SwarmRange,
  type SwarmRun,
  type SwarmTarget,
  type ToolLane,
} from "@/lib/agentSwarm";
import {
  FORAGER_S,
  createSwarm,
  foragerPoint,
  hitFlock,
  hiveRadius,
  resizeSwarm,
  stepSwarm,
  syncSwarm,
  type SwarmFlock,
  type SwarmSim,
} from "@/lib/swarmSim";
import { showErrorNotice, showNotice } from "@/lib/notice";
import {
  SWARM_CLIP_MS,
  canRecordCanvas,
  clipFileName,
  recordCanvas,
  saveClip,
  type CanvasClip,
} from "@/lib/swarmRecord";

const LANES: ToolLane[] = ["read", "search", "edit", "shell", "test", "web", "agent"];
const RANGE_NAME: Record<SwarmRange, string> = { 0: "Agents", 1: "Reviews", 2: "Jobs" };
const FILTERS: Array<{ id: SwarmFilter; label: string; range?: SwarmRange }> = [
  { id: "all", label: "All" },
  { id: "agents", label: "Agents", range: 0 },
  { id: "reviews", label: "Reviews", range: 1 },
  { id: "jobs", label: "Jobs", range: 2 },
];
const MAX_CANVAS_H = 380;

/**
 * Scouts for an empty hive: loose, nameless flocks drifting around it so first-run Home shows
 * what the swarm is before anything runs. They are never targets and never in the roster.
 */
const DORMANT_ROWS: SwarmRun[] = [0, 1, 2].map((n) => ({
  key: `dormant-${n}`,
  kind: n === 2 ? "review" : "agent",
  range: n === 2 ? 1 : 0,
  title: "",
  phase: "thinking",
  trail: [],
  subagents: 0,
  since: new Date(0).toISOString(),
  meta: [],
}));

type Palette = {
  bg: string;
  line: string;
  text: string;
  muted: string;
  accent: string;
  warn: string;
  danger: string;
  ok: string;
  hiveFill: string;
  kind: Record<SwarmKind, string>;
  lane: Record<ToolLane, string>;
  dark: boolean;
};

/** Resolve theme tokens (including color-mix) to colours a canvas accepts. */
function readPalette(probe: HTMLElement): Palette {
  const color = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color || "#888";
  };
  const bg = color("--bg");
  const rgb = bg.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
  const dark = (rgb[0]! * 299 + rgb[1]! * 587 + rgb[2]! * 114) / 1000 < 128;
  return {
    bg,
    line: color("--line"),
    text: color("--text"),
    muted: color("--muted"),
    accent: color("--accent"),
    warn: color("--warn"),
    danger: color("--danger"),
    ok: color("--ok"),
    hiveFill: color("--bg-2"),
    kind: {
      agent: color("--swarm-agent-body"),
      design: color("--swarm-design-body"),
      review: color("--swarm-review-body"),
      "slack-review": color("--swarm-review-body"),
      job: color("--swarm-job-body"),
    },
    lane: Object.fromEntries(
      LANES.concat("other").map((lane) => [lane, color(`--swarm-${lane}`)]),
    ) as Record<ToolLane, string>,
    dark,
  };
}

function flockColor(flock: SwarmFlock, palette: Palette): string {
  if (flock.leaving || flock.run.phase === "done") return palette.ok;
  if (flock.run.phase === "needs-you") return palette.warn;
  if (flock.run.phase === "error") return palette.danger;
  return palette.kind[flock.run.kind];
}

function hexPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    const px = x + r * Math.cos(a);
    const py = y + r * Math.sin(a);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function clip(text: string, max = 24): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function drawSwarm(
  ctx: CanvasRenderingContext2D,
  sim: SwarmSim,
  palette: Palette,
  hot: string | null,
  live: number,
  trails: boolean,
  /** Recording: paint the page colour (video has no transparency) and a caption. */
  filming = false,
) {
  const { width: w, height: h } = sim;
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  if (filming) {
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = palette.muted;
    ctx.font = `500 11px Outfit, system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(`Locus · ${live} live`, 10, h - 8);
  }
  ctx.translate(w / 2, h / 2);
  const hive = hiveRadius(sim);

  // Honeycomb hive: six faint cells around the core cell.
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.line;
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i;
    hexPath(ctx, Math.cos(a) * hive * 1.74, Math.sin(a) * hive * 1.74, hive * 0.92);
    ctx.stroke();
  }
  if (sim.pulse > 0) {
    ctx.globalAlpha = sim.pulse * 0.5;
    ctx.fillStyle = sim.pulseLane ? palette.lane[sim.pulseLane] : palette.accent;
    hexPath(ctx, 0, 0, hive * (1.15 + sim.pulse * 0.5));
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  hexPath(ctx, 0, 0, hive);
  ctx.fillStyle = palette.hiveFill;
  ctx.fill();
  const wantsYou = [...sim.flocks.values()].some((f) => !f.leaving && f.run.phase === "needs-you");
  ctx.strokeStyle = wantsYou ? palette.warn : palette.accent;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.fillStyle = palette.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${Math.round(hive * 0.8)}px Outfit, system-ui, sans-serif`;
  ctx.fillText(String(live), 0, -hive * 0.12);
  ctx.fillStyle = palette.muted;
  ctx.font = `500 ${Math.max(8, Math.round(hive * 0.34))}px Outfit, system-ui, sans-serif`;
  ctx.fillText("LOCUS", 0, hive * 0.5);

  // Foragers: one per tool call, out to the hive and back, in the lane's colour.
  ctx.lineCap = "round";
  for (const forager of sim.foragers) {
    const u = (sim.time - forager.t0) / FORAGER_S;
    const head = foragerPoint(sim, forager, u);
    if (!head) continue;
    ctx.strokeStyle = palette.lane[forager.lane];
    ctx.fillStyle = palette.lane[forager.lane];
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    let first = true;
    for (let k = 6; k >= 0; k--) {
      const point = foragerPoint(sim, forager, Math.max(0, u - k * 0.012));
      if (!point) continue;
      if (first) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
      first = false;
    }
    ctx.globalAlpha = 0.6;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }

  // The flocks: each particle a short dart along its heading.
  ctx.globalCompositeOperation = palette.dark ? "lighter" : "source-over";
  for (const flock of sim.flocks.values()) {
    const body = flockColor(flock, palette);
    const lane = flock.run.lane ? palette.lane[flock.run.lane] : body;
    ctx.lineWidth = flock.key === hot ? 2.2 : 1.7;
    for (const p of flock.particles) {
      ctx.strokeStyle = p.homing ? palette.ok : p.tint && isLive(flock.run) ? lane : body;
      const tail = trails ? p.trail : [];
      // Tapered trail: older segments fainter, ending in the particle's head.
      for (let k = 0; k + 3 < tail.length; k += 2) {
        ctx.globalAlpha = (0.12 + (k / tail.length) * 0.4) * (p.sub >= 0 ? 0.7 : 1);
        ctx.beginPath();
        ctx.moveTo(tail[k]!, tail[k + 1]!);
        ctx.lineTo(tail[k + 2]!, tail[k + 3]!);
        ctx.stroke();
      }
      const v = Math.hypot(p.vx, p.vy) || 1;
      const len = Math.min(4, 1.2 + v * 0.04);
      ctx.globalAlpha = p.sub >= 0 ? 0.7 : 0.95;
      ctx.beginPath();
      ctx.moveTo(
        tail.length >= 2 ? tail[tail.length - 2]! : p.x - (p.vx / v) * len,
        tail.length >= 2 ? tail[tail.length - 1]! : p.y - (p.vy / v) * len,
      );
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";

  // Name tags and the hover ring.
  ctx.font = `500 11px Outfit, system-ui, sans-serif`;
  ctx.textBaseline = "bottom";
  for (const flock of sim.flocks.values()) {
    if (flock.leaving || !flock.particles.length || flock.run.phase === "needs-you") continue;
    const isHot = flock.key === hot;
    if (isHot) {
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = palette.text;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(flock.cx, flock.cy, flock.radius + 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = isHot ? palette.text : palette.muted;
    ctx.fillText(clip(flock.run.tag ?? flock.run.title), flock.cx, flock.cy - flock.radius - 8);
  }
  ctx.restore();
}

function RosterRow(props: {
  row: SwarmRun;
  hot: boolean;
  now: number;
  onHover: (key: string | null) => void;
  onOpen?: (target: SwarmTarget) => void;
}) {
  const { row } = props;
  const live = isLive(row);
  const content = (
    <>
      <span className={`swarm-roster-dot phase-${row.phase} kind-${row.kind}`} aria-hidden="true" />
      <span className="swarm-roster-main">
        <span className="swarm-roster-title">{row.title}</span>
        <span className="swarm-roster-meta">{swarmStatusLine(row)}</span>
        {row.trail.length || row.progress ? (
          <span className="swarm-roster-extras" aria-hidden="true">
            {row.trail.map((bead) => (
              <i key={bead.id} className={`swarm-bead lane-${bead.lane}`} />
            ))}
            {row.progress ? (
              <span className="swarm-roster-progress">
                <span
                  style={{
                    width: `${Math.round((row.progress.done / Math.max(1, row.progress.total)) * 100)}%`,
                  }}
                />
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      <span className="swarm-roster-time">
        {live || row.phase === "needs-you"
          ? formatElapsed(row.since, props.now)
          : RANGE_NAME[row.range]}
      </span>
    </>
  );
  const shared = {
    className: `swarm-roster-row${props.hot ? " is-hot" : ""}`,
    onMouseEnter: () => props.onHover(row.key),
    onMouseLeave: () => props.onHover(null),
    onFocus: () => props.onHover(row.key),
    onBlur: () => props.onHover(null),
  };
  return (
    <li>
      {row.target && props.onOpen ? (
        <button
          type="button"
          {...shared}
          aria-label={swarmLabel(row, props.now)}
          onClick={() => props.onOpen!(row.target!)}
        >
          {content}
        </button>
      ) : (
        <div {...shared}>{content}</div>
      )}
    </li>
  );
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * Home's live swarm. Locus is the hive; every run in flight is a flock around it. Agents forage
 * close, reviews further out, jobs at the edge. A flock's behaviour is its state: tight and fast
 * while it uses tools, loose while it thinks, sweeping while it reviews, swarming the hive when it
 * needs you, scattered and still when it stalls, and flying home when it is done. Each tool call
 * sends a forager to the hive and back in the colour of the work. Subagents splinter off as small
 * satellite flocks. The roster beside it says the same in words and is the keyboard path.
 */
export function AgentSwarm(props: {
  sessions: AgentSession[];
  waitingIds: Set<string | undefined>;
  slackActive?: SlackReviewActive[];
  runs?: AutomationRun[];
  automations?: Automation[];
  onOpen?: (target: SwarmTarget) => void;
  agentWord?: string;
  /**
   * Shown beside a dormant hive when nothing has run yet: the first-run call to action. Without
   * it a quiet swarm still shows the resting hive, with a note in place of the roster.
   */
  idle?: ReactNode;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [hidden, setHidden] = useState(() => readSwarmHidden());
  const [filter, setFilter] = useState<SwarmFilter>("all");
  const [hot, setHot] = useState<string | null>(null);
  const [recording, setRecording] = useState<{ stop: () => void; until: number } | null>(null);
  const all = useMemo(
    () =>
      buildSwarm({
        sessions: props.sessions,
        waitingIds: props.waitingIds,
        slackActive: props.slackActive,
        runs: props.runs,
        automations: props.automations,
        now,
      }),
    [props.sessions, props.waitingIds, props.slackActive, props.runs, props.automations, now],
  );
  const hasRows = all.length > 0;
  // Nothing in flight: the hive rests with a few idle bees, but the swarm stays on Home.
  const dormant = !hasRows;
  const firstRun = dormant && Boolean(props.idle);
  // The first-run call to action never hides with the swarm.
  const collapsed = hidden && !firstRun;
  useEffect(() => {
    if (!hasRows) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRows]);

  const ranges = new Set(all.map((row) => row.range));
  const shownFilter =
    filter !== "all" && !FILTERS.some((f) => f.id === filter && ranges.has(f.range!))
      ? "all"
      : filter;
  const rows = filterSwarm(all, shownFilter);
  const simRows = dormant ? DORMANT_ROWS : rows;
  const needsYou = all.filter((row) => row.phase === "needs-you").length;
  const live = all.filter(isLive).length - needsYou;

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const simRef = useRef<SwarmSim | null>(null);
  const drawRef = useRef({ hot, live, rows: simRows, clip: false });
  drawRef.current = { hot, live, rows: simRows, clip: Boolean(recording) };

  // Keep the flocks in step with the runs.
  useEffect(() => {
    const sim = simRef.current;
    if (sim) syncSwarm(sim, simRows);
  }, [simRows]);

  // Canvas lifecycle: size, palette, and the animation loop.
  useEffect(() => {
    if (collapsed) return;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const probe = probeRef.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !wrap || !probe || !ctx) return;
    const reduced = prefersReducedMotion();
    let palette = readPalette(probe);
    let size = { w: 0, h: 0 };
    const fit = () => {
      const w = Math.max(200, Math.round(wrap.clientWidth));
      const h = Math.min(MAX_CANVAS_H, Math.round(w * 0.82));
      if (w === size.w && h === size.h) return;
      size = { w, h };
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!simRef.current) {
        simRef.current = createSwarm(w, h);
        syncSwarm(simRef.current, drawRef.current.rows, true);
        // Let the flocks settle into shape before the first frame.
        for (let i = 0; i < 90; i++) stepSwarm(simRef.current, 1 / 30);
      } else resizeSwarm(simRef.current, w, h);
    };
    fit();
    const paint = (trails: boolean) =>
      simRef.current &&
      drawSwarm(
        ctx,
        simRef.current,
        palette,
        drawRef.current.hot,
        drawRef.current.live,
        trails,
        drawRef.current.clip,
      );
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => fit()) : null;
    observer?.observe(wrap);

    if (reduced) {
      // Still frames: settle, draw, and redraw now and then as runs change.
      paint(false);
      const timer = window.setInterval(() => {
        palette = readPalette(probe);
        if (simRef.current) for (let i = 0; i < 30; i++) stepSwarm(simRef.current, 1 / 30);
        paint(false);
      }, 1000);
      return () => {
        observer?.disconnect();
        window.clearInterval(timer);
        simRef.current = null;
      };
    }

    let frame = 0;
    let last = performance.now();
    let sincePalette = 0;
    const tick = (at: number) => {
      const dt = (at - last) / 1000;
      last = at;
      sincePalette += dt;
      if (sincePalette > 2) {
        // Theme switches happen without a remount; pick up new tokens cheaply.
        palette = readPalette(probe);
        sincePalette = 0;
      }
      if (simRef.current) stepSwarm(simRef.current, dt);
      paint(true);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      // A re-show starts a fresh sky.
      simRef.current = null;
    };
  }, [collapsed]);

  // A clip outlives neither the swarm nor Home.
  useEffect(() => () => recording?.stop(), [recording]);

  const record = () => {
    const canvas = canvasRef.current;
    if (!canvas || recording) return;
    let clip: CanvasClip;
    try {
      clip = recordCanvas(canvas, SWARM_CLIP_MS);
    } catch (err) {
      showErrorNotice(err, "Could not record the swarm");
      return;
    }
    const started = Date.now();
    setNow(started);
    setRecording({ stop: clip.stop, until: started + SWARM_CLIP_MS });
    void clip.done
      .then((blob) => {
        if (!blob.size) throw new Error("The clip came out empty");
        saveClip(blob, clipFileName(blob.type));
        showNotice("Saved a swarm clip to your downloads");
      })
      .catch((err: unknown) => showErrorNotice(err, "Could not record the swarm"))
      .finally(() => setRecording(null));
  };

  const pointAt = (event: MouseEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    if (!sim) return undefined;
    const rect = event.currentTarget.getBoundingClientRect();
    return hitFlock(
      sim,
      event.clientX - rect.left - sim.width / 2,
      event.clientY - rect.top - sim.height / 2,
    );
  };
  const toggleHidden = () => {
    setHidden((value) => {
      writeSwarmHidden(!value);
      return !value;
    });
  };
  const count = [
    live ? `${live} live` : "",
    needsYou ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const hotRow = rows.find((row) => row.key === hot);

  return (
    <section
      className={`dash-panel agent-swarm${collapsed ? " is-collapsed" : ""}${dormant ? " is-dormant" : ""}`}
      data-testid="dash-swarm"
      id="dash-swarm"
      aria-labelledby="dash-swarm-title"
    >
      <header className="dash-panel-head">
        <h3 id="dash-swarm-title">
          {firstRun ? "Your hive is quiet" : "Live swarm"}
          {count ? <span className="dash-panel-count">{count}</span> : null}
        </h3>
        <div className="swarm-head-actions">
          {!collapsed && ranges.size > 1 ? (
            <div className="swarm-filters" role="group" aria-label="Show in the swarm">
              {FILTERS.filter((f) => f.id === "all" || ranges.has(f.range!)).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="swarm-filter"
                  aria-pressed={shownFilter === f.id}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          ) : null}
          {!dormant && !collapsed && canRecordCanvas(canvasRef.current) ? (
            <button
              type="button"
              className={`btn small${recording ? " primary" : " ghost"}`}
              data-testid="swarm-record"
              title="Save a 15 second clip of the swarm to share"
              onClick={() => (recording ? recording.stop() : record())}
            >
              {recording
                ? `Stop · ${Math.max(0, Math.ceil((recording.until - now) / 1000))}s`
                : "Record 15s"}
            </button>
          ) : null}
          {firstRun ? null : (
            <button
              type="button"
              className="btn small ghost"
              aria-expanded={!hidden}
              aria-controls="dash-swarm-body"
              onClick={toggleHidden}
            >
              {hidden ? "Show" : "Hide"}
            </button>
          )}
        </div>
      </header>
      {collapsed ? null : (
        <div className="swarm-layout" id="dash-swarm-body">
          <div className="swarm-stage">
            <div className="swarm-sky" ref={wrapRef}>
              <canvas
                ref={canvasRef}
                className={hotRow?.target ? "is-pointing" : undefined}
                role="img"
                aria-label={
                  firstRun
                    ? "The Locus hive, waiting for its first run."
                    : dormant
                      ? "The Locus hive, resting. Nothing is running right now."
                      : `Live swarm: ${live} ${props.agentWord ?? "agents"} and runs working around the Locus hive${
                          needsYou ? `, ${needsYou} waiting for you` : ""
                        }. The list beside it describes each one.`
                }
                onPointerMove={(event) => setHot(pointAt(event)?.key ?? null)}
                onPointerLeave={() => setHot(null)}
                onClick={(event) => {
                  const target = pointAt(event)?.run.target;
                  if (target) props.onOpen?.(target);
                }}
              />
              <span ref={probeRef} className="swarm-probe" aria-hidden="true" />
              {hotRow ? (
                <p className="swarm-tip" role="status">
                  <strong>{hotRow.title}</strong> · {swarmStatusLine(hotRow)}
                </p>
              ) : null}
            </div>
            <ul className="swarm-legend" aria-label="Forager colours">
              {LANES.map((lane) => (
                <li key={lane}>
                  <i className={`swarm-bead lane-${lane}`} aria-hidden="true" />
                  {LANE_LABEL[lane]}
                </li>
              ))}
            </ul>
          </div>
          {firstRun ? (
            <div className="swarm-idle" data-testid="swarm-idle">
              {props.idle}
            </div>
          ) : dormant ? (
            <div className="swarm-idle swarm-quiet" data-testid="swarm-quiet">
              <p>Nothing in flight. Agents, reviews and jobs show up here as soon as they start.</p>
            </div>
          ) : (
            <ol className="swarm-roster" aria-label="Runs in the swarm">
              {rosterOrder(rows).map((row) => (
                <RosterRow
                  key={row.key}
                  row={row}
                  hot={hot === row.key}
                  now={now}
                  onHover={setHot}
                  onOpen={props.onOpen}
                />
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
