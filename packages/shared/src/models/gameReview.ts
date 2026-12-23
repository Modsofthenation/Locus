/**
 * Game review: what a playable canvas still lacks once it runs. Runtime health and seeded
 * balance come from the live playtest report; genre acceptance, art, and GDD checks read the
 * authored game source (index.html plus its local scripts). Issues feed one hidden Studio
 * continue note (`game_review`); runtime errors also block the turn from shipping.
 */
import { defaultGamePlaytestSteps, stripHostStudioChrome } from "./gameCanvas.js";

/** First line under ## Fantasy in the `livingGameGdd` template. */
const GDD_TEMPLATE_LINE = "Who the player is and what they want in one sentence.";

export type GameGenre =
  | "platformer"
  | "match-3"
  | "puzzle"
  | "cards"
  | "trivia"
  | "arena"
  | "tower-defense"
  | "racing"
  | "endless-drive"
  | "maze"
  | "roguelike"
  | "arcade";

export type GameGenreCheck = { label: string; test: RegExp };

export type GameGenreSpec = {
  id: GameGenre;
  title: string;
  /** Matched against the brief, title, and GDD. First match in GAME_GENRES order wins. */
  match: RegExp;
  /** Real-time loops should score or fail within a short scripted drive. */
  realtime: boolean;
  /** Acceptance criteria written into the playbook. */
  criteria: string[];
  /** Static checks on the authored source; a miss is a review issue. */
  checks: GameGenreCheck[];
  /** Playwright drive steps that exercise the genre's main verb. */
  playtest: string[];
};

const RIGHT3 = ["press ArrowRight", "press ArrowRight", "press ArrowRight"];

