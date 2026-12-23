import {
  GAME_FEEL_KEYS,
  gameTapeRows,
  readableTapeEvent,
  type GameFeelKey,
  looksJuicyGame,
  looksPlayableGame,
  parseGameControls,
} from "./gameCanvas.js";
import { summarizePlaytest } from "./gameRun.js";

/** Operator studio record: pins, ghost, remap, booth notes, and the seed curve. */
export const GAME_STUDIO_PATH = ".locus-game/studio.json";

export const GAME_EXTRA_FEEL_KEYS = [
  "steer",
  "grip",
  "cruise",
  "dash",
  "hint",
  "undo",
  "move-budget",
] as const;
export type GameExtraFeelKey = (typeof GAME_EXTRA_FEEL_KEYS)[number];

export const GAME_EXTRA_FEEL_DEFAULTS: Record<
  GameExtraFeelKey,
  { min: number; max: number; value: number }
> = {
  steer: { min: 0, max: 100, value: 55 },
  grip: { min: 0, max: 100, value: 40 },
  cruise: { min: 10, max: 200, value: 80 },
  dash: { min: 0, max: 40, value: 12 },
  hint: { min: 0, max: 10, value: 2 },
  undo: { min: 0, max: 20, value: 3 },
  "move-budget": { min: 1, max: 40, value: 12 },
};

/** Core sliders that belong on each starter. Missing ids keep every core knob. */
export const GAME_RECIPE_FEEL: Record<string, { core: GameFeelKey[]; extra: GameExtraFeelKey[] }> =
  {
    arcade: { core: ["fire", "shake", "hit-stop", "volume"], extra: [] },
    platformer: { core: ["gravity", "jump", "shake", "hit-stop", "volume"], extra: [] },
    puzzle: { core: ["volume"], extra: ["hint", "undo", "move-budget"] },
    "card-table": { core: ["volume"], extra: ["hint", "undo"] },
    arena: { core: ["fire", "shake", "hit-stop", "volume"], extra: ["dash"] },
    "match-3": { core: ["volume"], extra: ["hint", "undo", "move-budget"] },
    trivia: { core: ["volume"], extra: ["hint"] },
    "tower-defense": { core: ["fire", "shake", "volume"], extra: [] },
    racing: { core: ["shake", "volume"], extra: ["steer", "grip", "cruise"] },
    maze: { core: ["volume"], extra: ["hint", "move-budget"] },
    juice: { core: ["shake", "hit-stop", "volume"], extra: [] },
    "hold-move": { core: ["gravity", "jump", "volume"], extra: [] },
    "mobile-touch": { core: ["fire", "shake", "volume"], extra: [] },
    speedrun: { core: ["gravity", "jump", "volume"], extra: [] },
    roguelike: { core: ["fire", "shake", "volume"], extra: [] },
    "endless-drive": { core: ["shake", "volume"], extra: ["steer", "grip", "cruise"] },
  };

export const GAME_INPUT_CODES = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
  "Enter",
  "ShiftLeft",
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "KeyQ",
  "KeyE",
  "KeyF",
  "KeyJ",
  "KeyK",
  "KeyL",
  "KeyR",
  "KeyX",
  "KeyZ",
  "Digit1",
  "Digit2",
  "Digit3",
] as const;

/** Move with WASD in a game that only listens for the arrows. */
export const GAME_WASD_MAP: Record<string, string> = {
  KeyW: "ArrowUp",
  KeyA: "ArrowLeft",
  KeyS: "ArrowDown",
  KeyD: "ArrowRight",
};

export function gameInputLabel(code: string): string {
  if (code === "ShiftLeft") return "Shift";
  return code.replace(/^Key|^Digit/, "").replace(/^Arrow(.+)/, "$1 arrow");
}

export const GAME_CURVE_SEEDS = [0, 1, 2, 3, 4] as const;
/** Real play time per sampled seed. Has to pass the 8s line classifySeedSample uses. */
export const GAME_SAMPLE_MS = 8_400;

export const GAME_SAMPLE_VERDICTS = [
  "soft-lock",
  "too-easy",
  "too-hard",
  "no-progress",
  "playable",
] as const;
export type GameSampleVerdict = (typeof GAME_SAMPLE_VERDICTS)[number];

