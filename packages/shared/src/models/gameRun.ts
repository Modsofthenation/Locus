import {
  GAME_FEEL_KEYS,
  GAME_LAST_RUN_PATH,
  gameTapeRows,
  readableTapeEvent,
  tapeEventCode,
  stripHostStudioChrome,
  type GameFeelKey,
  type GameLastRun,
} from "./gameCanvas.js";
import { GAME_CONTENT_FILES, type GameContentKind } from "./gameContent.js";
import { parseGameRuntimeReport, type GameRunStats } from "./gameReview.js";
import { GAME_EXTRA_FEEL_KEYS, type GameExtraFeelKey } from "./gameStudio.js";

/** A run as it was played: enough to replay it and to explain what went wrong. */
export type GameRun = {
  seed: number;
  tape: string[];
  stats?: GameRunStats;
  errors: string[];
  shot?: string;
};

function finite(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Stats a game posts from inside the canvas. Untrusted, so only numbers get through. */
export function parseGameStats(value: unknown): (GameRunStats & { fps?: number }) | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  return {
    score: finite(row.score),
    deaths: finite(row.deaths),
    time: finite(row.time),
    fps: finite(row.fps),
  };
}

function strings(value: unknown, cap: number, length: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    .slice(0, cap)
    .map((item) => item.trim().slice(0, length));
}

export function parseGameErrors(value: unknown): string[] {
  return strings(value, 10, 300);
}

/** Read a `locus-game-captured` or `locus-game-tape` message from the canvas. */
export function parseGameRun(value: unknown): GameRun | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const shot = typeof row.shot === "string" ? row.shot : "";
  return {
    seed: Math.max(0, Math.round(finite(row.seed) ?? 0)),
    tape: gameTapeRows(row.tape),
    stats: parseGameStats(row.stats),
    errors: parseGameErrors(row.errors),
    shot: shot && /^[A-Za-z0-9+/]+=*$/.test(shot) ? shot : undefined,
  };
}

export function formatRunStats(stats?: GameRunStats): string {
  if (!stats) return "no stats";
  const parts: string[] = [];
  if (stats.score != null) parts.push(`score ${stats.score}`);
  if (stats.deaths != null) parts.push(`deaths ${stats.deaths}`);
  if (stats.time != null) parts.push(`${Math.round(stats.time * 10) / 10}s`);
  return parts.join(" · ") || "no stats";
}

const PROMPT_TAPE = 60;

export function fixFromRunPrompt(input: {
  run: GameRun;
  note?: string;
  feel: Record<GameFeelKey, number>;
}): string {
  const { run, feel } = input;
  const note = input.note?.trim();
  const tape = run.tape.slice(-PROMPT_TAPE);
  const skipped = run.tape.length - tape.length;
  return [
    "Fix from my run. I just played this myself. The stats, inputs, errors and any attached shot are all from that one run.",
    note ? `What felt wrong: ${note}` : "I did not say what felt wrong. Work it out from the run.",
    `Run: seed ${run.seed}, ${formatRunStats(run.stats)}.`,
    `Inputs${skipped > 0 ? ` (last ${tape.length}; ${skipped} earlier ones are in the file)` : ""}, as code@ms+hold from the start of the run: ${tape.map(readableTapeEvent).join(" ") || "none"}. Pointer:x,y is a tap at that fraction of the page, and Drag:x,y>x,y is a drag between two such points.`,
    run.errors.length ? `Errors it threw:\n${run.errors.map((row) => `- ${row}`).join("\n")}` : "",
    run.shot ? "The attached shot is the moment I stopped." : "",
    `Feel: gravity ${feel.gravity}, jump ${feel.jump}, fire ${feel.fire}, shake ${feel.shake}, hit-stop ${feel["hit-stop"]}.`,
    `The full run is in ${GAME_LAST_RUN_PATH}. Read GAME.md, patch the smallest thing that fixes this, and keep the rest of the loop as it is.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function lastRunFromPlay(run: GameRun, note?: string): GameLastRun {
  return {
    at: new Date().toISOString(),
    source: "player",
    seed: run.seed,
    ...run.stats,
    keys: run.tape.slice(-8).map(tapeEventCode),
    tape: run.tape,
    note: note?.trim() || undefined,
    errors: run.errors.length ? run.errors : undefined,
  };
}

/** What the current game reacts to, so the app only offers controls that do something. */
export type GameControlSupport = {
  feel: GameFeelKey[];
  extraFeel: GameExtraFeelKey[];
  content: GameContentKind[];
  /** Can start in a named room, wave or card. */
  start: boolean;
  stepBack: boolean;
};

export function gameControlSupport(source: string): GameControlSupport {
  const text = stripHostStudioChrome(source);
  // `"--" + key`: the names are built at run time, so assume every knob is wired.
  const dynamic = /["'`]--["'`]\s*\+|`--\$\{/.test(text);
  const reads = (key: string) =>
    dynamic ||
    new RegExp(`(?:var\\(\\s*|["'\`])--${key}(?![\\w-])`).test(text) ||
    new RegExp(`data-tune\\s*=\\s*["'][^"']*\\b${key}\\s*:`, "i").test(text);
  return {
    feel: GAME_FEEL_KEYS.filter(reads),
    extraFeel: GAME_EXTRA_FEEL_KEYS.filter(reads),
    content: (Object.keys(GAME_CONTENT_FILES) as GameContentKind[]).filter((kind) =>
      text.includes(GAME_CONTENT_FILES[kind]),
    ),
    start: /locus-game-start|__locusStart/.test(text),
    stepBack: text.includes("locus-frame-step"),
  };
}

export function wireFeelPrompt(keys: string[]): string {
  return `Wire these feel knobs into the game: ${keys.join(", ")}. Read each one from its CSS var (${keys.map((key) => `--${key}`).join(", ")}) every frame, so moving a slider changes the running game without a restart. Do not change how the game feels at the current values.`;
}

// --- before / after ------------------------------------------------------------------------

/** Workspace files that make up one version of a game, by relative path. */
export type GameFiles = Record<string, string>;

/** Paths whose content differs, including files only one side has. */
export function changedGameFiles(before: GameFiles, after: GameFiles): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (path) => (before[path] ?? "").trim() !== (after[path] ?? "").trim(),
  );
}

