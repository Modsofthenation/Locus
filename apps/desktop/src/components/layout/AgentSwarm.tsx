import { SwarmRoster } from "./SwarmRoster";
import { SwarmMap } from "./SwarmMap";
import { SwarmReplay } from "./SwarmReplay";
import { SwarmPlan } from "./SwarmPlan";
import { SwarmRace } from "./SwarmRace";
import { estimateUsd, sessionDisplayName } from "@locus/shared";
import { neighbours } from "@/lib/swarmReview";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  resolveUsageRates,
  type AgentSession,
  type Automation,
  type AutomationRun,
  type LocusConfig,
  type SlackReviewActive,
} from "@locus/shared";
import {
  LANE_LABEL,
  buildSwarm,
  filterSwarm,
  isLive,
  readSwarmHidden,
  rosterOrder,
  swarmLabel,
  swarmStatusLine,
  writeSwarmHidden,
  type SwarmFilter,
  type SwarmRange,
  type SwarmRun,
  type SwarmTarget,
} from "@/lib/agentSwarm";
import {
  createSwarm,
  hitFlock,
  linkSwarm,
  nextSwarmFrame,
  resizeSwarm,
  stepSwarm,
  syncSwarm,
  type SwarmSim,
} from "@/lib/swarmSim";
import { collisionLinks, swarmHistory, swarmLinks } from "@/lib/swarmMetrics";
import {
  isStalled,
  readAlertSettings,
  runAlerts,
  swarmBudget,
  writeAlertSettings,
  type SwarmAlert,
  type SwarmAlertSettings,
} from "@/lib/swarmAlerts";
import { useClock } from "@/lib/useClock";
import { SwarmStats, SwarmRunChips } from "./SwarmStats";
import { Elapsed, SwarmDetailCard, SwarmQuickActions } from "./SwarmDetail";
import { SwarmTimeline } from "./SwarmTimeline";
import { SwarmAlertsForm, playWaitingChime, usePopover } from "./SwarmAlertsMenu";
import { previewText } from "@/lib/previewText";
import { canRecordCanvas } from "@/lib/swarmRecord";
import { useSwarmRecording } from "@/lib/useSwarmRecording";

import { LANES, readPalette, drawSwarm, type DrawExtra } from "@/lib/swarmRenderer";
export { ageRings } from "@/lib/swarmRenderer";
const RANGE_NAME: Record<SwarmRange, string> = { 0: "Agents", 1: "Reviews", 2: "Jobs" };
const FILTERS: Array<{ id: SwarmFilter; label: string; range?: SwarmRange }> = [
  { id: "all", label: "All" },
  { id: "agents", label: "Agents", range: 0 },
  { id: "reviews", label: "Reviews", range: 1 },
  { id: "jobs", label: "Jobs", range: 2 },
];
const VIEWS = {
  Hive: "Watch live runs. Select a swarm for details or drag to pan.",
  Network: "Follow handoffs between runs and see where agents are editing the same files.",
  Workspace: "See files read or edited this turn. Shared edits appear first.",
  Race: "Compare parallel attempts by test results, changed files and cost.",
  Focus: "Follow one run, its handoffs and any shared edits.",
  Events: "Browse the latest recorded activity. Select a session to open it.",
  Timeline: "Replay recorded activity. Choose a point on the track or step between events.",
  Team: "Assign work to a Swarm team and control how many tasks run together.",
};
type SwarmView = keyof typeof VIEWS;
/** Views shown as tabs; the rest sit behind "More views" until one is picked. */
const PRIMARY_VIEWS: SwarmView[] = ["Hive", "Race"];
const MAX_CANVAS_H = 380;
const DISMISS_TITLE = "Hide on this device without resolving";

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

/** One line of plain text for a run: its status and latest activity, without markdown. */
function statusText(row: SwarmRun): string {
  return swarmStatusLine({ ...row, activity: previewText(row.activity, 200) || undefined });
}

/** The model a run is on, as the hive labels it: "#2 · qwen2.5" for a race attempt. */
export function runModelLabel(row: SwarmRun): string | undefined {
  return row.tag ?? row.model;
}

