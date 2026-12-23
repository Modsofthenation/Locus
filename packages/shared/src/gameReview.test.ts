import { describe, expect, it } from "vitest";
import {
  GAME_GENRES,
  briefGameGenre,
  detectGameGenre,
  formatGameBalanceLine,
  formatGameReviewNudge,
  gameBalanceIssues,
  gameGenrePlaybook,
  gameRuntimeBroken,
  gameRuntimeFailReason,
  gameRuntimeIssues,
  gddBuildIssues,
  gddVerbs,
  genreAwarePlaytestSteps,
  genreGameIssues,
  isGameReviewNudge,
  localGameScriptPaths,
  looksGenericGameArt,
  parseGameRuntimeReport,
  readGameSource,
  reviewGame,
  readGameScripts,
  scoreGameVariant,
} from "./models/gameReview.js";
import {
  GAME_RECIPES,
  composeGamePlaybook,
  GAME_PLAYBOOK,
  isStockGamePlaybook,
} from "./models/recipes.js";
import { defaultGamePlaytestSteps, livingGameGdd } from "./models/gameCanvas.js";
import { generationQualityNeedsHuman, scoreGenerationEval } from "./generationEval.js";

const PLAYABLE =
  "<!doctype html><html><body><canvas id=c></canvas><script>addEventListener('keydown',()=>{});let score=0;function restart(){}</script><p>Score 0</p><button>Restart</button></body></html>";

function report(lines: string[], live = true): string {
  return [`Playwright desktop 1280×800 (${live ? "live" : "static"})`, ...lines].join("\n");
}

describe("detectGameGenre", () => {
  it("names the genre of every recipe that starts a game", () => {
    const expected: Record<string, string> = {
      arcade: "arcade",
      platformer: "platformer",
      puzzle: "puzzle",
      "card-table": "cards",
      arena: "arena",
      "match-3": "match-3",
      trivia: "trivia",
      "tower-defense": "tower-defense",
      racing: "racing",
      maze: "maze",
      roguelike: "roguelike",
      "endless-drive": "endless-drive",
    };
    for (const [id, genre] of Object.entries(expected)) {
      const recipe = GAME_RECIPES.find((row) => row.id === id)!;
      expect(detectGameGenre(recipe.prompt), id).toBe(genre);
    }
  });

  it("prefers the brief over the GDD and ignores the untouched template", () => {
    expect(detectGameGenre("Make a playable arcade loop", "", livingGameGdd())).toBe("arcade");
    expect(detectGameGenre("", "", livingGameGdd())).toBeUndefined();
    expect(detectGameGenre("A cosy sim about bees")).toBeUndefined();
    expect(detectGameGenre("Bees", "", "## Verbs\n\nJump between platforms")).toBe("platformer");
  });

  it("reads the first operator message and the title", () => {
    expect(
      briefGameGenre({
        title: "x",
        messages: [
          { role: "system", content: "platformer" },
          { role: "user", content: "a match-3 about gems" },
        ],
      }),
    ).toBe("match-3");
    expect(briefGameGenre({ title: "Tower defense night", messages: [] })).toBe("tower-defense");
    expect(briefGameGenre(undefined)).toBeUndefined();
  });

  it("orders specific genres before broader ones", () => {
    expect(detectGameGenre("tower defense with arena waves")).toBe("tower-defense");
    expect(detectGameGenre("match-3 puzzle")).toBe("match-3");
    expect(detectGameGenre("endless runner racing game")).toBe("endless-drive");
  });
});