/**
 * One version of the game as a single page: local scripts inlined and content JSON served from
 * the snapshot. Undefined when the page needs modules, which cannot run outside the workspace.
 */
export function freezeGame(files: GameFiles): string | undefined {
  const html = files["index.html"];
  if (!html?.trim()) return undefined;
  if (/<script\b[^>]*\btype\s*=\s*["']?(?:module|importmap)\b/i.test(html)) return undefined;
  const deferred: string[] = [];
  let missing = false;
  let out = html.replace(
    /<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (_tag, before: string, src: string, after: string) => {
      const rel = src
        .trim()
        .replace(/^\.?\//, "")
        .split(/[?#]/)[0]!;
      const body = files[rel];
      if (body == null) {
        missing = true;
        return "";
      }
      const tag = `<script>\n${body.replace(/<\/script/gi, "<\\/script")}\n</script>`;
      if (!/\b(?:defer|async)\b/i.test(`${before}${after}`)) return tag;
      deferred.push(tag);
      return "";
    },
  );
  if (missing) return undefined;
  if (deferred.length) {
    const tail = deferred.join("\n");
    out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, () => `${tail}</body>`) : out + tail;
  }
  const data = Object.fromEntries(
    Object.values(GAME_CONTENT_FILES).flatMap((path) =>
      files[path] == null ? [] : [[path, files[path]]],
    ),
  );
  const shim = `<script data-locus-game-files>
(function(){
  var files = ${JSON.stringify(data).replace(/</g, "\\u003c")};
  var real = window.fetch;
  window.fetch = function(input, init){
    var name = String(input && input.url || input).split(/[?#]/)[0].split("/").pop();
    if (Object.prototype.hasOwnProperty.call(files, name)) {
      return Promise.resolve(new Response(files[name], { headers: { "content-type": "application/json" } }));
    }
    return real.call(window, input, init);
  };
})();
</script>`;
  for (const tag of [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i]) {
    if (tag.test(out)) return out.replace(tag, (open) => `${open}${shim}`);
  }
  return `${shim}${out}`;
}

/** Short key that changes with any script or content file. Not for security. */
export function gameFilesKey(files: GameFiles): string {
  let hash = 0x811c9dc5;
  for (const name of Object.keys(files).sort()) {
    const text = `${name}\n${files[name]}\n`;
    for (let i = 0; i < text.length; i++) {
      hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    }
  }
  return (hash >>> 0).toString(36);
}

// --- playtest summary ----------------------------------------------------------------------

export type PlaytestSummary = {
  ok: boolean;
  headline: string;
  points: string[];
  /** No browser played the game, so this says nothing about it. */
  notRun?: boolean;
};

/** The playtest report in a line and a few reasons. The full text stays available beside it. */
export function summarizePlaytest(report: string): PlaytestSummary {
  const text = report.trim();
  const runtime = parseGameRuntimeReport(text);
  const failed = [...text.matchAll(/^fail\s{2,}(.+)$/gm)].map((row) => row[1]!.trim());
  if (!runtime) {
    const passed = /^ok\b/m.test(text) && !failed.length;
    return {
      ok: passed,
      headline: passed ? "Playtest passed" : "Playtest could not finish",
      points: passed ? [] : failed.length ? failed.slice(0, 4) : [text.split("\n")[0] ?? ""],
    };
  }
  if (!runtime.live) {
    return {
      ok: false,
      notRun: true,
      headline: "Playtest did not run the game",
      points: [text.split("\n").at(-1) ?? "A browser is needed to play it."],
    };
  }
  const points = runtime.errors.slice(0, 3).map((row) => `Error: ${row}`);
  if (runtime.frozen) points.push("The game clock never moved, so the loop may not have started.");
  points.push(
    ...failed.filter((row) => !/stats\.time/.test(row)).map((row) => `Step failed: ${row}`),
  );
  if (points.length) {
    return { ok: false, headline: "Playtest failed", points: points.slice(0, 5) };
  }
  return {
    ok: true,
    headline: "Playtest passed",
    points: runtime.after ? [`Bot run: ${formatRunStats(runtime.after)}`] : [],
  };
}