/** What a verdict is based on. A bot can only say what happened to it. */
export const GAME_SAMPLE_NOTES: Record<GameSampleVerdict, string> = {
  "soft-lock": "The game clock barely moved",
  "too-easy": "Doing nothing scored as well as playing",
  "too-hard": "The bot died within 2 seconds",
  "no-progress": "The bot never scored. It may not know how to play this game",
  playable: "The bot scored or died after a while",
};

export interface GameMomentPin {
  id: string;
  at: string;
  seed: number;
  time?: number;
  score?: number;
  deaths?: number;
  tape: string[];
  note?: string;
}

export interface GameGhost {
  seed: number;
  tape: string[];
  savedAt: string;
}

export interface GameSeedSample {
  seed: number;
  score?: number;
  deaths?: number;
  time?: number;
  verdict: GameSampleVerdict;
}

export interface GameBoothNote {
  id: string;
  /** The shared build it was played on. */
  build?: string;
  errors?: string[];
  /** The operator has dealt with it. */
  done?: boolean;
  at: string;
  note: string;
  seed: number;
  tape: string[];
  score?: number;
  deaths?: number;
  time?: number;
  handle?: string;
}

export interface PlayLinkScore {
  at: string;
  score: number;
  handle?: string;
  note?: string;
}

export interface GameStudioState {
  version: 1;
  recipeId?: string;
  activeBuildId?: string;
  moments: GameMomentPin[];
  ghost?: GameGhost;
  inputMap: Record<string, string>;
  hudLarge: boolean;
  extraFeel: Partial<Record<GameExtraFeelKey, number>>;
  curve: GameSeedSample[];
  booth: GameBoothNote[];
}

export interface GameReleaseCheck {
  id: string;
  label: string;
  ok: boolean;
  /** Nobody has checked yet, so it is neither a pass nor a miss. */
  pending?: boolean;
  detail?: string;
}

function optNum(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Same note, same id: notes from before ids existed keep one across reads. */
function noteId(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `n${hash.toString(36)}`;
}

function textList(value: unknown, cap: number, length: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim().slice(0, length) : ""))
    .filter(Boolean)
    .slice(0, cap);
}

export function emptyGameStudio(): GameStudioState {
  return {
    version: 1,
    moments: [],
    inputMap: {},
    hudLarge: false,
    extraFeel: {},
    curve: [],
    booth: [],
  };
}

export function feelKeysForRecipe(recipeId?: string | null): GameFeelKey[] {
  const id = recipeId?.trim() ?? "";
  if (!id || !GAME_RECIPE_FEEL[id]) return [...GAME_FEEL_KEYS];
  return GAME_RECIPE_FEEL[id]!.core;
}

export function extraFeelKeysForRecipe(recipeId?: string | null): GameExtraFeelKey[] {
  const id = recipeId?.trim() ?? "";
  if (!id || !GAME_RECIPE_FEEL[id]) return [];
  return GAME_RECIPE_FEEL[id]!.extra;
}

export function sanitizeInputMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const allowed = new Set<string>(GAME_INPUT_CODES);
  const out: Record<string, string> = {};
  for (const [from, to] of Object.entries(value as Record<string, unknown>)) {
    if (!allowed.has(from) || typeof to !== "string" || !allowed.has(to) || from === to) continue;
    out[from] = to;
  }
  return out;
}

export function sanitizeExtraFeel(value: unknown): Partial<Record<GameExtraFeelKey, number>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const row = value as Record<string, unknown>;
  const out: Partial<Record<GameExtraFeelKey, number>> = {};
  for (const key of GAME_EXTRA_FEEL_KEYS) {
    const bounds = GAME_EXTRA_FEEL_DEFAULTS[key];
    const n = optNum(row[key]);
    if (n == null) continue;
    out[key] = Math.min(bounds.max, Math.max(bounds.min, Math.round(n)));
  }
  return out;
}

function parseMoment(value: unknown): GameMomentPin | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id.trim().slice(0, 40) : "";
  if (!id) return undefined;
  const seed = optNum(row.seed) ?? 0;
  return {
    id,
    at: typeof row.at === "string" ? row.at : new Date().toISOString(),
    seed: Math.max(0, Math.round(seed)),
    time: optNum(row.time),
    score: optNum(row.score),
    deaths: optNum(row.deaths),
    tape: gameTapeRows(row.tape),
    note: typeof row.note === "string" ? row.note.trim().slice(0, 160) : undefined,
  };
}

