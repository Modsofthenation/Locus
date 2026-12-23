import { describe, expect, it } from "vitest";
import {
  feelFromTune,
  looksLikeStudioChangeRequest,
  parseGameLastRun,
} from "./models/gameCanvas.js";
import { applyGameContentEdits } from "./models/gameContent.js";
import {
  changedGameFiles,
  fixFromRunPrompt,
  freezeGame,
  gameControlSupport,
  lastRunFromPlay,
  parseGameRun,
  summarizePlaytest,
} from "./models/gameRun.js";

describe("content edits", () => {
  const waves = JSON.stringify({
    version: 1,
    theme: "ice",
    waves: [{ id: "w1", boss: true, enemies: [{ kind: "bat", count: 2, speed: 9 }] }, { id: "w2" }],
  });

  it("keeps fields Locus does not know", () => {
    const next = JSON.parse(
      applyGameContentEdits(waves, "waves", [
        {
          op: "set",
          kind: "waves",
          id: "w1",
          field: "enemies",
          value: [{ from: 0, kind: "bat", count: 5 }],
        },
        { op: "set", kind: "rooms", id: "w1", field: "title", value: "ignored" },
      ]),
    );
    expect(next).toEqual({
      version: 1,
      theme: "ice",
      waves: [
        { id: "w1", boss: true, enemies: [{ kind: "bat", count: 5, speed: 9 }] },
        { id: "w2" },
      ],
    });
  });

  it("refuses to write when the row or the JSON is gone", () => {
    const edit = { op: "set", kind: "waves", id: "w9", field: "delayMs", value: 5 } as const;
    expect(() => applyGameContentEdits(waves, "waves", [edit])).toThrow(/no longer in waves.json/);
    expect(() => applyGameContentEdits("{", "waves", [edit])).toThrow(/not valid JSON/);
  });
});

describe("game runs", () => {
  it("drops anything that is not run data", () => {
    const run = parseGameRun({
      seed: "4",
      tape: ["Space@1+2", 7, { code: "x" }],
      stats: { score: "12", time: "soon" },
      errors: ["boom", null],
      shot: "<script>",
    });
    expect(run).toEqual({
      seed: 4,
      tape: ["Space@1+2"],
      stats: { score: 12, deaths: undefined, time: undefined, fps: undefined },
      errors: ["boom"],
      shot: undefined,
    });
  });

  it("writes one prompt from one run and still counts as a change request", () => {
    const run = parseGameRun({
      seed: 4,
      tape: Array.from({ length: 80 }, (_, i) => `Space@${i}+16`),
      stats: { score: 3, deaths: 1, time: 12.34 },
      errors: ["TypeError: x (game.js:4)"],
    })!;
    const prompt = fixFromRunPrompt({ run, note: "why did I die here?", feel: feelFromTune() });
    expect(prompt).toContain("What felt wrong: why did I die here?");
    expect(prompt).toContain("seed 4, score 3 · deaths 1 · 12.3s");
    expect(prompt).toContain("20 earlier ones are in the file");
    expect(prompt).toContain("TypeError: x (game.js:4)");
    expect(looksLikeStudioChangeRequest(prompt)).toBe(true);
    const saved = parseGameLastRun(JSON.parse(JSON.stringify(lastRunFromPlay(run, "too hard"))));
    expect(saved).toMatchObject({ source: "player", note: "too hard", score: 3, seed: 4 });
    expect(saved?.tape).toHaveLength(80);
  });
});

describe("control support", () => {
  it("lists only what the game reads", () => {
    const support = gameControlSupport(
      `<style data-locus-game-feel>:root{--fire: 3}</style><style>:root{--shake: 2}</style>
       <script>const g = css.getPropertyValue("--gravity"); const j = css.getPropertyValue('--jump');
       fetch("waves.json"); document.addEventListener("locus-game-start", go)</script>`,
    );
    expect(support).toEqual({
      feel: ["gravity", "jump"],
      extraFeel: [],
      content: ["waves"],
      start: true,
      stepBack: false,
    });
  });

  it("assumes every knob works when names are built at run time", () => {
    expect(gameControlSupport("css.getPropertyValue('--' + key)").feel).toHaveLength(6);
  });
});

describe("frozen versions", () => {
  it("inlines scripts and serves content from the snapshot", () => {
    const out = freezeGame({
      "index.html":
        '<!doctype html><html><head><script defer src="./game.js"></script></head><body><p>hi</p></body></html>',
      "game.js": 'const a = "$&</script>";',
      "waves.json": '{"waves":["</script>"]}',
    })!;
    expect(out).not.toMatch(/src=/);
    expect(out.indexOf("const a")).toBeGreaterThan(out.indexOf("<p>hi</p>"));
    expect(out).toContain('"$&<\\/script>"');
    expect(out).toContain("waves.json");
    expect(out.match(/<\/script>/g)).toHaveLength(2);
  });

  it("declines modules and scripts it has no copy of", () => {
    expect(
      freezeGame({ "index.html": '<script type="module" src="a.js"></script>' }),
    ).toBeUndefined();
    expect(freezeGame({ "index.html": '<script src="vendor/x.js"></script>' })).toBeUndefined();
    expect(freezeGame({})).toBeUndefined();
  });

  it("lists changed, added and removed files", () => {
    expect(changedGameFiles({ a: "1", b: "2", c: "3" }, { a: "1", b: "x", d: "4" }).sort()).toEqual(
      ["b", "c", "d"],
    );
  });
});

describe("playtest summary", () => {
  const head = "Playwright desktop 1280×800 (live)";
  it("passes with the bot's result", () => {
    expect(
      summarizePlaytest(
        `${head}\nok  press ArrowRight\nstats score=4 deaths=0 time=6\nstats before score=0 deaths=0 time=0`,
      ),
    ).toEqual({
      ok: true,
      headline: "Playtest passed",
      points: ["Bot run: score 4 · deaths 0 · 6s"],
    });
  });
  it("leads with errors, then a stuck clock, then failed steps", () => {
    const out = summarizePlaytest(
      `${head}\nfail  expect Score — not found\nfail  expect stats.time>=2 — time is 0 after drive steps; HUD expect is not a playtest\nstats score=0 deaths=0 time=0\nruntime errors:\n  TypeError: boom`,
    );
    expect(out.ok).toBe(false);
    expect(out.points).toEqual([
      "Error: TypeError: boom",
      "The game clock never moved, so the loop may not have started.",
      "Step failed: expect Score — not found",
    ]);
  });
  it("says when no browser ran the game", () => {
    expect(
      summarizePlaytest(
        "Playwright desktop 1280×800 (static)\nfail  press ArrowRight — markup only — live browser required\nInstall Chrome",
      ),
    ).toEqual({
      ok: false,
      notRun: true,
      headline: "Playtest did not run the game",
      points: ["Install Chrome"],
    });
  });
});