describe("genre checks", () => {
  it("flags platformer feel that is missing and passes when present", () => {
    const flat = genreGameIssues("platformer", PLAYABLE);
    expect(flat.join("\n")).toMatch(/coyote time/);
    expect(flat.join("\n")).toMatch(/jump buffering/);
    expect(flat.join("\n")).toMatch(/variable jump height/);
    const tight = `${PLAYABLE}<script>let coyote=0.1, jumpBuffer=0.1; if(!held && p.vy<0) p.vy *= 0.5; camera.x += (target + lookAhead - camera.x) * 0.1;</script>`;
    expect(genreGameIssues("platformer", tight)).toEqual([]);
  });

  it("ignores host chrome and unknown genres", () => {
    expect(genreGameIssues(undefined, PLAYABLE)).toEqual([]);
    const chrome = `<script data-locus-game-chrome>undo()</script>${PLAYABLE}`;
    expect(genreGameIssues("puzzle", chrome).join("\n")).toMatch(/undo/);
  });

  it("writes acceptance criteria into the playbook for a named genre", () => {
    expect(gameGenrePlaybook("match-3")).toMatch(/Match-3 acceptance/);
    expect(gameGenrePlaybook("match-3")).toMatch(/reshuffle/);
    expect(gameGenrePlaybook(undefined)).toBe("");
  });

  it("gives every genre drive steps that parse and criteria", () => {
    for (const spec of GAME_GENRES) {
      expect(spec.criteria.length, spec.id).toBeGreaterThan(1);
      expect(spec.checks.length, spec.id).toBeGreaterThan(1);
      expect(spec.playtest.length, spec.id).toBeGreaterThan(2);
    }
  });

  it("swaps the generic drive for the genre drive and keeps the restart tail", () => {
    const base = defaultGamePlaytestSteps(PLAYABLE);
    expect(genreAwarePlaytestSteps(PLAYABLE)).toEqual(base);
    const steps = genreAwarePlaytestSteps(PLAYABLE, "platformer");
    expect(steps.slice(0, 4)).toEqual([
      "press ArrowRight",
      "press ArrowRight",
      "press ArrowRight",
      "press Space",
    ]);
    expect(steps.slice(-2)).toEqual(base.slice(4));
  });
});

describe("runtime report", () => {
  it("parses errors, stats before/after, and balance runs", () => {
    const text = report([
      "ok  press ArrowRight",
      "stats score=4 deaths=1 time=2.5",
      "stats before score=0 deaths=0 time=0.1",
      formatGameBalanceLine({ seed: 1, score: 2, deaths: 1, time: 2.2 }),
      formatGameBalanceLine({ seed: 2, score: 0, deaths: 0, time: 2.4 }),
      "runtime errors:",
      "  TypeError: enemy is undefined",
      "  ReferenceError: x is not defined",
    ]);
    const parsed = parseGameRuntimeReport(text)!;
    expect(parsed.live).toBe(true);
    expect(parsed.errors).toEqual([
      "TypeError: enemy is undefined",
      "ReferenceError: x is not defined",
    ]);
    expect(parsed.before).toEqual({ score: 0, deaths: 0, time: 0.1 });
    expect(parsed.after).toEqual({ score: 4, deaths: 1, time: 2.5 });
    expect(parsed.balance).toEqual([
      { seed: 1, score: 2, deaths: 1, time: 2.2 },
      { seed: 2, score: 0, deaths: 0, time: 2.4 },
    ]);
    expect(parsed.frozen).toBe(false);
    expect(gameRuntimeBroken(text)).toBe(true);
    expect(gameRuntimeFailReason(text)).toBe("runtime error");
  });

  it("calls a loop frozen when the drive did not move stats.time", () => {
    const text = report([
      "ok  press Space",
      "fail  expect stats.time>=2 — time is 0 after drive steps; HUD expect is not a playtest",
      "stats score=0 deaths=0 time=0",
      "stats before score=0 deaths=0 time=0",
    ]);
    expect(parseGameRuntimeReport(text)?.frozen).toBe(true);
    expect(gameRuntimeFailReason(text)).toBe("frozen loop");
    expect(gameRuntimeIssues(parseGameRuntimeReport(text)).blocking[0]).toMatch(/did not advance/);
  });

  it("ignores static reports and non-playwright text", () => {
    expect(gameRuntimeBroken(report(["runtime errors:", "  boom"], false))).toBe(false);
    expect(parseGameRuntimeReport("npm test passed")).toBeUndefined();
    expect(gameRuntimeFailReason(undefined)).toBeUndefined();
  });

  it("asks for stats() when the probe found none", () => {
    const issues = gameRuntimeIssues(parseGameRuntimeReport(report(["ok  press Space"])));
    expect(issues.blocking).toEqual([]);
    expect(issues.issues[0]).toMatch(/stats\(\) is missing/);
  });
});