function parseBooth(value: unknown): GameBoothNote | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const note = typeof row.note === "string" ? row.note.trim().slice(0, 280) : "";
  const tape = gameTapeRows(row.tape);
  const score = optNum(row.score);
  if (!note && !tape.length && score == null) return undefined;
  const handle = typeof row.handle === "string" ? row.handle.trim().slice(0, 32) : "";
  const at = typeof row.at === "string" ? row.at : new Date().toISOString();
  const id =
    typeof row.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(row.id)
      ? row.id
      : noteId([at, handle, note, score, tape.length].join("|"));
  const errors = textList(row.errors, 5, 200);
  return {
    id,
    build: typeof row.build === "string" ? row.build.slice(0, 64) : undefined,
    errors: errors.length ? errors : undefined,
    done: row.done === true || undefined,
    at,
    note,
    seed: Math.max(0, Math.round(optNum(row.seed) ?? 0)),
    tape,
    score,
    deaths: optNum(row.deaths),
    time: optNum(row.time),
    handle: handle || undefined,
  };
}

function topPlayNotes(booth: GameBoothNote[], cap = 10): GameBoothNote[] {
  return booth
    .filter((row) => row.score != null && Number.isFinite(row.score))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.at.localeCompare(b.at))
    .slice(0, cap);
}

export function playLinkScores(booth: GameBoothNote[], cap = 10): PlayLinkScore[] {
  return topPlayNotes(booth, cap).map((row) => ({
    at: row.at,
    score: row.score as number,
    handle: row.handle,
    note: row.note || undefined,
  }));
}

export function parseGameStudio(value: unknown): GameStudioState {
  const empty = emptyGameStudio();
  if (!value || typeof value !== "object" || Array.isArray(value)) return empty;
  const row = value as Record<string, unknown>;
  const recipeId = typeof row.recipeId === "string" ? row.recipeId.trim() : "";
  const activeBuildId =
    typeof row.activeBuildId === "string" && /^[A-Za-z0-9._-]+$/.test(row.activeBuildId)
      ? row.activeBuildId
      : undefined;
  const moments = Array.isArray(row.moments)
    ? row.moments
        .map(parseMoment)
        .filter((pin): pin is GameMomentPin => Boolean(pin))
        .slice(-12)
    : [];
  let ghost: GameGhost | undefined;
  if (row.ghost && typeof row.ghost === "object") {
    const g = row.ghost as Record<string, unknown>;
    const tape = gameTapeRows(g.tape);
    if (tape.length) {
      ghost = {
        seed: Math.max(0, Math.round(optNum(g.seed) ?? 0)),
        tape,
        savedAt: typeof g.savedAt === "string" ? g.savedAt : new Date().toISOString(),
      };
    }
  }
  const curve = Array.isArray(row.curve)
    ? row.curve
        .map((item) => {
          if (!item || typeof item !== "object") return undefined;
          const sample = item as Record<string, unknown>;
          const verdict =
            sample.verdict === "unwinnable"
              ? "no-progress"
              : GAME_SAMPLE_VERDICTS.find((name) => name === sample.verdict);
          if (!verdict) return undefined;
          const parsed: GameSeedSample = {
            seed: Math.max(0, Math.round(optNum(sample.seed) ?? 0)),
            score: optNum(sample.score),
            deaths: optNum(sample.deaths),
            time: optNum(sample.time),
            verdict,
          };
          return parsed;
        })
        .filter((sample): sample is GameSeedSample => Boolean(sample))
        .slice(0, 12)
    : [];
  const booth = Array.isArray(row.booth)
    ? row.booth
        .map(parseBooth)
        .filter((note): note is GameBoothNote => Boolean(note))
        .slice(-40)
    : [];
  return {
    version: 1,
    recipeId: recipeId && GAME_RECIPE_FEEL[recipeId] ? recipeId : undefined,
    activeBuildId,
    moments,
    ghost,
    inputMap: sanitizeInputMap(row.inputMap),
    hudLarge: row.hudLarge === true,
    extraFeel: sanitizeExtraFeel(row.extraFeel),
    curve,
    booth,
  };
}

export function formatGameStudio(state: GameStudioState): string {
  return `${JSON.stringify(parseGameStudio(state), null, 2)}\n`;
}

