import {
  GAME_EXTRA_FEEL_DEFAULTS,
  GAME_GDD_PATH,
  GAME_RECIPES,
  GAME_SAMPLE_NOTES,
  briefGameGenre,
  createMomentPin,
  extraFeelKeysForRecipe,
  formatRunStats,
  gameReleaseChecklist,
  withMoment,
  type AgentSession,
  type GameControlSupport,
  type GameFiles,
  type GameMomentPin,
  type GameReleaseCheck,
  type GameReleasePlaytest,
  type GameStudioState,
} from "@locus/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { actionError } from "@/lib/actionError";
import { api } from "@/lib/api";
import { Select } from "@/components/layout/Select";
import { GameBuilds } from "./GameBuilds";
import { GameContentDesk } from "./GameContentDesk";
import { GameKeyMap } from "./GameKeyMap";
import { GameReleaseList } from "./GameReleaseList";
import { requestGameStats, requestGameTargets, sampleSeeds } from "./sampleSeeds";

const TABS = [
  { id: "moments", label: "Moments" },
  { id: "builds", label: "Builds" },
  { id: "balance", label: "Balance" },
  { id: "content", label: "Content" },
  { id: "controls", label: "Controls" },
  { id: "release", label: "Release" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export function GameStudioPanel(props: {
  session: AgentSession;
  html?: string | null;
  /** The game's files between turns. Undefined until they are read. */
  files?: GameFiles;
  support?: GameControlSupport;
  seed: number;
  tape: string[];
  stats?: { score?: number; deaths?: number; time?: number };
  studio: GameStudioState;
  onStudio: (next: GameStudioState) => void;
  postGame: (data: Record<string, unknown>) => void;
  onReplay: (tape: string[], seed: number) => void;
  onFixMoment: (pin: GameMomentPin) => void;
  onStart: (kind: "room" | "wave" | "card", id: string) => void;
  onContentSaved: () => void;
  onPinBuild: (name: string) => Promise<string | undefined>;
  onPlayBuild: (id: string) => Promise<void>;
  onPlaySeed: (seed: number) => void;
  onSplit: () => Promise<void>;
  onRenameBuild: (id: string, name: string) => Promise<boolean>;
  onDeleteBuild: (id: string) => Promise<boolean>;
  playtest?: GameReleasePlaytest;
  playtesting: boolean;
  onPlaytest: () => void;
  /** A request is already on its way to the agent. */
  sending: boolean;
  onFixRelease: (row: GameReleaseCheck) => void;
}) {
  const [tab, setTab] = useState<Tab>("moments");
  const [momentNote, setMomentNote] = useState("");
  const [sampling, setSampling] = useState<string | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [gdd, setGdd] = useState("");
  const [busy, setBusy] = useState("");
  const stopSampling = useRef(false);
  /* Sampling takes a while; save onto whatever was pinned meanwhile. */
  const studioRef = useRef(props.studio);
  studioRef.current = props.studio;

  useEffect(() => {
    let cancelled = false;
    void api
      .workspaceFile(props.session.id, GAME_GDD_PATH)
      .catch(() => undefined)
      .then((file) => {
        if (!cancelled) setGdd(file?.content ?? "");
      });
    return () => {
      cancelled = true;
    };
  }, [props.session.id, props.files]);

  useEffect(() => {
    stopSampling.current = false;
    return () => {
      stopSampling.current = true;
    };
  }, [props.session.id]);

  function save(next: GameStudioState) {
    props.onStudio(next);
  }

  function pinMoment() {
    const pin = createMomentPin({
      seed: props.seed,
      time: props.stats?.time,
      score: props.stats?.score,
      deaths: props.stats?.deaths,
      tape: props.tape,
      note: momentNote,
    });
    save(withMoment(props.studio, pin));
    setMomentNote("");
  }

  function saveGhost() {
    if (!props.tape.length) return;
    save({
      ...props.studio,
      ghost: { seed: props.seed, tape: props.tape, savedAt: new Date().toISOString() },
    });
  }

  async function sampleCurve() {
    setSampleError(null);
    setSampling("Sampling…");
    stopSampling.current = false;
    try {
      const curve = await sampleSeeds(
        {
          post: props.postGame,
          stats: () => requestGameStats(props.postGame),
          targets: () => requestGameTargets(props.postGame),
          wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
          now: () => performance.now(),
          stopped: () => stopSampling.current,
        },
        briefGameGenre(props.session, gdd),
        (done, total) => setSampling(`Playing seed ${done + 1} of ${total}…`),
      );
      if (curve.length) save({ ...studioRef.current, curve });
    } catch (err) {
      setSampleError(actionError(err, "Could not sample the seeds"));
    } finally {
      props.postGame({ type: "locus-game-seed", seed: props.seed });
      props.postGame({ type: "locus-game-reset" });
      setSampling(null);
    }
  }

  const checks = gameReleaseChecklist({
    html: props.files ? Object.values(props.files).join("\n") : props.html,
    gdd,
    playtest: props.playtest,
  });
  const missing = checks.filter((row) => !row.ok && !row.pending).length;
  const extras = extraFeelKeysForRecipe(props.studio.recipeId).filter(
    (key) => !props.support || props.support.extraFeel.includes(key),
  );

  /* Every tab stays mounted, so unsaved content edits survive a look at another one. */
  function panel(id: Tab, body: ReactNode) {
    return (
      <div
        className="game-studio-tab"
        role="tabpanel"
        id={`game-studio-${id}`}
        aria-labelledby={`game-studio-tab-${id}`}
        hidden={tab !== id}
      >
        {body}
      </div>
    );
  }

  return (
    <div className="game-studio" role="region" aria-label="Game studio">
      <div className="docker-tabs" role="tablist" aria-label="Studio sections">
        {TABS.map((row, index) => (
          <button
            key={row.id}
            type="button"
            role="tab"
            id={`game-studio-tab-${row.id}`}
            aria-controls={`game-studio-${row.id}`}
            aria-selected={tab === row.id}
            tabIndex={tab === row.id ? 0 : -1}
            className={tab === row.id ? "active" : ""}
            onClick={() => setTab(row.id)}
            onKeyDown={(event) => {
              const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
              if (!step) return;
              event.preventDefault();
              const next = TABS[(index + step + TABS.length) % TABS.length]!;
              setTab(next.id);
              document.getElementById(`game-studio-tab-${next.id}`)?.focus();
            }}
          >
            {row.label}
            {row.id === "release" && missing ? ` (${missing})` : ""}
          </button>
        ))}
      </div>

      {panel(
        "moments",
        <>
          <div className="control-cluster" role="group" aria-label="Moment">
            <input
              aria-label="Moment note"
              value={momentNote}
              placeholder="What happened"
              onChange={(event) => setMomentNote(event.target.value)}
            />
            <button type="button" className="btn small" onClick={pinMoment}>
              Pin moment
            </button>
            <button
              type="button"
              className="btn small ghost"
              disabled={!props.tape.length}
              onClick={saveGhost}
            >
              Save ghost
            </button>
            <button
              type="button"
              className="btn small ghost"
              disabled={!props.studio.ghost?.tape.length}
              onClick={() =>
                props.postGame({
                  type: "locus-game-ghost",
                  tape: props.studio.ghost?.tape ?? [],
                  seed: props.studio.ghost?.seed,
                  reset: true,
                })
              }
            >
              Play ghost
            </button>
            {props.support?.stepBack ? (
              <button
                type="button"
                className="btn small ghost"
                onClick={() => props.postGame({ type: "locus-game-step", dir: -1 })}
              >
                Step back
              </button>
            ) : null}
            <button
              type="button"
              className="btn small ghost"
              onClick={() => props.postGame({ type: "locus-game-step", dir: 1 })}
            >
              Step
            </button>
          </div>
          {props.studio.moments.length ? (
            <ul className="game-moments" aria-label="Pinned moments">
              {[...props.studio.moments].reverse().map((pin) => (
                <li key={pin.id}>
                  <span>
                    {pin.note || "Moment"}{" "}
                    <span className="meta">
                      seed {pin.seed} · {formatRunStats(pin)}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={!pin.tape.length}
                    onClick={() => props.onReplay(pin.tape, pin.seed)}
                  >
                    Replay
                  </button>
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => props.onFixMoment(pin)}
                  >
                    Fix this
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>,
      )}

      {panel(
        "builds",
        <GameBuilds
          session={props.session}
          ready={Boolean(props.html?.trim())}
          activeId={props.studio.activeBuildId}
          onPin={async (name) => {
            const id = await props.onPinBuild(name);
            if (id) save({ ...studioRef.current, activeBuildId: id });
          }}
          onPlay={async (id) => {
            await props.onPlayBuild(id);
            save({ ...studioRef.current, activeBuildId: id });
          }}
          onRename={async (id, name) => {
            await props.onRenameBuild(id, name);
          }}
          onDelete={async (id) => {
            const gone = await props.onDeleteBuild(id);
            if (gone && studioRef.current.activeBuildId === id) {
              save({ ...studioRef.current, activeBuildId: undefined });
            }
          }}
        />,
      )}

      {panel(
        "balance",
        <>
          <div className="control-cluster" role="group" aria-label="Seed curve">
            <button
              type="button"
              className="btn small"
              disabled={Boolean(sampling)}
              title="A simple bot plays five seeds for up to 8 seconds each"
              onClick={() => void sampleCurve()}
            >
              {sampling ?? "Sample seeds"}
            </button>
            {sampling ? (
              <button
                type="button"
                className="btn small ghost"
                onClick={() => {
                  stopSampling.current = true;
                }}
              >
                Stop
              </button>
            ) : null}
            {props.studio.curve.map((row) => (
              <button
                key={row.seed}
                type="button"
                className="btn small ghost"
                title={GAME_SAMPLE_NOTES[row.verdict]}
                onClick={() => props.onPlaySeed(row.seed)}
              >
                {row.seed} {row.verdict.replaceAll("-", " ")}
              </button>
            ))}
            {sampleError ? <span role="alert">{sampleError}</span> : null}
          </div>
          <div className="control-cluster" role="group" aria-label="Recipe feel">
            <label>
              Feel set
              <Select
                compact
                ariaLabel="Feel set"
                value={props.studio.recipeId ?? ""}
                options={[
                  { value: "", label: "All knobs" },
                  ...GAME_RECIPES.map((recipe) => ({
                    value: recipe.id,
                    label: recipe.title,
                  })),
                ]}
                onChange={(value) => save({ ...props.studio, recipeId: value || undefined })}
              />
            </label>
            {extras.map((key) => {
              const bounds = GAME_EXTRA_FEEL_DEFAULTS[key];
              const value = props.studio.extraFeel[key] ?? bounds.value;
              return (
                <label key={key}>
                  {key} {value}
                  <input
                    type="range"
                    min={bounds.min}
                    max={bounds.max}
                    value={value}
                    aria-label={key}
                    onChange={(event) => {
                      const n = Number(event.target.value);
                      const extraFeel = { ...props.studio.extraFeel, [key]: n };
                      save({ ...props.studio, extraFeel });
                      props.postGame({ type: "locus-game-recipe-feel", feel: { [key]: n } });
                    }}
                  />
                </label>
              );
            })}
          </div>
        </>,
      )}

      {panel(
        "content",
        props.support && !props.support.content.length ? (
          <p className="meta">This game does not load rooms, waves or cards from a file.</p>
        ) : (
          <GameContentDesk
            key={props.session.id}
            sessionId={props.session.id}
            files={props.files}
            support={props.support}
            onStart={props.onStart}
            onSaved={props.onContentSaved}
          />
        ),
      )}

      {panel(
        "controls",
        <>
          <GameKeyMap
            map={props.studio.inputMap}
            onChange={(inputMap) => {
              save({ ...props.studio, inputMap });
              props.postGame({ type: "locus-game-remap", map: inputMap });
            }}
          />
          <button
            type="button"
            className={`btn small ghost ${props.studio.hudLarge ? "on" : ""}`}
            aria-pressed={props.studio.hudLarge}
            onClick={() => {
              const hudLarge = !props.studio.hudLarge;
              save({ ...props.studio, hudLarge });
              props.postGame({ type: "locus-game-hud", large: hudLarge });
            }}
          >
            Large HUD
          </button>
        </>,
      )}

      {panel(
        "release",
        <>
          <GameReleaseList
            checks={checks}
            sending={props.sending}
            playtesting={props.playtesting}
            onPlaytest={props.onPlaytest}
            onFix={props.onFixRelease}
          />
          <button
            type="button"
            className="btn small ghost"
            disabled={!props.html?.trim() || busy === "split"}
            onClick={() => {
              setBusy("split");
              void props.onSplit().finally(() => setBusy(""));
            }}
          >
            {busy === "split" ? "Splitting…" : "Split live game"}
          </button>
        </>,
      )}
    </div>
  );
}