describe("balance", () => {
  it("flags an opening that kills every seed within three seconds", () => {
    const issues = gameBalanceIssues([
      { seed: 0, score: 0, deaths: 1, time: 1.2 },
      { seed: 1, score: 0, deaths: 2, time: 2.1 },
      { seed: 2, score: 1, deaths: 1, time: 0.8 },
    ]);
    expect(issues.join("\n")).toMatch(/died within 3s/);
  });

  it("flags a real-time loop where nothing scores or fails, but not a turn-based one", () => {
    const runs = [
      { seed: 0, score: 0, deaths: 0, time: 2.5 },
      { seed: 1, score: 0, deaths: 0, time: 2.5 },
    ];
    expect(gameBalanceIssues(runs, { realtime: true }).join("\n")).toMatch(/no seeded run scored/);
    expect(gameBalanceIssues(runs, { realtime: false })).toEqual([]);
  });

  it("flags seeds that play out identically", () => {
    const runs = [0, 1, 2].map((seed) => ({ seed, score: 30, deaths: 0, time: 3 }));
    expect(gameBalanceIssues(runs).join("\n")).toMatch(/identically/);
  });

  it("needs at least two runs and passes a healthy spread", () => {
    expect(gameBalanceIssues([{ seed: 0, score: 0, deaths: 1, time: 0.5 }])).toEqual([]);
    expect(
      gameBalanceIssues(
        [
          { seed: 0, score: 3, deaths: 0, time: 3 },
          { seed: 1, score: 5, deaths: 1, time: 3.4 },
          { seed: 2, score: 1, deaths: 0, time: 3 },
        ],
        { realtime: true },
      ),
    ).toEqual([]);
  });
});

describe("art", () => {
  it("calls flat rectangles in a few colours programmer art", () => {
    const flat = `${PLAYABLE}<script>ctx.fillStyle="#000";ctx.fillRect(0,0,9,9);ctx.fillStyle="#fff";ctx.fillRect(1,1,2,2);</script>`;
    expect(looksGenericGameArt(flat)).toBe(true);
  });

  it("passes sprites, engine kits, and crafted vector art", () => {
    expect(looksGenericGameArt(`${PLAYABLE}<script>ctx.drawImage(img,0,0)</script>`)).toBe(false);
    expect(
      looksGenericGameArt(
        `${PLAYABLE}<script type=module>import "./vendor/boot-three.js"</script>`,
      ),
    ).toBe(false);
    const crafted = `${PLAYABLE}<script>const g=ctx.createLinearGradient(0,0,0,9);ctx.shadowBlur=8;ctx.arc(1,1,1,0,6);</script>`;
    expect(looksGenericGameArt(crafted)).toBe(false);
    expect(looksGenericGameArt("")).toBe(false);
  });
});

describe("GDD vs build", () => {
  const gdd = [
    "# Neon — one-page GDD",
    "",
    "## Fantasy",
    "",
    "A courier racing through a neon city.",
    "",
    "## Verbs",
    "",
    "- Dash, jump, and shoot",
    "",
    "## Fail",
    "",
    "Hit a drone and the run ends.",
  ].join("\n");

  it("reads verbs and skips filler words", () => {
    expect(gddVerbs(gdd)).toEqual(["dash", "jump", "shoot"]);
    expect(gddVerbs(livingGameGdd())).toEqual([]);
  });

  it("names verbs with no code path and a missing fail state", () => {
    const issues = gddBuildIssues(gdd, "<html><script>function jump(){}</script></html>");
    expect(issues[0]).toMatch(/"dash", "shoot"/);
    expect(issues[1]).toMatch(/no reachable fail state/);
    const built =
      "<script>function jump(){} function dash(){} fireBullet(); let deaths=0;</script>";
    expect(gddBuildIssues(gdd, built)).toEqual([]);
  });

  it("asks to fill an untouched template", () => {
    expect(gddBuildIssues(livingGameGdd(), PLAYABLE)[0]).toMatch(/still the template/);
    expect(gddBuildIssues(undefined, PLAYABLE)).toEqual([]);
  });
});