/** Hive and Race as tabs; every other view one click away under "More views". */
function SwarmViewTabs(props: { mode: SwarmView; onPick: (view: SwarmView) => void }) {
  const { open, setOpen, ref } = usePopover();
  const tabs = PRIMARY_VIEWS.includes(props.mode) ? PRIMARY_VIEWS : [...PRIMARY_VIEWS, props.mode];
  const more = (Object.keys(VIEWS) as SwarmView[]).filter((v) => !tabs.includes(v));
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [open]);
  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step || !items.length) return;
    event.preventDefault();
    items[(at + step + items.length) % items.length]?.focus();
  };
  return (
    <div className="swarm-views" role="group" aria-label="Swarm view" ref={ref}>
      {tabs.map((v) => (
        <button
          key={v}
          type="button"
          title={VIEWS[v]}
          aria-pressed={props.mode === v}
          onClick={() => props.onPick(v)}
        >
          {v}
        </button>
      ))}
      <button
        type="button"
        className="swarm-views-more"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="swarm-more-views"
        title="Network, Workspace, Focus, Events, Timeline and Team"
        onClick={() => setOpen((value) => !value)}
      >
        More views
      </button>
      {open ? (
        <div
          className="swarm-views-menu"
          role="menu"
          aria-label="More swarm views"
          ref={menuRef}
          onKeyDown={onMenuKey}
        >
          {more.map((v) => (
            <button
              key={v}
              type="button"
              role="menuitem"
              title={VIEWS[v]}
              onClick={() => {
                setOpen(false);
                props.onPick(v);
              }}
            >
              {v}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The ⋯ menu beside Full screen: the swarm's less-used controls in one place. Zoom and frame
 * rate (Hive only), a 15 second clip, the wall display, alert settings, and Hide.
 */
function SwarmOptions(props: {
  alerts: number;
  settings?: { value: SwarmAlertSettings; onChange: (next: SwarmAlertSettings) => void };
  view?: ReactNode;
  onRecord?: () => void;
  onWall?: () => void;
  waiting: number;
  onDismissAll?: () => void;
  dismissed: number;
  onRestore?: () => void;
  onHide?: () => void;
}) {
  const { open, setOpen, ref } = usePopover();
  const [alertsOpen, setAlertsOpen] = useState(false);
  const act = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const badge = props.alerts ? <span className="swarm-alerts-badge">{props.alerts}</span> : null;
  return (
    <div className="swarm-options" ref={ref}>
      <button
        type="button"
        className={`btn small ghost swarm-options-btn${props.alerts ? " has-alerts" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={
          props.alerts
            ? `Swarm options, ${props.alerts} alert${props.alerts === 1 ? "" : "s"}`
            : "Swarm options"
        }
        title="Zoom, recording, wall display, alerts and more"
        data-testid="swarm-options"
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">⋯</span>
        {badge}
      </button>
      {open ? (
        <div className="swarm-options-pop" role="dialog" aria-label="Swarm options">
          {props.view ? (
            <div className="swarm-options-view" role="group" aria-label="View">
              {props.view}
            </div>
          ) : null}
          {props.onRecord ? (
            <button
              type="button"
              className="swarm-options-item"
              data-testid="swarm-record"
              title="Save a 15 second clip of the swarm to share"
              onClick={act(props.onRecord)}
            >
              Record 15s clip
            </button>
          ) : null}
          {props.onWall ? (
            <button
              type="button"
              className="swarm-options-item"
              data-testid="swarm-wall"
              aria-pressed={false}
              title="Full screen with large type and no controls, cycling through the runs in flight. For a second screen."
              onClick={act(props.onWall)}
            >
              Wall display
            </button>
          ) : null}
          {props.settings ? (
            <>
              <button
                type="button"
                className="swarm-options-item"
                aria-expanded={alertsOpen}
                data-testid="swarm-alerts"
                title="Budgets, stalled runs, and a chime when a run needs you"
                onClick={() => setAlertsOpen((value) => !value)}
              >
                Alerts{badge}
              </button>
              {alertsOpen ? (
                <div className="swarm-options-alerts" role="group" aria-label="Swarm alerts">
                  <SwarmAlertsForm
                    settings={props.settings.value}
                    onChange={props.settings.onChange}
                  />
                </div>
              ) : null}
            </>
          ) : null}
          {props.onDismissAll ? (
            <button
              type="button"
              className="swarm-options-item"
              title={DISMISS_TITLE}
              onClick={act(props.onDismissAll)}
            >
              Dismiss waiting ({props.waiting})
            </button>
          ) : null}
          {props.onRestore && props.dismissed ? (
            <button
              type="button"
              className="swarm-options-item"
              data-testid="swarm-restore"
              onClick={act(props.onRestore)}
            >
              Restore dismissed ({props.dismissed})
            </button>
          ) : null}
          {props.onHide ? (
            <button
              type="button"
              className="swarm-options-item"
              aria-controls="dash-swarm-controls"
              data-testid="swarm-hide"
              onClick={act(props.onHide)}
            >
              Hide swarm
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RosterRow(props: {
  row: SwarmRun;
  hot: boolean;
  pinned: boolean;
  session?: AgentSession;
  alerts: SwarmAlert[];
  onHover: (key: string | null) => void;
  onOpen?: (target: SwarmTarget) => void;
  onPin: (key: string) => void;
  onDismiss?: (targets: SwarmTarget[]) => void;
  onSession?: (session: AgentSession) => void;
}) {
  const { row } = props;
  const live = isLive(row);
  const content = (
    <>
      <span className={`swarm-roster-dot phase-${row.phase} kind-${row.kind}`} aria-hidden="true" />
      <span className="swarm-roster-main">
        <span className="swarm-roster-head">
          <span className="swarm-roster-title">{row.title}</span>
          {runModelLabel(row) ? (
            <span className="swarm-roster-model" title={row.meta.join(" · ") || undefined}>
              · {runModelLabel(row)}
            </span>
          ) : null}
        </span>
        <span className="swarm-roster-meta">{statusText(row)}</span>
        {row.trail.length || row.progress ? (
          <span className="swarm-roster-extras" aria-hidden="true">
            {row.trail.map((bead) => (
              <i
                key={bead.id}
                className={`swarm-bead lane-${bead.lane}${bead.status === "failed" ? " is-failed" : ""}${bead.status === "open" ? " is-open" : ""}`}
              />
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
        <RowChips row={row} alerts={props.alerts} />
      </span>
      <span
        className="swarm-roster-time"
        title={row.phase === "needs-you" ? "Time waiting on you" : undefined}
      >
        {row.phase === "needs-you" ? (
          <Elapsed since={row.stats?.waitingSince ?? row.since} prefix="waiting " />
        ) : live ? (
          <Elapsed since={row.since} />
        ) : (
          RANGE_NAME[row.range]
        )}
      </span>
    </>
  );
  const shared = {
    className: `swarm-roster-row${props.hot ? " is-hot" : ""}${props.pinned ? " is-pinned" : ""}${
      props.alerts.some((a) => a.level === "danger") ? " has-alert" : ""
    }`,
    onMouseEnter: () => props.onHover(row.key),
    onMouseLeave: () => props.onHover(null),
    onFocus: () => props.onHover(row.key),
    onBlur: () => props.onHover(null),
  };
  // Row, its details button and its quick actions share one card, so Approve / Deny sit in
  // the card's footer rather than hanging below it.
  const actions = (
    <SwarmQuickActions
      row={row}
      session={props.session}
      compact
      alerting={props.alerts.length > 0}
      onSession={props.onSession}
      onOpen={props.onOpen}
      onPin={props.onPin}
    />
  );
  return (
    <div className={`swarm-roster-card phase-${row.phase}${props.pinned ? " is-pinned" : ""}`}>
      {row.target && props.onOpen ? (
        <button
          type="button"
          {...shared}
          aria-label={swarmLabel(row)}
          onClick={() => props.onOpen!(row.target!)}
        >
          {content}
        </button>
      ) : (
        <div {...shared}>{content}</div>
      )}
      <div className="swarm-roster-side">
        <button
          type="button"
          className="swarm-roster-pin"
          aria-pressed={props.pinned}
          aria-label={`Details: ${row.title}`}
          title="Show details"
          onClick={() => props.onPin(row.key)}
        >
          ⓘ
        </button>
        {row.phase === "needs-you" && row.target && props.onDismiss ? (
          <button
            type="button"
            className="swarm-roster-pin"
            aria-label={`Dismiss: ${row.title}`}
            title={DISMISS_TITLE}
            onClick={() => props.onDismiss!([row.target!])}
          >
            ×
          </button>
        ) : null}
      </div>
      {actions}
    </div>
  );
}

/** Chips that tick with a five-second clock, so the row only re-renders when its run changes. */
function RowChips(props: { row: SwarmRun; alerts: SwarmAlert[] }) {
  const now = useClock(5000);
  return <SwarmRunChips row={props.row} now={now} alerts={props.alerts} />;
}

/** Recording countdown, ticking on its own. */
function Countdown(props: { until: number }) {
  const now = useClock(1000);
  return <>{Math.max(0, Math.ceil((props.until - now) / 1000))}s</>;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/** How long the wall display holds each run's card. */
export const WALL_CYCLE_MS = 8000;

/**
 * Home's live swarm. Locus is the hive; every run in flight is a flock around it. Agents forage
 * close, reviews further out, jobs at the edge. A flock's behaviour is its state: tight and fast
 * while it uses tools, loose while it thinks, sweeping while it reviews, swarming the hive when it
 * needs you, scattered and still when it stalls, and flying home when it is done. Each tool call
 * sends a forager to the hive and back in the colour of the work. Subagents splinter off as small
 * satellite flocks. Runs sharing a folder fly side by side, and a red arc joins two editing the
 * same file. Finished runs leave a fading mark, and the timeline below keeps the last hour.
 *
 * Click a flock (or Tab to the sky, arrow keys, Enter) to pin its detail card; waiting runs can
 * be approved, answered or replied to there or in the roster, and live ones steered or stopped.
 * The roster beside it says the same in words and is the keyboard path to each run.
 */
export function AgentSwarm(props: {
  sessions: AgentSession[];
  waitingIds: Set<string | undefined>;
  slackActive?: SlackReviewActive[];
  runs?: AutomationRun[];
  /** Job runs waiting on you that were dismissed. */
  dismissedRunIds?: Set<string>;
  /** How many waiting runs are dismissed, for the restore action. */
  dismissedCount?: number;
  /** Hide waiting runs on this device without resolving them. */
  onDismiss?: (targets: SwarmTarget[]) => void;
  onRestoreDismissed?: () => void;
  automations?: Automation[];
  onOpen?: (target: SwarmTarget) => void;
  /** A chat changed by an action taken from the swarm (an approval or an answer). */
  onSessionUpdate?: (session: AgentSession) => void;
  agentWord?: string;
  /** Settings, for token prices. Without it the swarm shows tokens but no spend. */
  config?: LocusConfig | null;
  /**
   * Shown beside a dormant hive when nothing has run yet: the first-run call to action. Without
   * it a quiet swarm still shows the resting hive, with a note in place of the roster.
   */
  idle?: ReactNode;
}) {
  // Rows are rebuilt from data on every change, and on a five-second clock for anything timed
  // (slow calls, stalls, settling runs). Per-second labels tick on their own.
  const now = useClock(5000);
  const [hidden, setHidden] = useState(() => readSwarmHidden());
  const [filter, setFilter] = useState<SwarmFilter>("all");
  const [hot, setHot] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);

  /** "native": the browser's full screen; "overlay": the window, where that is refused. */
  const [full, setFull] = useState<"native" | "overlay" | null>(null);
  /** Wall display: full screen, no controls, the detail card cycling through live runs. */
  const [wall, setWall] = useState(false);
  const [alertSettings, setAlertSettings] = useState(() => readAlertSettings());
  const providers = props.config?.providers;
  const rates = useMemo(
    () =>
      providers
        ? (session: AgentSession) =>
            resolveUsageRates(
              providers.find((provider) => provider.id === session.providerId),
              session.model,
            )
        : undefined,
    [providers],
  );
  const all = useMemo(
    () =>
      buildSwarm({
        sessions: props.sessions,
        waitingIds: props.waitingIds,
        slackActive: props.slackActive,
        runs: props.runs,
        dismissedRunIds: props.dismissedRunIds,
        automations: props.automations,
        now,
        rates,
      }),
    [
      props.sessions,
      props.waitingIds,
      props.slackActive,
      props.runs,
      props.dismissedRunIds,
      props.automations,
      now,
      rates,
    ],
  );
  const messages = useMemo(() => swarmLinks(props.sessions, all, now), [props.sessions, all, now]);
  const sessionsById = useMemo(
    () => new Map(props.sessions.map((session) => [session.id, session])),
    [props.sessions],
  );
  const sessionOf = (row: SwarmRun) =>
    row.target?.type === "session" ? sessionsById.get(row.target.id) : undefined;
  const alertsByKey = useMemo(() => {
    const out = new Map<string, SwarmAlert[]>();
    for (const row of all) {
      const list = runAlerts(row, alertSettings, now);
      if (list.length) out.set(row.key, list);
    }
    return out;
  }, [all, alertSettings, now]);
  const budget = swarmBudget(all, alertSettings);
  const stalled = all.filter((row) => isStalled(row, alertSettings, now)).length;
  const activeAlerts = alertsByKey.size + (budget?.near ? 1 : 0);
  const history = useMemo(
    () =>
      swarmHistory({
        sessions: props.sessions,
        runs: props.runs,
        automations: props.automations,
        now,
        rates,
      }),
    [props.sessions, props.runs, props.automations, now, rates],
  );
  const hasRows = all.length > 0;
  // Nothing in flight: the hive rests with a few idle bees, but the swarm stays on Home.
  const dormant = !hasRows;
  const firstRun = dormant && Boolean(props.idle);
  // The first-run call to action never hides with the swarm.
  const collapsed = hidden && !firstRun;

  const ranges = new Set(all.map((row) => row.range));
  const shownFilter =
    filter !== "all" && !FILTERS.some((f) => f.id === filter && ranges.has(f.range!))
      ? "all"
      : filter;
  const [mode, setMode] = useState<SwarmView>("Hive");
  const [field, setField] = useState("");
  const [race, setRace] = useState("");
  const [fps, setFps] = useState(60);
  const [camera, setCamera] = useState({ x: 0, y: 0, zoom: 1 });
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const sessions = useMemo(
    () => props.sessions.filter((s) => !s.archived && s.status !== "draft"),
    [props.sessions],
  );
  const groups = new Map<string, AgentSession[]>();
  for (const s of sessions)
    if (s.compare && s.compare.role !== "parent") {
      const id = s.compare.groupId;
      groups.set(id, [...(groups.get(id) ?? []), s]);
    }
  const group = groups.has(race)
    ? race
    : [...groups.keys()].sort(
        (a, b) =>
          Number(groups.get(b)!.some((s) => s.status === "running")) -
          Number(groups.get(a)!.some((s) => s.status === "running")),
      )[0];
  const view = wall || collapsed || firstRun ? "Hive" : mode;
  const hive = view === "Hive";
  const mapView = view === "Network" || view === "Workspace" || view === "Focus";
  const hasCanvas = hive && !collapsed;
  const liveView = hive || mapView;
  const focus = view === "Focus" ? (all.find((r) => r.key === pinned)?.key ?? all[0]?.key) : null;
  const rows = useMemo(() => {
    const connected = focus ? neighbours(focus, all, messages) : null;
    return filterSwarm(all, shownFilter).filter((r) => {
      const session = r.target?.type === "session" ? sessionsById.get(r.target.id) : undefined;
      if (connected && !connected.has(r.key)) return false;
      if (!field || wall) return true;
      if (field === "attention")
        return (
          r.phase === "needs-you" ||
          alertsByKey.has(r.key) ||
          !!r.stats?.collisions?.length ||
          r.phase === "error"
        );
      return [
        r.workspace && "Folder · " + r.workspace,
        r.model && "Model · " + r.model,
        "Status · " + r.phase,
        session?.compare && "Race · " + session.compare.groupId,
      ].includes(field);
    });
  }, [all, shownFilter, field, wall, focus, messages, sessionsById, alertsByKey]);
  const options = new Set<string>();
  for (const r of all) {
    if (r.workspace) options.add("Folder · " + r.workspace);
    if (r.model) options.add("Model · " + r.model);
    options.add("Status · " + r.phase);
    const compare = sessionOf(r)?.compare;
    if (compare) options.add("Race · " + compare.groupId);
  }
  const priority = useCallback(
    (l: { from: string; to: string }) => Number(l.from === pinned || l.to === pinned),
    [pinned],
  );
  const links = useMemo(
    () => [...messages].sort((a, b) => priority(b) - priority(a)),
    [messages, priority],
  );
  function selectRow(r: SwarmRun) {
    setPinned(r.key);
    setField("");
    setFilter("all");
  }
  const cost = (s: AgentSession) => (s.usage ? estimateUsd(s.usage, rates?.(s)) : undefined);

  const ordered = useMemo(() => rosterOrder(rows), [rows]);
  const collisions = useMemo(
    () => collisionLinks(rows).sort((a, b) => priority(b) - priority(a)),
    [rows, priority],
  );
  const simRows = dormant ? DORMANT_ROWS : rows;
  const needsYou = all.filter((row) => row.phase === "needs-you").length;
  const live = all.filter(isLive).length - needsYou;
  const { onDismiss, onRestoreDismissed } = props;
  const dismissAll =
    onDismiss && needsYou
      ? () =>
          onDismiss(
            all.flatMap((row) => (row.phase === "needs-you" && row.target ? [row.target] : [])),
          )
      : undefined;
  const alertLevels = useMemo(() => {
    const out = new Map<string, "warn" | "danger">();
    for (const [key, list] of alertsByKey) out.set(key, list[0]!.level);
    return out;
  }, [alertsByKey]);

  // The wall display cycles its card through what is in flight, waiting runs first.
  const wallTick = useClock(WALL_CYCLE_MS, wall);
  const wallRows = ordered.filter((row) => isLive(row) || row.phase === "needs-you");
  const wallRow =
    wall && wallRows.length
      ? wallRows[Math.floor(wallTick / WALL_CYCLE_MS) % wallRows.length]
      : undefined;
  const pinnedRow = wall ? wallRow : rows.find((row) => row.key === (focus ?? pinned));
  // A pinned run that left the swarm closes its card.
  useEffect(() => {
    if (pinned && !all.some((row) => row.key === pinned)) setPinned(null);
  }, [all, pinned]);

  // Chime when another run starts waiting on you.
  const waitingKeys = useMemo(
    () => new Set(all.filter((r) => r.phase === "needs-you").map((r) => r.key)),
    [all],
  );
  const waitedRef = useRef(waitingKeys);
  useEffect(() => {
    if ([...waitingKeys].some((k) => !waitedRef.current.has(k)) && alertSettings.sound)
      playWaitingChime();
    waitedRef.current = waitingKeys;
  }, [waitingKeys, alertSettings.sound]);

  const sectionRef = useRef<HTMLElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef(false);
  fullRef.current = Boolean(full) && !collapsed;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { recording, record } = useSwarmRecording(canvasRef);
  const probeRef = useRef<HTMLSpanElement>(null);
  const simRef = useRef<SwarmSim | null>(null);
  const extra: DrawExtra = { camera, pinned: pinnedRow?.key ?? null, alerts: alertLevels };
  const drawRef = useRef({ fps, hot, live, rows: simRows, clip: false, links, collisions, extra });
  drawRef.current = {
    fps,
    hot,
    live,
    rows: simRows,
    clip: Boolean(recording),
    links,
    collisions,
    extra,
  };

  // Keep the flocks in step with the runs.
  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    syncSwarm(sim, simRows);
    linkSwarm(sim, links, collisions);
  }, [simRows, links, collisions]);

  // Canvas lifecycle: size, palette, and the animation loop.
  useEffect(() => {
    if (!hasCanvas) return;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const probe = probeRef.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !wrap || !probe || !ctx) return;
    const reduced = prefersReducedMotion();
    let palette = readPalette(probe);
    let size = { w: 0, h: 0 };
    const fit = () => {
      const w = Math.max(1, Math.round(wrap.clientWidth));
      // Full screen: the sky takes whatever height the layout gives it.
      const h = fullRef.current
        ? Math.max(200, Math.round(wrap.clientHeight))
        : Math.min(MAX_CANVAS_H, Math.round(w * 0.82));
      if (w === size.w && h === size.h) return;
      size = { w, h };
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.height = fullRef.current ? "" : `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!simRef.current) {
        simRef.current = createSwarm(w, h);
        syncSwarm(simRef.current, drawRef.current.rows, true);
        linkSwarm(simRef.current, drawRef.current.links, drawRef.current.collisions);
        // Let the flocks settle into shape before the first frame.
        for (let i = 0; i < 18; i++) stepSwarm(simRef.current, 1 / 30);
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
        simRef.current.links,
        drawRef.current.extra,
      );
    const resizer = typeof ResizeObserver === "function" ? new ResizeObserver(() => fit()) : null;
    resizer?.observe(wrap);

    if (reduced) {
      paint(false);
      const timer = window.setInterval(() => {
        if (document.hidden) return;
        palette = readPalette(probe);
        if (simRef.current) for (let i = 0; i < 12; i++) stepSwarm(simRef.current, 1 / 30);
        paint(false);
      }, 1000);
      return () => {
        resizer?.disconnect();
        window.clearInterval(timer);
        simRef.current = null;
      };
    }

    // Animate only while the sky is on screen: scrolled away (or a hidden tab), the loop stops
    // and the flocks hold still until it is back.
    let frame = 0;
    let running = false;
    let last = performance.now();
    let next = last;
    let sincePalette = 0;
    // Hover changes the highlights, never the frame budget.
    const tick = (at: number) => {
      if (at + 0.5 < next) {
        frame = requestAnimationFrame(tick);
        return;
      }
      next = nextSwarmFrame(next, at, drawRef.current.fps);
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
    const start = () => {
      if (running) return;
      running = true;
      last = performance.now();
      next = last;
      frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(frame);
    };
    let onScreen = true;
    const sync = () => (onScreen && !document.hidden ? start() : stop());
    const viewer =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            onScreen = entries.some((entry) => entry.isIntersecting);
            sync();
          })
        : null;
    viewer?.observe(wrap);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      stop();
      resizer?.disconnect();
      viewer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
      // A re-show starts a fresh sky.
      simRef.current = null;
    };
  }, [hasCanvas]);

  const pointAt = (event: MouseEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    if (!sim) return undefined;
    const rect = event.currentTarget.getBoundingClientRect();
    return hitFlock(
      sim,
      (event.clientX - rect.left - sim.width / 2 - camera.x) / camera.zoom,
      (event.clientY - rect.top - sim.height / 2 - camera.y) / camera.zoom,
    );
  };
  const togglePin = (key: string) => {
    if (view === "Focus" && key === focus) {
      setMode("Hive");
      setPinned(null);
    } else setPinned((value) => (value === key ? null : key));
  };

  /** Arrow keys walk the flocks in roster order, Enter pins one, Esc lets go. */
  const onSkyKey = (event: KeyboardEvent<HTMLCanvasElement>) => {
    if (dormant || !ordered.length) return;
    const index = ordered.findIndex((row) => row.key === hot);
    const go = (next: number) => {
      event.preventDefault();
      setHot(ordered[(next + ordered.length) % ordered.length]!.key);
    };
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        return go(index < 0 ? 0 : index + 1);
      case "ArrowLeft":
      case "ArrowUp":
        return go(index < 0 ? ordered.length - 1 : index - 1);
      case "Home":
        return go(0);
      case "End":
        return go(ordered.length - 1);
      case "Enter":
      case " ":
        if (hot) {
          event.preventDefault();
          togglePin(hot);
        }
        return;
      case "Escape":
        if (pinned || hot) {
          event.preventDefault();
          event.stopPropagation();
          if (pinned) setPinned(null);
          else setHot(null);
        }
        return;
    }
  };

  // Leaving full screen by Esc or the browser's own controls.
  useEffect(() => {
    if (!full) return;
    if (full === "native") {
      const sync = () => {
        if (document.fullscreenElement !== sectionRef.current) {
          setFull(null);
          setWall(false);
        }
      };
      document.addEventListener("fullscreenchange", sync);
      return () => document.removeEventListener("fullscreenchange", sync);
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        setFull(null);
        setWall(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);
  // Unmounting while in full screen (leaving Home) gives the screen back.
  useEffect(
    () => () => {
      if (sectionRef.current && document.fullscreenElement === sectionRef.current) {
        void document.exitFullscreen?.().catch(() => undefined);
      }
    },
    [],
  );

  const enterFull = () => {
    const section = sectionRef.current;
    if (section && typeof section.requestFullscreen === "function") {
      setFull("native");
      section.requestFullscreen().catch(() => setFull("overlay"));
    } else setFull("overlay");
  };
  const exitFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    setFull(null);
    setWall(false);
  };
  const toggleFull = () => (full ? exitFull() : enterFull());
  const toggleWall = () => {
    if (wall) {
      exitFull();
      return;
    }
    setWall(true);
    if (!full) enterFull();
  };

  const toggleHidden = () => {
    recording?.stop();
    setHidden((value) => {
      writeSwarmHidden(!value);
      return !value;
    });
  };
  const changeAlerts = (next: SwarmAlertSettings) => {
    setAlertSettings(next);
    writeAlertSettings(next);
  };
  const count = [
    live ? `${live} live` : "",
    needsYou ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const hotRow = rows.find((row) => row.key === hot);
  const viewControls = (
    <>
      <label className="swarm-options-field">
        <span>Animation</span>
        <select aria-label="Animation rate" value={fps} onChange={(e) => setFps(+e.target.value)}>
          {[30, 60].map((n) => (
            <option key={n} value={n}>
              {n} FPS
            </option>
          ))}
        </select>
      </label>
      <div className="swarm-options-field swarm-zoom" role="group" aria-label="Zoom">
        <span>Zoom</span>
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => setCamera({ ...camera, zoom: Math.max(0.5, camera.zoom - 0.25) })}
        >
          −
        </button>
        <button
          type="button"
          aria-label="Reset zoom and pan"
          onClick={() => setCamera({ zoom: 1, x: 0, y: 0 })}
        >
          {Math.round(camera.zoom * 100)}%
        </button>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => setCamera({ ...camera, zoom: Math.min(3, camera.zoom + 0.25) })}
        >
          +
        </button>
      </div>
    </>
  );
  const showWall = wall && fullRef.current;

  return (
    <section
      ref={sectionRef}
      className={`dash-panel agent-swarm${collapsed ? " is-collapsed" : ""}${dormant ? " is-dormant" : ""}${needsYou ? " has-waiting" : ""}${fullRef.current ? " is-full" : ""}${showWall ? " is-wall" : ""}`}
      data-view={view}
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
          {!collapsed && !showWall && liveView && view !== "Focus" && ranges.size > 1 ? (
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
          {recording && !showWall ? (
            <button
              type="button"
              className="btn small primary"
              data-testid="swarm-record"
              title="Stop recording and save the clip"
              onClick={() => recording.stop()}
            >
              Stop · <Countdown until={recording.until} />
            </button>
          ) : null}
          {showWall ? (
            <button
              type="button"
              className="btn small ghost"
              data-testid="swarm-wall"
              aria-pressed={true}
              title="Leave the wall display (Esc)"
              onClick={toggleWall}
            >
              Exit wall display
            </button>
          ) : null}
          {collapsed || showWall ? null : (
            <button
              type="button"
              className="btn small ghost"
              data-testid="swarm-fullscreen"
              aria-pressed={Boolean(full)}
              title={full ? "Exit full screen (Esc)" : "Show the swarm full screen"}
              onClick={toggleFull}
            >
              {full ? "Exit full screen" : "Full screen"}
            </button>
          )}
          {collapsed ? (
            <button
              type="button"
              className="btn small ghost"
              aria-expanded={false}
              aria-controls="dash-swarm-controls"
              onClick={toggleHidden}
            >
              Show
            </button>
          ) : null}
          {collapsed || showWall || firstRun ? null : (
            <SwarmOptions
              alerts={activeAlerts}
              settings={{ value: alertSettings, onChange: changeAlerts }}
              view={hive ? viewControls : undefined}
              onRecord={
                !dormant && hasCanvas && !recording && canRecordCanvas(canvasRef.current)
                  ? () => record()
                  : undefined
              }
              onWall={dormant ? undefined : toggleWall}
              waiting={needsYou}
              onDismissAll={dismissAll}
              dismissed={props.dismissedCount ?? 0}
              onRestore={onRestoreDismissed}
              onHide={full ? undefined : toggleHidden}
            />
          )}
        </div>
      </header>
      {fullRef.current && needsYou ? (
        <div className="swarm-banner">
          <p role="status" data-testid="swarm-banner">
            {needsYou === 1 ? "1 run needs you" : `${needsYou} runs need you`}
          </p>
          {dismissAll && !showWall ? (
            <button
              type="button"
              className="btn small ghost"
              data-testid="swarm-dismiss-all"
              title={DISMISS_TITLE}
              onClick={dismissAll}
            >
              {needsYou === 1 ? "Dismiss" : "Dismiss all"}
            </button>
          ) : null}
        </div>
      ) : null}
      {!firstRun && (
        <div className="swarm-console" hidden={collapsed || showWall} id="dash-swarm-controls">
          <SwarmViewTabs
            mode={mode}
            onPick={(v) => {
              if (v !== mode) recording?.stop();
              setHot(null);
              setMode(v);
              setCamera({ x: 0, y: 0, zoom: 1 });
              setField("");
              setFilter("all");
            }}
          />
          <div className="swarm-tools swarm-view-tools">
            <span>{VIEWS[view]}</span>
            {liveView && view !== "Focus" && !dormant && (
              <>
                {hive && (links.length > 12 || collisions.length > 12) && (
                  <button
                    onClick={() => {
                      recording?.stop();
                      setMode("Network");
                    }}
                  >
                    {links.length} links · {collisions.length} edit pairs
                  </button>
                )}
                <select
                  aria-label="Filter live runs"
                  value={field}
                  onChange={(e) => setField(e.target.value)}
                >
                  <option value="">All live rows</option>
                  <option value="attention">Needs attention</option>
                  {[...options].map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                  {field && field !== "attention" && !options.has(field) && (
                    <option>{field}</option>
                  )}
                </select>
              </>
            )}
          </div>
          <div className="swarm-inspector">
            {view === "Race" && (
              <>
                {group && (
                  <select
                    aria-label="Race group"
                    value={group ?? ""}
                    onChange={(e) => setRace(e.target.value)}
                  >
                    {[...groups].map(([id, list]) => (
                      <option key={id} value={id}>
                        {sessionDisplayName(
                          sessionsById.get(list[0]!.compare?.parentId ?? "") ?? list[0]!,
                        )}{" "}
                        · {id.slice(0, 6)}
                      </option>
                    ))}
                  </select>
                )}
                <SwarmRace
                  key={group}
                  members={groups.get(group ?? "") ?? []}
                  select={(id) => props.onOpen?.({ type: "session", id })}
                  cost={cost}
                />
              </>
            )}
            {!collapsed && (view === "Events" || view === "Timeline") && (
              <SwarmReplay
                key={view}
                sessions={sessions}
                replay={view === "Timeline"}
                onSelect={(id) => props.onOpen?.({ type: "session", id })}
              />
            )}
            <SwarmPlan sessions={sessions} cost={cost} visible={!collapsed && view === "Team"} />
            {mapView && dormant && <p>No live runs. Open Timeline to review earlier activity.</p>}
            {liveView &&
              view !== "Focus" &&
              !dormant &&
              (field || shownFilter !== "all") &&
              !rows.length && (
                <p>
                  No matching runs.{" "}
                  <button
                    onClick={() => {
                      setField("");
                      setFilter("all");
                    }}
                  >
                    Clear filter
                  </button>
                </p>
              )}
          </div>
        </div>
      )}
      {!hasCanvas ? null : (
        <SwarmStats
          rows={all}
          sessions={props.sessions}
          runs={props.runs}
          now={now}
          dormant={dormant}
          budget={budget}
          stalled={stalled}
        />
      )}
      {collapsed || !liveView || (mapView && dormant) ? null : (
        <div className="swarm-layout" id="dash-swarm-body">
          <div className="swarm-stage">
            {mapView ? (
              <div className="swarm-console swarm-map">
                {view === "Focus" && all.length > 0 && (
                  <select
                    aria-label="Follow run"
                    value={focus ?? ""}
                    onChange={(e) => setPinned(e.target.value)}
                  >
                    {all.map((r) => (
                      <option key={r.key} value={r.key}>
                        {r.title}
                      </option>
                    ))}
                  </select>
                )}
                {rows.length > 0 && (
                  <SwarmMap
                    rows={rows}
                    links={links}
                    select={selectRow}
                    workspace={view === "Workspace"}
                    sessionOf={sessionOf}
                  />
                )}
              </div>
            ) : (
              <>
                <div className="swarm-sky" ref={wrapRef}>
                  <canvas
                    ref={canvasRef}
                    className={hotRow ? "is-pointing" : undefined}
                    role="application"
                    aria-roledescription="swarm"
                    tabIndex={dormant ? -1 : 0}
                    aria-label={
                      firstRun
                        ? "The Locus hive, waiting for its first run."
                        : dormant
                          ? "The Locus hive, resting. Nothing is running right now."
                          : `Live swarm: ${live} ${props.agentWord ?? "agents"} and runs working around the Locus hive${
                              needsYou ? `, ${needsYou} waiting for you` : ""
                            }. Arrow keys move between them, Enter shows details. The list beside it describes each one.`
                    }
                    onKeyDown={onSkyKey}
                    onBlur={() => setHot(null)}
                    onPointerDown={(e) => {
                      if (e.button === 0) {
                        drag.current = {
                          x: e.clientX - camera.x,
                          y: e.clientY - camera.y,
                          moved: false,
                        };
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                      }
                    }}
                    onPointerCancel={() => {
                      drag.current = null;
                    }}
                    onPointerMove={(e) => {
                      const d = drag.current;
                      if (d && e.buttons === 1) {
                        const x = e.clientX - d.x,
                          y = e.clientY - d.y;
                        if (d.moved || Math.hypot(x - camera.x, y - camera.y) > 4) {
                          d.moved = true;
                          setCamera({ ...camera, x, y });
                        }
                      } else setHot(pointAt(e)?.key ?? null);
                    }}
                    onPointerLeave={() => setHot(null)}
                    onClick={(event) => {
                      if (drag.current?.moved) {
                        drag.current = null;
                        return;
                      }
                      const flock = pointAt(event);
                      if (flock && flock.run.title) togglePin(flock.key);
                      else setPinned(null);
                    }}
                    onDoubleClick={(event) => {
                      const target = pointAt(event)?.run.target;
                      if (target) props.onOpen?.(target);
                    }}
                  />
                  <span ref={probeRef} className="swarm-probe" aria-hidden="true" />
                  {hotRow ? (
                    <p className="swarm-tip" role="status">
                      <strong>{hotRow.title}</strong>
                      {runModelLabel(hotRow) ? ` · ${runModelLabel(hotRow)}` : ""} ·{" "}
                      {statusText(hotRow)}
                      {alertsByKey.get(hotRow.key)?.[0]
                        ? ` · ${alertsByKey.get(hotRow.key)![0]!.text}`
                        : ""}
                    </p>
                  ) : null}
                </div>
                {showWall ? null : (
                  <SwarmTimeline
                    entries={history}
                    sessions={props.sessions}
                    now={now}
                    onOpen={props.onOpen}
                  />
                )}
                <ul className="swarm-legend" aria-label="Forager colours">
                  {LANES.map((lane) => (
                    <li key={lane}>
                      <i className={`swarm-bead lane-${lane}`} aria-hidden="true" />
                      {LANE_LABEL[lane]}
                    </li>
                  ))}
                </ul>
              </>
            )}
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
            <div className="swarm-side">
              {pinnedRow ? (
                <SwarmDetailCard
                  key={pinnedRow.key}
                  row={pinnedRow}
                  session={sessionOf(pinnedRow)}
                  alerts={alertsByKey.get(pinnedRow.key) ?? []}
                  passive={showWall}
                  onClose={() => {
                    setPinned(null);
                    if (view === "Focus") setMode("Hive");
                  }}
                  onOpen={props.onOpen}
                  onSession={props.onSessionUpdate}
                />
              ) : null}
              {showWall ? null : (
                <SwarmRoster
                  rows={ordered}
                  render={(row) => (
                    <RosterRow
                      key={row.key}
                      row={row}
                      hot={hot === row.key}
                      pinned={pinned === row.key}
                      session={sessionOf(row)}
                      alerts={alertsByKey.get(row.key) ?? []}
                      onHover={setHot}
                      onOpen={props.onOpen}
                      onPin={togglePin}
                      onDismiss={onDismiss}
                      onSession={props.onSessionUpdate}
                    />
                  )}
                />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