/** Order matters: specific genres before the ones whose words they contain. */
export const GAME_GENRES: GameGenreSpec[] = [
  {
    id: "match-3",
    title: "Match-3",
    match:
      /match[\s-]?3|match[\s-]?three|swap (?:and|&) cascade|bejeweled-like|cascades?\b[\s\S]{0,40}\btiles?\b/i,
    realtime: false,
    criteria: [
      "The opening board has no ready-made matches.",
      "A legal swap always exists; reshuffle the board when none is left.",
      "Matches cascade: tiles fall, refill, and chain matches score again.",
      "An illegal swap snaps back with feedback.",
    ],
    checks: [
      {
        label: "the opening board is generated without ready-made matches",
        test: /noInitialMatch|avoidMatch|wouldMatch|createsMatch|initial\s*match|(?:while|do)\b[\s\S]{0,160}(?:hasMatch|findMatch|matchAt|matches?\s*\()/i,
      },
      {
        label: "a check that a legal swap still exists",
        test: /hasMoves?|anyMoves?|legalMoves?|possibleMoves?|findMoves?|validMoves?|movesAvailable|canSwap\w*\s*\(/i,
      },
      {
        label: "a reshuffle when no legal swap is left",
        test: /re-?shuffle|shuffleBoard|shuffle\s*\(/i,
      },
      { label: "cascades (fall, refill, chain)", test: /cascade|collapse|refill|dropTiles|chain/i },
    ],
    playtest: ["click canvas", "press ArrowRight", "press Space", "press ArrowDown", "press Space"],
  },
  {
    id: "tower-defense",
    title: "Tower defense",
    match: /tower[\s-]?defen[cs]e|\btd\b game|place (?:and|or) upgrade towers/i,
    realtime: false,
    criteria: [
      "Waves load from /workspace/waves.json, not a table in index.html.",
      "The run can be lost (lives or base health) and won (all waves cleared).",
      "Placement shows where a tower can go before it is placed.",
      "Each wave is announced before it starts.",
    ],
    checks: [
      { label: "waves loaded from waves.json", test: /waves\.json/ },
      {
        label: "a lose state (lives or base health reaching zero)",
        test: /lives|baseHp|base\s*health|baseHealth|leak/i,
      },
      {
        label: "a win state when every wave is cleared",
        test: /you win|victory|all waves|wavesCleared|allWaves|\bwin\b/i,
      },
    ],
    playtest: ["click canvas", "press Digit1", "click canvas", "press Space", "wait 1500ms"],
  },
  {
    id: "endless-drive",
    title: "Endless drive",
    match: /endless[\s-]?(?:drive|run(?:ner)?)|infinite runner|forward cruise/i,
    realtime: true,
    criteria: [
      "Hazards and pickups come from /workspace/waves.json.",
      "Speed or density ramps with distance.",
      "A wreck is readable (flash, shake, sound) and restart is one key.",
    ],
    checks: [
      { label: "hazards loaded from waves.json", test: /waves\.json/ },
      {
        label: "a speed or density ramp over distance",
        test: /difficulty|ramp|speed\s*(?:\+=|\*=)|spawnRate|spawnInterval|density/i,
      },
      { label: "a distance score", test: /distance|meters|\bkm\b|\bdist\b/i },
    ],
    playtest: [
      "press ArrowLeft",
      "press ArrowRight",
      "press ArrowRight",
      "press ArrowLeft",
      "wait 1200ms",
    ],
  },
  {
    id: "racing",
    title: "Racing",
    match: /\brac(?:er|ing)\b|\bkart\b|\blaps?\b/i,
    realtime: true,
    criteria: [
      "Steering has acceleration and friction, not instant velocity.",
      "A lap or distance score, and a wreck plus restart.",
      "The track reads at a glance; hazards are visible before they matter.",
    ],
    checks: [
      {
        label: "acceleration and friction on the car",
        test: /friction|drag|accel|throttle|inertia/i,
      },
      { label: "a lap or distance score", test: /\blaps?\b|distance|meters|\bkm\b/i },
      { label: "a wreck or collision state", test: /wreck|crash|collid|collision/i },
    ],
    playtest: [
      "press ArrowUp",
      "press ArrowUp",
      "press ArrowLeft",
      "press ArrowUp",
      "press ArrowRight",
      "wait 1000ms",
    ],
  },
  {
    id: "roguelike",
    title: "Roguelike",
    match: /rogue[\s-]?(?:like|lite)|dungeon crawl|room[\s-]?clear/i,
    realtime: true,
    criteria: [
      "Rooms and doors follow /workspace/rooms.json.",
      "Each room has a threat and a reason to explore (pickups or loot).",
      "Death ends the run and restart rolls a fresh seed.",
    ],
    checks: [
      { label: "rooms loaded from rooms.json", test: /rooms\.json/ },
      { label: "pickups or loot", test: /pickup|loot|potion|item|chest/i },
    ],
    playtest: [...RIGHT3, "press Space", "press ArrowDown", "press Space", "wait 800ms"],
  },
  {
    id: "maze",
    title: "Maze",
    match: /\bmaze\b|labyrinth/i,
    realtime: true,
    criteria: [
      "A limited resource (time, oxygen, battery) drains and is visible.",
      "The exit is signposted; collectibles reward detours.",
      "The map loads from rooms.json or is generated per seed.",
    ],
    checks: [
      {
        label: "a draining resource (time, oxygen, battery, fuel)",
        test: /oxygen|battery|fuel|timeLeft|time\s*left|timer|countdown/i,
      },
      { label: "an exit or goal", test: /exit|goal|escape|finish/i },
      {
        label: "a map from rooms.json or a seeded generator",
        test: /rooms\.json|generat|carve|backtrack|dfs|prim/i,
      },
    ],
    playtest: [...RIGHT3, "press ArrowDown", "press ArrowDown", "press ArrowLeft", "wait 800ms"],
  },
  {
    id: "platformer",
    title: "Platformer",
    match:
      /platformer|platforming|side[\s-]?scroll|run and jump|jump (?:between|across|onto) platforms/i,
    realtime: true,
    criteria: [
      "Coyote time: a jump still works for ~100 ms after walking off a ledge.",
      "Jump buffering: a jump pressed just before landing fires on landing.",
      "Variable jump height: releasing jump early cuts the rise.",
      "The camera follows with a little look-ahead in the run direction.",
    ],
    checks: [
      {
        label: "coyote time (a short grace window to jump after leaving a ledge)",
        test: /coyote|grace\s*(?:time|frames?)|ledgeGrace|lastGround\w*|groundedTimer|onGroundTimer|airTime\s*<|sinceGround/i,
      },
      {
        label: "jump buffering (a jump pressed just before landing still fires)",
        test: /jump\s*buffer|jumpBuffer|bufferJump|buffer(?:ed)?\s*jump|jumpQueued|jumpPressedAt|jumpRequest\w*/i,
      },
      {
        label: "variable jump height (releasing jump early cuts the rise)",
        test: /variable\s*jump|jump\s*cut|jumpCut|cutJump|jumpRelease|releaseJump|jumpHeld|holdJump|shortHop|(?:vy|velY|vel\.y|dy|speedY)\s*\*=\s*0?\.\d/i,
      },
      {
        label: "camera look-ahead in the run direction",
        test: /look\s*ahead|lookAhead|lead(?:X|Offset)|camera[\s\S]{0,160}(?:lerp|ease|\+=\s*\()/i,
      },
    ],
    playtest: [
      ...RIGHT3,
      "press Space",
      "press ArrowRight",
      "press ArrowRight",
      "press Space",
      "wait 600ms",
    ],
  },
  {
    id: "trivia",
    title: "Trivia",
    match: /trivia|\bquiz\b|pub[\s-]?quiz/i,
    realtime: false,
    criteria: [
      "Every answer gets immediate right/wrong feedback before the next question.",
      "A streak or timer adds pressure; the final score has a play-again path.",
      "Questions are data (an array or JSON), not hardcoded markup per screen.",
    ],
    checks: [
      { label: "a streak or timer", test: /streak|timer|countdown|timeLeft/i },
      {
        label: "right/wrong feedback on each answer",
        test: /correct|wrong|incorrect|right answer/i,
      },
      { label: "a play-again path", test: /play again|playAgain|restart|try again/i },
    ],
    playtest: ["press Digit1", "wait 600ms", "press Digit2", "wait 600ms", "press Digit3"],
  },
  {
    id: "cards",
    title: "Cards",
    match:
      /\bcard (?:or table )?game|\bcards? game|solitaire|poker|blackjack|deck[\s-]?builder|\btable game\b|playing cards|hand of cards/i,
    realtime: false,
    criteria: [
      "Deal from a shuffled deck; only legal moves are accepted, with feedback on illegal ones.",
      "The opponent (or solitaire rules) takes visible turns.",
      "A round ends in a score or win, with a new-round button.",
    ],
    checks: [
      { label: "a shuffled deal", test: /shuffle/i },
      { label: "legal-move validation", test: /valid|legal|canPlay|isPlayable|allowed/i },
      {
        label: "a new-round path",
        test: /new\s*round|next\s*round|newRound|nextRound|deal\s*again|newGame/i,
      },
    ],
    playtest: ["click canvas", "press Space", "press Digit1", "press Enter", "wait 800ms"],
  },
  {
    id: "puzzle",
    title: "Grid puzzle",
    match: /puzzle|sokoban|grid game|logic game|slide puzzle/i,
    realtime: false,
    criteria: [
      "The first level teaches the rule with no text wall (one move shows it).",
      "Undo and reset are one key each.",
      "At least two difficulty steps or levels.",
    ],
    checks: [
      { label: "undo", test: /undo/i },
      { label: "reset or restart", test: /reset|restart/i },
      { label: "more than one level or difficulty step", test: /level|difficulty|stage/i },
    ],
    playtest: [
      "press ArrowRight",
      "press ArrowDown",
      "press KeyZ",
      "press ArrowRight",
      "wait 400ms",
    ],
  },
  {
    id: "arena",
    title: "Twin-stick",
    match:
      /twin[\s-]?stick|top[\s-]?down (?:arena|shooter|fight)|arena (?:game|shooter|fight)|bullet[\s-]?hell|horde|survivors-like/i,
    realtime: true,
    criteria: [
      "Enemies come in waves that grow in count or variety.",
      "The player has brief invulnerability after a hit, with a flash.",
      "Enemies telegraph attacks before they land.",
    ],
    checks: [
      { label: "waves that grow", test: /wave/i },
      { label: "health or lives", test: /health|\bhp\b|lives/i },
      {
        label: "brief invulnerability after a hit",
        test: /invuln|invinc|iframes?|i-frames|hurtTimer|damageCooldown|hitCooldown|mercy/i,
      },
    ],
    playtest: [
      "press ArrowUp",
      "press ArrowRight",
      "press Space",
      "press ArrowDown",
      "press Space",
      "wait 800ms",
    ],
  },
  {
    id: "arcade",
    title: "Arcade",
    match:
      /\barcade\b|score[\s-]?chas|high[\s-]?score|falling[\s-]?object|breakout|asteroids?-like|shmup|\bdodge\b/i,
    realtime: true,
    criteria: [
      "Difficulty ramps over the first minute (speed, spawn rate, or pattern).",
      "The high score persists in localStorage key locus-game and shows on fail.",
      "A near miss or combo is rewarded with feedback.",
    ],
    checks: [
      {
        label: "a difficulty ramp (speed, spawn rate, or level)",
        test: /difficulty|ramp|spawnRate|spawnInterval|speed\s*(?:\+=|\*=)|level\s*(?:\+\+|\+=)/i,
      },
      {
        label: "a persisted high score",
        test: /localStorage[\s\S]{0,400}(?:best|high|hi)|(?:best|highScore|hiScore)[\s\S]{0,400}localStorage/i,
      },
    ],
    playtest: [
      "press ArrowLeft",
      "press Space",
      "press ArrowRight",
      "press Space",
      "press ArrowRight",
      "wait 800ms",
    ],
  },
];

export function gameGenreSpec(id: GameGenre | undefined | null): GameGenreSpec | undefined {
  return id ? GAME_GENRES.find((row) => row.id === id) : undefined;
}

/**
 * Genre named by a brief, title, or GDD, tried in that order so the operator's words win.
 * The untouched GDD template names no genre. Undefined when none is named.
 */
export function detectGameGenre(...texts: Array<string | null | undefined>): GameGenre | undefined {
  for (const raw of texts) {
    const text = raw?.trim() ?? "";
    if (!text || text.includes(GDD_TEMPLATE_LINE)) continue;
    const hit = GAME_GENRES.find((row) => row.match.test(text));
    if (hit) return hit.id;
  }
  return undefined;
}

/** Playbook section: acceptance criteria for one genre. */
export function gameGenrePlaybook(id: GameGenre | undefined | null): string {
  const spec = gameGenreSpec(id);
  if (!spec) return "";
  return `${spec.title} acceptance (the review checks these after a playtest): ${spec.criteria.join(" ")}`;
}

/** Genre drive steps, or the generic drive when no genre is known. */
export function genreGamePlaytestSteps(id: GameGenre | undefined | null): string[] | undefined {
  return gameGenreSpec(id)?.playtest;
}

/** Operator playtest steps: the genre's drive, then the default restart/expect tail. */
export function genreAwarePlaytestSteps(html = "", genre?: GameGenre | null): string[] {
  const base = defaultGamePlaytestSteps(html);
  const drive = genreGamePlaytestSteps(genre);
  if (!drive) return base;
  return [...drive, ...base.slice(4)];
}

/** Genre from a session's brief (first operator message), title, and optional GDD. */
export function briefGameGenre(
  session:
    { messages?: Array<{ role?: string; content?: string }>; title?: string } | null | undefined,
  gdd?: string,
): GameGenre | undefined {
  const brief = session?.messages?.find(
    (row) => row.role === "user" && row.content?.trim(),
  )?.content;
  return detectGameGenre(brief, session?.title, gdd);
}

export function genreGameIssues(id: GameGenre | undefined | null, source: string): string[] {
  const spec = gameGenreSpec(id);
  if (!spec || !source.trim()) return [];
  const authored = stripHostStudioChrome(source);
  return spec.checks
    .filter((check) => !check.test.test(authored))
    .map((check) => `${spec.title}: no sign of ${check.label}.`);
}

// --- game source ------------------------------------------------------------------------------

export type GameReadPort = (rel: string) => Promise<string | undefined>;

const MAX_GAME_SCRIPTS = 32;
const MAX_GAME_SCRIPT_CHARS = 400_000;

/** Relative scripts the boot page loads (./game.js, src/main.js). Vendor kits and URLs skip. */
export function localGameScriptPaths(html?: string | null): string[] {
  const paths: string[] = [];
  for (const match of (html ?? "").matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    const raw = (match[1] ?? "").trim();
    if (!raw || /^(?:[a-z]+:)?\/\//i.test(raw) || raw.startsWith("data:")) continue;
    const rel = raw.replace(/^\.\//, "").replace(/^\/+/, "").split(/[?#]/)[0] ?? "";
    if (!/\.m?js$/.test(rel) || rel.startsWith("vendor/") || rel.includes("..")) continue;
    if (!paths.includes(rel)) paths.push(rel);
    if (paths.length >= MAX_GAME_SCRIPTS) break;
  }
  return paths;
}

/** Relative modules a script imports, as workspace paths. Vendor kits skip. */
export function localGameImports(source: string, from = ""): string[] {
  const paths: string[] = [];
  const folder = from.split("/").slice(0, -1);
  const imports = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"'?#]+)/g;
  for (const match of source.matchAll(imports)) {
    const parts = [...folder];
    for (const part of match[1]!.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    const rel = parts.join("/");
    if (!/\.m?js$/.test(rel) || rel.startsWith("vendor/") || paths.includes(rel)) continue;
    paths.push(rel);
  }
  return paths;
}

/** The game's own scripts by path: those index.html loads and everything they import. */
export async function readGameScripts(
  read: GameReadPort,
  html?: string | null,
): Promise<Record<string, string>> {
  const page = html ?? "";
  const files: Record<string, string> = {};
  const queue = [...localGameScriptPaths(page), ...localGameImports(page)];
  const seen = new Set<string>();
  for (let rel = queue.shift(); rel; rel = queue.shift()) {
    if (seen.has(rel) || seen.size >= MAX_GAME_SCRIPTS) continue;
    seen.add(rel);
    const body = await read(rel).catch(() => undefined);
    if (body == null) continue;
    files[rel] = body;
    queue.push(...localGameImports(body, rel));
  }
  return files;
}

/** index.html plus its local scripts, so checks still see the loop after it moves to game.js. */
export async function readGameSource(read: GameReadPort, html?: string | null): Promise<string> {
  const page = html ?? "";
  if (!page.trim()) return page;
  const parts = [page];
  for (const [rel, body] of Object.entries(await readGameScripts(read, page))) {
    if (!body.trim()) continue;
    parts.push(
      `<script data-locus-src="${rel}">\n${body.slice(0, MAX_GAME_SCRIPT_CHARS)}\n</script>`,
    );
  }
  return parts.join("\n");
}

// --- runtime report ------------------------------------------------------------------------

export type GameRunStats = { score?: number; deaths?: number; time?: number };
export type GameBalanceRun = GameRunStats & { seed: number };

export type GameRuntimeReport = {
  live: boolean;
  errors: string[];
  before?: GameRunStats;
  after?: GameRunStats;
  statsMissing: boolean;
  frozen: boolean;
  balance: GameBalanceRun[];
};

/** Report lines the playwright tool writes for game drives. */
export const GAME_RUNTIME_ERRORS_HEADER = "runtime errors:";
export const GAME_STATS_BEFORE_PREFIX = "stats before ";
export const GAME_BALANCE_PREFIX = "balance ";

function numberField(text: string, key: string): number | undefined {
  const match = text.match(new RegExp(`(?:^|\\s)${key}=(-?[0-9.]+)`));
  if (!match?.[1]) return undefined;
  const n = Number(match[1]);
  return Number.isFinite(n) ? n : undefined;
}

export function parseGameRunStats(line: string): GameRunStats {
  return {
    score: numberField(line, "score"),
    deaths: numberField(line, "deaths"),
    time: numberField(line, "time") ?? numberField(line, "t"),
  };
}

export function formatGameRunStats(stats: GameRunStats): string {
  const parts: string[] = [];
  if (stats.score != null) parts.push(`score=${stats.score}`);
  if (stats.deaths != null) parts.push(`deaths=${stats.deaths}`);
  if (stats.time != null) parts.push(`time=${Math.round(stats.time * 100) / 100}`);
  return parts.join(" ");
}

export function formatGameBalanceLine(run: GameBalanceRun): string {
  return `${GAME_BALANCE_PREFIX}seed=${run.seed} ${formatGameRunStats(run)}`.trim();
}

export function parseGameRuntimeReport(report?: string | null): GameRuntimeReport | undefined {
  const text = report?.trim() ?? "";
  if (!/^Playwright\b/m.test(text)) return undefined;
  const live = /\(live\)/.test(text.split("\n")[0] ?? "");
  const lines = text.split("\n");
  const errors: string[] = [];
  let before: GameRunStats | undefined;
  let after: GameRunStats | undefined;
  const balance: GameBalanceRun[] = [];
  let inErrors = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim() === GAME_RUNTIME_ERRORS_HEADER) {
      inErrors = true;
      continue;
    }
    if (inErrors) {
      if (/^\s{2}\S/.test(line)) {
        errors.push(line.trim());
        continue;
      }
      inErrors = false;
    }
    if (line.startsWith(GAME_STATS_BEFORE_PREFIX)) {
      before = parseGameRunStats(line.slice(GAME_STATS_BEFORE_PREFIX.length));
      continue;
    }
    if (line.startsWith(GAME_BALANCE_PREFIX)) {
      const seed = numberField(line, "seed");
      if (seed != null) balance.push({ seed, ...parseGameRunStats(line) });
      continue;
    }
    if (/^stats error\b/.test(line)) continue;
    if (/^stats\s/.test(line)) after = parseGameRunStats(line.slice(6));
  }
  const statsMissing = live && (!after || /^stats error\b/m.test(text));
  const frozen =
    /time is (?:missing|[0-9.]+) after drive steps/.test(text) ||
    Boolean(before?.time != null && after?.time != null && after.time <= before.time && live);
  return { live, errors, before, after, statsMissing, frozen, balance };
}

/** Live playtest saw uncaught errors or a loop that never advanced. */
export function gameRuntimeBroken(report?: string | null): boolean {
  const parsed = parseGameRuntimeReport(report);
  if (!parsed?.live) return false;
  return parsed.errors.length > 0 || parsed.frozen;
}

export function gameRuntimeIssues(parsed: GameRuntimeReport | undefined): {
  blocking: string[];
  issues: string[];
} {
  if (!parsed?.live) return { blocking: [], issues: [] };
  const blocking: string[] = [];
  const issues: string[] = [];
  if (parsed.errors.length) {
    blocking.push(
      `The page threw during the playtest: ${parsed.errors.slice(0, 3).join(" | ")}. Fix this before anything else.`,
    );
  }
  if (parsed.frozen) {
    blocking.push(
      "stats.time did not advance while the playtest drove the game: the loop is frozen, stuck behind an overlay that input does not dismiss, or never starts.",
    );
  }
  if (parsed.statsMissing && !parsed.errors.length) {
    issues.push(
      "window.__locusGame.stats() is missing or throws, so the playtest cannot see score, deaths, or time. Return { score, deaths, time }.",
    );
  }
  return { blocking, issues };
}

/** Seconds a seeded run must survive before a death reads as unfair. */
export const GAME_BALANCE_MIN_SURVIVE_S = 3;

export function gameBalanceIssues(
  runs: GameBalanceRun[],
  opts: { realtime?: boolean } = {},
): string[] {
  if (runs.length < 2) return [];
  const issues: string[] = [];
  const summary = runs
    .map((run) => `seed ${run.seed}: ${formatGameRunStats(run) || "no stats"}`)
    .join("; ");
  const quickDeaths = runs.filter(
    (run) => (run.deaths ?? 0) > 0 && (run.time ?? Infinity) < GAME_BALANCE_MIN_SURVIVE_S,
  );
  if (quickDeaths.length === runs.length) {
    issues.push(
      `Balance: every seeded run died within ${GAME_BALANCE_MIN_SURVIVE_S}s of light input (${summary}). Give the opening a safe beat: spawn threats later, slower, or away from the start.`,
    );
  }
  const scored = runs.filter((run) => run.score != null);
  if (
    opts.realtime &&
    scored.length === runs.length &&
    scored.every((run) => run.score === 0 && (run.deaths ?? 0) === 0)
  ) {
    issues.push(
      `Balance: no seeded run scored or failed during the scripted drive (${summary}). The first seconds should reward or threaten the player: put a pickup, target, or hazard within reach of the opening.`,
    );
  }
  const keyed = runs.map((run) => `${run.score ?? "-"}/${run.deaths ?? "-"}`);
  if (
    runs.length >= 3 &&
    new Set(keyed).size === 1 &&
    scored.length === runs.length &&
    (runs[0]?.score ?? 0) > 0
  ) {
    issues.push(
      `Balance: every seed played out identically (${summary}). Honor __locusGame.seed / --seed so spawns and layouts vary per run.`,
    );
  }
  return issues;
}

// --- art --------------------------------------------------------------------------------------

const GAME_ART_IMAGES =
  /drawImage\s*\(|new\s+Image\s*\(|<img\b|vendor\/assets\/|spritesheet|sprite\s*sheet|GLTFLoader|\.load\(\s*['"][^'"]+\.(?:png|webp|glb|gltf)/i;
const GAME_ART_ENGINE = /boot-three\.js|three\.module\.js|boot-phaser\.js|phaser\.esm\.js|THREE\./;
const GAME_ART_CRAFT: RegExp[] = [
  /createLinearGradient|createRadialGradient|createConicGradient|linear-gradient|radial-gradient|conic-gradient/i,
  /shadowBlur|box-shadow|text-shadow|filter\s*[:=]\s*['"]?(?:blur|drop-shadow|brightness)/i,
  /\.arc\s*\(|\.ellipse\s*\(|bezierCurveTo|quadraticCurveTo|roundRect|Path2D|border-radius/i,
  /globalCompositeOperation|globalAlpha|mix-blend-mode/i,
  /--(?:bg|ink|accent|palette|c\d)\b|data-locus-palette|palette\s*[:=]\s*[[{]/i,
];

function distinctColorLiterals(source: string): number {
  const found = new Set<string>();
  for (const match of source.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi)) {
    found.add(match[0].toLowerCase().replace(/\s+/g, ""));
  }
  return found.size;
}

/**
 * Programmer-art first draft: flat rectangles in a handful of default colours, no sprites,
 * gradients, curves, glow, or palette. Engine kits and image-backed art pass.
 */
export function looksGenericGameArt(source?: string | null): boolean {
  const authored = stripHostStudioChrome(source?.trim() ?? "");
  if (!authored) return false;
  if (GAME_ART_IMAGES.test(authored) || GAME_ART_ENGINE.test(authored)) return false;
  const craft = GAME_ART_CRAFT.filter((re) => re.test(authored)).length;
  if (craft >= 2) return false;
  return craft === 0 ? distinctColorLiterals(authored) <= 6 : distinctColorLiterals(authored) <= 3;
}

export function genericGameArtIssue(
  opts: { styled?: boolean; linkedAssets?: boolean } = {},
): string {
  const fix = opts.linkedAssets
    ? "Load the linked art under vendor/assets/ instead of drawing placeholders."
    : opts.styled
      ? "Apply the saved game style (palette, tile size, HUD) from the system prompt."
      : "Pick a 4–6 colour palette with one accent, give the player, hazards, and pickups distinct silhouettes (not only colours), and add depth: gradients, outlines, or a glow on what matters.";
  return `Art: the canvas is still programmer art (flat rectangles in default colours). ${fix}`;
}

// --- GDD vs build ------------------------------------------------------------------------------

const GDD_TEMPLATE_VERBS = /^move,\s*act,\s*fail,\s*restart\.?$/i;
const GDD_STOP_VERBS = new Set([
  "move",
  "act",
  "fail",
  "restart",
  "the",
  "and",
  "or",
  "to",
  "a",
  "an",
  "with",
  "use",
  "press",
  "tap",
  "click",
  "hold",
  "player",
  "players",
  "can",
]);
const GDD_VERB_ALIASES: Record<string, string> = {
  shoot: "shoot|fire|bullet|projectile|shot",
  fire: "fire|shoot|bullet|projectile|shot",
  collect: "collect|pickup|coin|gem|loot",
  dodge: "dodge|evade|dash|roll",
  place: "place|build|spawnTower|tower",
  build: "build|place",
  swap: "swap",
  match: "match",
  steer: "steer|turn|angle|heading",
  attack: "attack|hit|strike|slash|swing",
  answer: "answer|choice|option",
  draw: "draw|deal",
  climb: "climb|ladder",
  grab: "grab|pickup|hold|carry",
  boost: "boost|nitro|turbo",
  brake: "brake|slow",
};

export function parseGddSections(md?: string | null): Map<string, string> {
  const sections = new Map<string, string>();
  const text = md ?? "";
  const parts = text.split(/^##\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    const heading = (nl < 0 ? part : part.slice(0, nl)).trim().toLowerCase();
    const body = nl < 0 ? "" : part.slice(nl + 1).trim();
    if (heading) sections.set(heading, body);
  }
  return sections;
}

export function gddVerbs(md?: string | null): string[] {
  const body = parseGddSections(md).get("verbs") ?? "";
  if (!body || GDD_TEMPLATE_VERBS.test(body.trim())) return [];
  const verbs: string[] = [];
  for (const chunk of body.split(/[,;·•\n/|]|\band\b|\bor\b/i)) {
    const word = chunk
      .replace(/^[-*\d.)\s]+/, "")
      .replace(/[`*_]/g, "")
      .trim()
      .split(/[\s:(—–-]+/)[0]
      ?.toLowerCase()
      .replace(/[^a-z]/g, "");
    if (!word || word.length < 3 || GDD_STOP_VERBS.has(word)) continue;
    if (!verbs.includes(word)) verbs.push(word);
  }
  return verbs.slice(0, 8);
}

function verbStem(verb: string): string {
  if (verb.length > 5 && verb.endsWith("ing")) return verb.slice(0, -3);
  if (verb.length > 4 && verb.endsWith("es")) return verb.slice(0, -2);
  if (verb.length > 4 && verb.endsWith("s")) return verb.slice(0, -1);
  if (verb.length > 4 && verb.endsWith("e")) return verb.slice(0, -1);
  return verb;
}

export function gddBuildIssues(md: string | null | undefined, source: string): string[] {
  const text = md?.trim() ?? "";
  if (!text || !source.trim()) return [];
  const authored = stripHostStudioChrome(source);
  const issues: string[] = [];
  if (text.includes(GDD_TEMPLATE_LINE)) {
    issues.push(
      "GDD.md is still the template. Fill Fantasy, Verbs, Loop, and Fail for this game, then build to it.",
    );
    return issues;
  }
  const missing = gddVerbs(text).filter((verb) => {
    const pattern = GDD_VERB_ALIASES[verb] ?? verbStem(verb);
    return !new RegExp(pattern, "i").test(authored);
  });
  if (missing.length) {
    issues.push(
      `GDD.md lists ${missing
        .slice(0, 3)
        .map((verb) => `"${verb}"`)
        .join(
          ", ",
        )} as ${missing.length > 1 ? "verbs" : "a verb"}, but the game has no code path for ${missing.length > 1 ? "them" : "it"}. Bind each to an input or cut it from the GDD.`,
    );
  }
  const fail = parseGddSections(text).get("fail") ?? "";
  if (
    fail &&
    !/game\s*over|gameOver|\blose\b|\blost\b|\bdead\b|death|deaths|lives|you died|\bfail|wreck|crash/i.test(
      authored,
    )
  ) {
    issues.push("GDD.md has a Fail section, but the game has no reachable fail state.");
  }
  return issues;
}

// --- review -------------------------------------------------------------------------------------

export const MAX_GAME_REVIEW_NUDGES = 2;

export type GameReview = {
  /** Runtime failures: the game does not run as shipped. */
  blocking: string[];
  /** Craft issues: balance, genre, art, GDD. */
  issues: string[];
};

export function reviewGame(input: {
  source?: string | null;
  gdd?: string | null;
  genre?: GameGenre;
  /** Latest live playwright report after the last canvas write. */
  playtest?: string | null;
  styled?: boolean;
  linkedAssets?: boolean;
}): GameReview {
  const source = input.source?.trim() ?? "";
  if (!source) return { blocking: [], issues: [] };
  const runtime = parseGameRuntimeReport(input.playtest);
  const fromRuntime = gameRuntimeIssues(runtime);
  const spec = gameGenreSpec(input.genre);
  const issues = [...fromRuntime.issues];
  if (runtime?.live && !fromRuntime.blocking.length) {
    const runs: GameBalanceRun[] = runtime.balance.length
      ? runtime.balance
      : runtime.after
        ? [{ seed: 0, ...runtime.after }]
        : [];
    issues.push(...gameBalanceIssues(runs, { realtime: spec?.realtime }));
  }
  issues.push(...genreGameIssues(input.genre, source));
  if (looksGenericGameArt(source)) {
    issues.push(genericGameArtIssue({ styled: input.styled, linkedAssets: input.linkedAssets }));
  }
  issues.push(...gddBuildIssues(input.gdd, source));
  return { blocking: fromRuntime.blocking, issues };
}

export function gameReviewHasFindings(review: GameReview | undefined): boolean {
  return Boolean(review && (review.blocking.length || review.issues.length));
}

const GAME_REVIEW_HEAD = "Game review after the playtest:";

export function formatGameReviewNudge(review: GameReview): string {
  const lines = [GAME_REVIEW_HEAD];
  for (const row of review.blocking) lines.push(`- [blocking] ${row}`);
  for (const row of review.issues.slice(0, 6)) lines.push(`- ${row}`);
  lines.push(
    review.blocking.length
      ? "Fix the blocking items with apply_patch on the live canvas (or game.js), then playwright again and drive until stats.time moves. Keep the loop playable."
      : "Fix what you can with apply_patch on the live canvas (or game.js) — one pass, not a rewrite — then playwright again. Skip an item only if the brief rules it out, and say why in one line.",
  );
  return lines.join("\n");
}

export function isGameReviewNudge(text?: string | null): boolean {
  return Boolean(text?.startsWith(GAME_REVIEW_HEAD));
}

/** Short note for a scorer: the most important runtime reason, if any. */
export function gameRuntimeFailReason(report?: string | null): string | undefined {
  const parsed = parseGameRuntimeReport(report);
  if (!parsed?.live) return undefined;
  if (parsed.errors.length) return "runtime error";
  if (parsed.frozen) return "frozen loop";
  return undefined;
}

// --- variant ranking ----------------------------------------------------------------------------

/**
 * Score for an explored direction: playable, juicy, genre checks, art, and how it ran when a
 * bot played it. One that crashes or never starts scores below any that runs. Used to rank
 * `.locus-variants/direction-*.html`.
 */
export function scoreGameVariant(input: {
  html: string;
  genre?: GameGenre;
  playable: boolean;
  juicy: boolean;
  /** Live playwright report for this direction, when a browser could play it. */
  playtest?: string;
}): number {
  if (!input.html.trim() || !input.playable) return 0;
  let score = 40;
  if (input.juicy) score += 20;
  const spec = gameGenreSpec(input.genre);
  if (spec?.checks.length) {
    const passed = spec.checks.length - genreGameIssues(input.genre, input.html).length;
    score += Math.round((passed / spec.checks.length) * 25);
  } else {
    score += 15;
  }
  if (!looksGenericGameArt(input.html)) score += 15;
  const run = parseGameRuntimeReport(input.playtest);
  if (!run?.live) return score;
  if (run.errors.length || run.frozen) return Math.round(score / 10);
  return Math.max(0, score - 5 * gameBalanceIssues(run.balance).length);
}