describe("game source", () => {
  it("lists local scripts and skips vendor kits and URLs", () => {
    const html =
      '<script src="./game.js"></script><script src="vendor/boot-three.js"></script><script src="https://cdn.x/a.js"></script><script src="src/levels.js?v=2"></script><script src="../x.js"></script>';
    expect(localGameScriptPaths(html)).toEqual(["game.js", "src/levels.js"]);
  });

  it("appends local scripts so a loop in game.js still counts as playable", async () => {
    const boot =
      '<!doctype html><html><body><canvas></canvas><script src="./game.js"></script></body></html>';
    const files: Record<string, string> = {
      "game.js": "addEventListener('keydown',()=>{}); let score=0; function restart(){}",
    };
    const source = await readGameSource(async (rel) => files[rel], boot);
    expect(source).toContain('data-locus-src="game.js"');
    expect(scoreGenerationEval({ id: "x", kind: "game", html: boot }).reason).toBe("unplayable");
    expect(scoreGenerationEval({ id: "x", kind: "game", html: source }).reason).not.toBe(
      "unplayable",
    );
  });
});

describe("reviewGame", () => {
  it("leads with blocking runtime errors and skips balance while broken", () => {
    const playtest = report([
      "stats score=0 deaths=1 time=0.5",
      "stats before score=0 deaths=0 time=0",
      "runtime errors:",
      "  TypeError: boom",
    ]);
    const review = reviewGame({ source: PLAYABLE, playtest, genre: "arcade" });
    expect(review.blocking[0]).toMatch(/TypeError: boom/);
    expect(review.issues.join("\n")).not.toMatch(/Balance/);
    const text = formatGameReviewNudge(review);
    expect(isGameReviewNudge(text)).toBe(true);
    expect(text).toMatch(/\[blocking\]/);
    expect(text).toMatch(/Fix the blocking items/);
  });

  it("collects balance, genre, art, and GDD findings on a running game", () => {
    const playtest = report([
      "stats score=0 deaths=1 time=1",
      "stats before score=0 deaths=0 time=0",
      formatGameBalanceLine({ seed: 1, score: 0, deaths: 1, time: 1.1 }),
      formatGameBalanceLine({ seed: 2, score: 0, deaths: 1, time: 0.9 }),
    ]);
    const review = reviewGame({
      source: PLAYABLE,
      playtest,
      genre: "arcade",
      gdd: livingGameGdd(),
    });
    const all = review.issues.join("\n");
    expect(review.blocking).toEqual([]);
    expect(all).toMatch(/died within 3s/);
    expect(all).toMatch(/Arcade: no sign of a difficulty ramp/);
    expect(all).toMatch(/programmer art/);
    expect(all).toMatch(/GDD.md is still the template/);
  });

  it("points styled and asset-linked games at their own art", () => {
    expect(reviewGame({ source: PLAYABLE, styled: true }).issues.join()).toMatch(
      /saved game style/,
    );
    expect(reviewGame({ source: PLAYABLE, linkedAssets: true }).issues.join()).toMatch(
      /vendor\/assets/,
    );
  });

  it("returns nothing for an empty canvas", () => {
    expect(reviewGame({ source: "" })).toEqual({ blocking: [], issues: [] });
  });
});

describe("shipping gate", () => {
  it("fails a juicy, playable game whose latest playtest threw", () => {
    const juicy = `${PLAYABLE}<script>new AudioContext();screenShake();</script>`;
    const broken = report(["stats score=0", "runtime errors:", "  TypeError: boom"]);
    expect(scoreGenerationEval({ id: "g", kind: "game", html: juicy }).passed).toBe(true);
    expect(
      scoreGenerationEval({ id: "g", kind: "game", html: juicy, playtest: broken }).reason,
    ).toBe("runtime error");
    expect(generationQualityNeedsHuman({ kind: "game", html: juicy, playtest: broken })).toMatch(
      /throws at runtime/,
    );
  });
});