export function createMomentPin(input: {
  seed: number;
  time?: number;
  score?: number;
  deaths?: number;
  tape: string[];
  note?: string;
  at?: string;
}): GameMomentPin {
  const at = input.at ?? new Date().toISOString();
  const id = `m${at.replace(/\D/g, "").slice(-10) || "0"}`;
  return parseMoment({
    id,
    at,
    seed: input.seed,
    time: input.time,
    score: input.score,
    deaths: input.deaths,
    tape: input.tape,
    note: input.note,
  })!;
}

export function withMoment(state: GameStudioState, pin: GameMomentPin): GameStudioState {
  return parseGameStudio({ ...state, moments: [...state.moments, pin] });
}

export function formatMomentFix(pin: GameMomentPin): string {
  return [
    "Pinned moment. Patch this moment in place. Do not tour the HUD and do not restore an older loop.",
    `Moment ${pin.id} seed ${pin.seed} time ${pin.time ?? "—"} score ${pin.score ?? "—"} deaths ${pin.deaths ?? "—"}.`,
    `Tape: ${pin.tape.slice(-60).map(readableTapeEvent).join(" ") || "none"}.`,
    pin.note ? `Note: ${pin.note}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function classifySeedSample(sample: {
  score?: number;
  deaths?: number;
  time?: number;
  /** Score of a run that pressed nothing and survived. */
  idleScore?: number;
}): GameSampleVerdict {
  const { time } = sample;
  const deaths = sample.deaths ?? 0;
  const score = sample.score ?? 0;
  if (time != null && time < 0.4 && deaths === 0 && score === 0) return "soft-lock";
  if (time != null && time < 2 && deaths > 0) return "too-hard";
  if (deaths === 0 && score === 0) return "no-progress";
  if (score > 0 && sample.idleScore != null && sample.idleScore >= score) return "too-easy";
  return "playable";
}

export function createSeedSample(input: {
  seed: number;
  score?: number;
  deaths?: number;
  time?: number;
  idleScore?: number;
}): GameSeedSample {
  return {
    seed: Math.max(0, Math.round(input.seed)),
    score: input.score,
    deaths: input.deaths,
    time: input.time,
    verdict: classifySeedSample(input),
  };
}

export function parseBoothPayload(raw: unknown): GameBoothNote | undefined {
  return parseBooth(raw);
}

export const MAX_GAME_FEEDBACK = 200;

/** Stored tester feedback, plus notes older versions kept in studio.json. */
export function parseGameFeedback(raw: unknown, legacy: GameBoothNote[] = []): GameBoothNote[] {
  const rows = (raw as { notes?: unknown } | undefined)?.notes;
  const notes = (Array.isArray(rows) ? rows : [])
    .map(parseBooth)
    .filter((note): note is GameBoothNote => Boolean(note));
  const seen = new Set(notes.map((note) => note.id));
  return [...legacy.filter((note) => !seen.has(note.id)), ...notes];
}

/**
 * Add a note. Past the cap, notes already dealt with go first, then the oldest. The runs on the
 * scoreboard stay: clearing the inbox must not take someone's high score with it.
 */
export function withGameFeedback(notes: GameBoothNote[], note: GameBoothNote): GameBoothNote[] {
  const next = [...notes, note];
  while (next.length > MAX_GAME_FEEDBACK) {
    const best = new Set(topPlayNotes(next));
    const spare = next.findIndex((row) => row.done && !best.has(row));
    next.splice(spare >= 0 ? spare : next.findIndex((row) => !best.has(row)), 1);
  }
  return next;
}

export function itchBlurbFromGdd(gdd?: string | null): string {
  const text = gdd ?? "";
  const fantasy = text.match(/## Fantasy\s+([\s\S]*?)(?:\n## |\s*$)/i)?.[1]?.trim() ?? "";
  if (!fantasy || /who the player is/i.test(fantasy)) return "";
  return fantasy
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, 280);
}

/** What the last bot playtest saw. Unlike the other rows, this one ran the game. */
function playtestCheck(playtest: GameReleasePlaytest | undefined): GameReleaseCheck {
  const row = { id: "playtest", label: "Bot playtest" };
  if (!playtest?.report?.trim()) {
    return { ...row, ok: false, pending: true, detail: "Nobody has run a playtest yet." };
  }
  if (playtest.stale) {
    return {
      ...row,
      ok: false,
      pending: true,
      detail: "The last playtest may be about an earlier version.",
    };
  }
  const summary = summarizePlaytest(playtest.report);
  const when = playtest.at ? ` (${playtest.at.slice(0, 10)})` : "";
  return {
    ...row,
    ok: summary.ok,
    ...(summary.notRun ? { pending: true } : {}),
    detail: `${[summary.headline, ...summary.points].join(". ")}${when}`,
  };
}

export type GameReleasePlaytest = { report?: string; stale?: boolean; at?: string };

/** Ask the agent for one missing item, and nothing else. */
export function fixReleasePrompt(row: GameReleaseCheck): string {
  return [
    `Release check: "${row.label}" is missing.`,
    row.detail ? `What it needs: ${row.detail}` : "",
    "Fix only this. Keep the rules, feel, art and controls as they are, then playtest the game to confirm it still runs.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function gameReleaseChecklist(input: {
  html?: string | null;
  gdd?: string | null;
  playtest?: GameReleasePlaytest;
}): GameReleaseCheck[] {
  const html = input.html ?? "";
  const blurb = itchBlurbFromGdd(input.gdd);
  const controls = /data-controls\s*=\s*["'][^"']+["']/i.test(html);
  return [
    playtestCheck(input.playtest),
    {
      id: "playable",
      label: "Playable loop",
      ok: looksPlayableGame(html),
      detail: "Input, a score or win/lose, and a restart.",
    },
    {
      id: "juice",
      label: "Juice",
      ok: looksJuicyGame(html),
      detail: "Hit flash, shake, particles, or Web Audio in the game script.",
    },
    {
      id: "controls",
      label: "Controls line",
      ok: controls,
      detail: parseGameControls(html),
    },
    {
      id: "mute",
      label: "Mute persisted",
      ok: /locus-game/.test(html) && /mute/i.test(html),
      detail: "Mute stays in localStorage key locus-game.",
    },
    {
      id: "best",
      label: "Personal best",
      ok: /locus-game/.test(html) && /best|high\s*score|personal/i.test(html),
      detail: "A best or high score in localStorage key locus-game.",
    },
    {
      id: "how-to-play",
      label: "How to Play overlay",
      ok: /how to play|how-to-play|data-how-to-play/i.test(html),
      detail: "A dismissible How to Play on boot, pause, or fail.",
    },
    {
      id: "blurb",
      label: "Itch blurb from GDD",
      ok: blurb.length > 0,
      detail: blurb || "Write a Fantasy line in GDD.md.",
    },
  ];
}

export function formatReleaseNotes(checks: GameReleaseCheck[], blurb: string): string {
  const lines = ["# Release check", ""];
  for (const row of checks) {
    const label = row.pending ? `${row.label} (not checked)` : row.label;
    lines.push(`- [${row.ok ? "x" : " "}] ${label}${row.detail ? ` — ${row.detail}` : ""}`);
  }
  if (blurb) lines.push("", "## Itch", "", blurb);
  lines.push("");
  return lines.join("\n");
}

export function splitLiveGameHtml(html: string): { indexHtml: string; gameJs: string } | undefined {
  const source = html ?? "";
  if (!source.trim()) return undefined;
  if (/<script\b[^>]*\bsrc\s*=\s*["']\.?\/?game\.js["']/i.test(source)) return undefined;
  const scripts: string[] = [];
  const next = source.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (full, attrs, body) => {
    const attr = String(attrs ?? "");
    if (/\bsrc\s*=/.test(attr) || /data-locus-/.test(attr)) return full;
    const code = String(body ?? "").trim();
    if (code.length < 40) return full;
    scripts.push(code);
    return "";
  });
  if (!scripts.length) return undefined;
  const tag = `<script src="./game.js"></script>`;
  const indexHtml = /<\/body>/i.test(next)
    ? next.replace(/<\/body>/i, `${tag}</body>`)
    : `${next}${tag}`;
  return { indexHtml, gameJs: `${scripts.join("\n\n")}\n` };
}

export function withPlayBooth(html: string, token: string): string {
  if (html.includes("<aside data-locus-play-booth")) return html;
  const safe = token.trim().replace(/[^A-Za-z0-9_-]/g, "");
  if (!safe) return html;
  const form = `<style data-locus-play-booth-css>
[data-locus-play-booth]{position:fixed;left:50%;top:calc(8px + env(safe-area-inset-top, 0px));transform:translateX(-50%);z-index:10000;font:12px sans-serif;color:#eee;max-width:calc(100vw - 24px)}
[data-locus-play-booth]>button{display:block;margin:0 auto;min-height:32px;padding:4px 12px;border:1px solid #555;border-radius:16px;background:#111c;color:#eee;font:inherit;opacity:.8}
[data-locus-play-panel]{width:240px;max-width:100%;max-height:calc(100vh - 80px);overflow:auto;box-sizing:border-box;margin-top:6px;padding:10px;background:#111;border:1px solid #333;border-radius:8px}
[data-locus-play-panel][hidden]{display:none}
[data-locus-play-panel] input{font-size:16px;min-width:0}
</style>
<aside data-locus-play-booth data-locus-play-board aria-label="Feedback and scores">
<button type="button" data-locus-play-toggle aria-expanded="false" aria-controls="locus-play-panel">Feedback</button>
<div id="locus-play-panel" data-locus-play-panel hidden>
<p style="margin:0 0 6px">Unlisted &middot; this link</p>
<ol data-locus-play-scores style="margin:0 0 8px;padding-left:1.8em"></ol>
<form action="/play/${safe}/booth" method="post" style="display:flex;flex-direction:column;gap:6px">
<input name="handle" maxlength="32" placeholder="Name" aria-label="Name" />
<input name="note" maxlength="280" placeholder="How did it go?" aria-label="How did it go?" />
<button type="submit" name="intent" value="note">Send note</button>
<button type="submit" name="intent" value="score">Post score</button>
<span data-locus-play-status role="status"></span>
</form>
</div>
</aside>
<script data-locus-play-booth>
(function(){
  var root = document.querySelector("[data-locus-play-booth]");
  var form = root && root.querySelector("form");
  if (!form) return;
  window.__locusHookBusy = true;
  // Typing a note is not playing: keep it away from the game.
  ["keydown", "keyup", "keypress", "pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click"].forEach(function(type){
    root.addEventListener(type, function(ev){ ev.stopPropagation(); });
  });
  // Closed by default, so it never sits on top of the game.
  var toggle = root.querySelector("[data-locus-play-toggle]");
  var panel = root.querySelector("[data-locus-play-panel]");
  // What the player is about to write about is the run as it was when they opened this.
  var seen = null;
  function run(){
    var store = {};
    try { store = JSON.parse(localStorage.getItem("locus-game") || "{}"); } catch (e) {}
    var game = window.__locusGame && window.__locusGame.stats;
    var stats = (typeof game === "function" ? window.__locusGame.stats() : game) || {};
    return { tape: store.tape || [], stats: { score: stats.score, deaths: stats.deaths, time: stats.time } };
  }
  toggle.addEventListener("click", function(){
    var open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Close" : "Feedback";
    seen = open ? run() : null;
    if (open) loadScores();
  });
  var status = root.querySelector("[data-locus-play-status]");
  function say(text){ if (status) status.textContent = text; }
  var scoresUrl = form.action.replace(/\\/booth$/, "/scores");
  function loadScores(){
    fetch(scoresUrl).then(function(res){ return res.json(); }).then(function(data){
      var ol = document.querySelector("[data-locus-play-scores]");
      if (!ol) return;
      ol.innerHTML = "";
      (data.scores || []).forEach(function(row){
        var li = document.createElement("li");
        li.textContent = (row.handle || "player") + " \\u00b7 " + row.score;
        ol.appendChild(li);
      });
    }).catch(function(){});
  }
  form.addEventListener("submit", function(ev){
    ev.preventDefault();
    var intent = ev.submitter && ev.submitter.value;
    var played = seen || run();
    var stats = played.stats;
    var score = stats.score;
    if (intent === "score" && (score == null || !isFinite(Number(score)))) {
      say("This game has no score to post yet");
      return;
    }
    fetch(form.action, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        note: (form.note && form.note.value || "").trim(),
        handle: (form.handle && form.handle.value || "").trim(),
        tape: played.tape,
        seed: window.__locusGameSeed || 0,
        score: score,
        deaths: stats.deaths,
        time: stats.time,
        errors: (window.__locusGameErrors || []).slice(0, 5)
      })
    }).then(function(res){
      if (!res.ok) throw new Error("refused");
      if (form.note) form.note.value = "";
      say("Sent. Thanks!");
      loadScores();
    }).catch(function(){ say("Could not send that. Is the link still on?"); });
  });
  window.__locusHookBusy = false;
  if (window.__locusTouchAuto) window.__locusTouchAuto();
})();
</script>`;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${form}</body>`);
  return `${html}${form}`;
}
