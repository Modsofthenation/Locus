import {
  GAME_BALANCE_RUNS,
  GAME_LAST_RUN_PATH,
  GAME_RECORD_MS,
  briefGameGenre,
  formatGameLastRun,
  gameFilesKey,
  genreAwarePlaytestSteps,
  parseGameLastRun,
  parsePlaytestStats,
  playtestLooksPlayable,
  type AgentSession,
  type GameFiles,
  type GameReleasePlaytest,
} from "@locus/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { actionError } from "@/lib/actionError";
import { api } from "@/lib/api";

export type GameLastRunState = NonNullable<ReturnType<typeof parseGameLastRun>>;
type Evidence = { report: string; at: string; build?: string };

/** The keys an automated playtest pressed, for a report that matches its own inputs. */
function botKeys(steps: string[]): string[] {
  return steps.flatMap((step) => step.match(/^(?:press|key)\s+(\S+)/i)?.[1] ?? []);
}

/** Bot runs of the game: one playtest, a few seeds for balance, or a screen recording. */
export function useGamePlaytest(input: {
  session: AgentSession | undefined;
  html: string | null | undefined;
  /** The game's files between turns, to tell whether a playtest is still about this version. */
  files: GameFiles | undefined;
  viewport: "desktop" | "phone" | "landscape";
  onShot: (sessionId: string, image: string) => void;
  onError: (message: string) => void;
}) {
  const { session, html, files, viewport } = input;
  const sessionId = session?.id;
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<GameLastRunState>();
  const [evidence, setEvidence] = useState<Evidence>();
  const current = useRef(sessionId);
  current.current = sessionId;
  const recordWait = useRef<number | undefined>(undefined);

  useEffect(() => {
    setRunning(false);
    setRecording(false);
    setReport(null);
    setShot(null);
    setLastRun(undefined);
    setEvidence(undefined);
    return () => window.clearTimeout(recordWait.current);
  }, [sessionId]);

  /** Take a run read back from disk or sent as a fix. */
  const remember = useCallback((run: GameLastRunState) => {
    setLastRun(run);
    if (run.source === "bot" && run.playtest) {
      setEvidence({ report: run.playtest, at: run.at, build: run.build });
    }
  }, []);

  const steps = () => genreAwarePlaytestSteps(html ?? "", briefGameGenre(session ?? {}));

  async function keep(id: string, run: GameLastRunState) {
    remember(run);
    await api
      .saveWorkspaceFile(id, GAME_LAST_RUN_PATH, formatGameLastRun(run))
      .catch(() => undefined);
  }

  function botRun(played: string[], seed: number, text: string): GameLastRunState {
    return {
      at: new Date().toISOString(),
      seed,
      ...parsePlaytestStats(text),
      source: "bot",
      keys: botKeys(played),
      tape: botKeys(played),
      playtest: text,
      playable: playtestLooksPlayable(text),
      build: files ? gameFilesKey(files) : undefined,
    };
  }

  function showShot(id: string, image: string) {
    setShot(image);
    input.onShot(id, image);
  }

  async function run() {
    if (!sessionId || running) return;
    const id = sessionId;
    const live = () => current.current === id;
    const played = steps();
    setRunning(true);
    setReport(null);
    try {
      await api.execTool(id, "preview", {}).catch(() => undefined);
      if (!live()) return;
      const result = await api.execTool(id, "playwright", {
        steps: played,
        screenshot: true,
        viewport,
      });
      if (!live()) return;
      const text = result.output ?? "Playtest finished";
      setReport(text);
      if (result.screenshotBase64) showShot(id, result.screenshotBase64);
      await keep(id, botRun(played, session?.designTune?.seed ?? 0, text));
    } catch (err) {
      if (live()) setReport(err instanceof Error ? err.message : "Playtest failed");
    } finally {
      if (live()) setRunning(false);
    }
  }

  /** Play a few seeds in a row, so a balance change is based on more than one run. */
  async function balance(post: (payload: Record<string, unknown>) => void) {
    if (!sessionId) return [];
    const id = sessionId;
    const base = session?.designTune?.seed ?? 0;
    const played = steps();
    const runs: GameLastRunState[] = [];
    for (let i = 0; i < GAME_BALANCE_RUNS; i++) {
      const seed = base + i;
      post({ type: "locus-game-seed", seed });
      const result = await api
        .execTool(id, "playwright", {
          steps: [`seed ${seed}`, ...played],
          screenshot: i === 0,
          viewport,
        })
        .catch(() => undefined);
      if (current.current !== id) return runs;
      if (result?.screenshotBase64) showShot(id, result.screenshotBase64);
      runs.push(botRun(played, seed, result?.output ?? ""));
    }
    const last = runs.at(-1);
    if (last) await keep(id, last);
    return runs;
  }

  async function record() {
    if (!sessionId || recording) return;
    const id = sessionId;
    const live = () => current.current === id;
    setRecording(true);
    try {
      await api.execTool(id, "preview", {}).catch(() => undefined);
      if (!live()) return;
      await api.execTool(id, "record_screen", { mode: "START_RECORDING" }).catch(() => undefined);
      if (!live()) return;
      const started = Date.now();
      await api.execTool(id, "playwright", {
        steps: [...steps(), "wait body"],
        screenshot: true,
        viewport: viewport === "landscape" ? "landscape" : "desktop",
      });
      if (!live()) return;
      await new Promise<void>((resolve) => {
        recordWait.current = window.setTimeout(
          resolve,
          Math.max(0, GAME_RECORD_MS - (Date.now() - started)),
        );
      });
      if (!live()) return;
      await api
        .execTool(id, "record_screen", {
          mode: "SAVE_RECORDING",
          save_as_filename: "playtest",
        })
        .catch(() => undefined);
    } catch (err) {
      if (live()) input.onError(actionError(err, "Could not record play"));
    } finally {
      if (live()) setRecording(false);
    }
  }

  const build = useMemo(() => (files ? gameFilesKey(files) : undefined), [files]);
  const release: GameReleasePlaytest | undefined = evidence && {
    report: evidence.report,
    at: evidence.at,
    stale: Boolean(build && evidence.build !== build),
  };

  return {
    running,
    recording,
    report,
    shot,
    lastRun,
    release,
    remember,
    run,
    balance,
    record,
    dismiss: () => setReport(null),
  };
}