describe("game scripts", () => {
  it("follows relative imports, once each, and leaves vendor kits out", async () => {
    const files: Record<string, string> = {
      "src/main.js":
        'import { THREE } from "../vendor/boot-three.js"; import "./player.js"; import("../levels.js");',
      "src/player.js": 'export { x } from "./main.js";',
      "levels.js": "export const levels = [];",
    };
    const html = '<script type="module" src="./src/main.js"></script>';
    const read = async (path: string) => files[path];
    expect(Object.keys(await readGameScripts(read, html))).toEqual([
      "src/main.js",
      "src/player.js",
      "levels.js",
    ]);
    const inline = '<script type="module">import "./levels.js";</script>';
    expect(Object.keys(await readGameScripts(read, inline))).toEqual(["levels.js"]);
  });
});

describe("variant ranking", () => {
  it("ranks playable, juicy, genre-complete, crafted builds highest", () => {
    const flat = scoreGameVariant({
      html: PLAYABLE,
      genre: "puzzle",
      playable: true,
      juicy: false,
    });
    const better = scoreGameVariant({
      html: `${PLAYABLE}<script>undo(); level++; ctx.createLinearGradient(); ctx.shadowBlur=4;</script>`,
      genre: "puzzle",
      playable: true,
      juicy: true,
    });
    expect(better).toBeGreaterThan(flat);
    expect(scoreGameVariant({ html: PLAYABLE, playable: false, juicy: true })).toBe(0);
  });

  it("puts a direction that crashes when played below a plainer one that runs", () => {
    const crashed = scoreGameVariant({
      html: `${PLAYABLE}<script>undo(); level++; ctx.createLinearGradient(); ctx.shadowBlur=4;</script>`,
      playable: true,
      juicy: true,
      playtest: report(["stats score=0", "runtime errors:", "  TypeError: boom"]),
    });
    const plain = scoreGameVariant({
      html: PLAYABLE,
      playable: true,
      juicy: false,
      playtest: report(["stats score=2 deaths=0 time=3"]),
    });
    expect(plain).toBeGreaterThan(crashed);
    expect(crashed).toBeGreaterThan(0);
  });
});

describe("composeGamePlaybook", () => {
  it("keeps every section in the stock playbook", () => {
    expect(GAME_PLAYBOOK).toMatch(/Prefer Canvas 2D or DOM/);
    expect(GAME_PLAYBOOK).toMatch(/boot-three\.js/);
    expect(GAME_PLAYBOOK).toMatch(/boot-phaser\.js/);
    expect(GAME_PLAYBOOK).toMatch(/_repo exists/);
    expect(GAME_PLAYBOOK).toMatch(/Design craft/);
    expect(isStockGamePlaybook(GAME_PLAYBOOK)).toBe(true);
    expect(isStockGamePlaybook("")).toBe(true);
    expect(isStockGamePlaybook("Custom")).toBe(false);
  });

  it("keeps only the render note for the kit and drops the repo note without a repo", () => {
    const three = composeGamePlaybook({ kitId: "three-starter" });
    expect(three).toMatch(/uses the Three\.js kit/);
    expect(three).not.toMatch(/Prefer Canvas 2D/);
    expect(three).not.toMatch(/boot-phaser/);
    expect(three).not.toMatch(/_repo exists/);
    const phaser = composeGamePlaybook({ kitId: "phaser", hasRepo: true });
    expect(phaser).toMatch(/uses the Phaser kit/);
    expect(phaser).toMatch(/_repo exists/);
    const pixel = composeGamePlaybook({ kitId: "pixel-pack", genre: "platformer" });
    expect(pixel).toMatch(/Prefer Canvas 2D/);
    expect(pixel).toMatch(/Platformer acceptance/);
    expect(pixel.length).toBeLessThan(GAME_PLAYBOOK.length);
  });
});
