import { describe, expect, it } from "vitest";
import {
  GAME_BALANCE_RUNS,
  type AgentSession,
  type ChatMessage,
  type ToolCall,
} from "@locus/shared";
import {
  gameBalanceSeeds,
  gameBalanceSteps,
  gameVariantRankNote,
  latestGamePlaytest,
  studioGameReview,
  wantsGameBalance,
  wroteGameSource,
} from "./gameReview.js";

function call(name: string, args: Record<string, unknown>, result?: string): ToolCall {
  return { id: `${name}-${Math.random()}`, name, arguments: args, result } as ToolCall;
}

function msg(role: ChatMessage["role"], toolCalls: ToolCall[] = []): ChatMessage {
  return { id: `m-${Math.random()}`, role, content: "", createdAt: "2026-01-01", toolCalls };
}

function session(partial: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "g1",
    title: "Game",
    kind: "design",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    status: "running",
    os: "ubuntu",
    templateId: "docker",
    runtime: "docker",
    messages: [],
    ...partial,
  } as AgentSession;
}

const writeCanvas = call("file_write", { path: "/workspace/index.html", content: "<html></html>" });
const writeGameJs = call("file_write", { path: "game.js", content: "loop()" });
const writeVendor = call("file_write", { path: "vendor/phaser.js", content: "" });
const look = (report: string) => call("playwright", { steps: ["press Space"] }, report);

const PLAYABLE = `<!DOCTYPE html><html><body><canvas id="c"></canvas><button id="restart">Restart</button>
<script>
let score = 0, lives = 3, speed = 1;
addEventListener("keydown", (e) => { if (e.key === "ArrowRight") score++; });
function update(dt) { speed += dt * 0.01; if (lives <= 0) gameOver(); }
function gameOver() { document.body.dataset.state = "game over"; }
window.__locusGame = { stats: () => ({ score, deaths: 3 - lives, time: performance.now() / 1000 }) };
</script></body></html>`;

describe("game review: game source writes", () => {
  it("counts the canvas and local scripts, not vendor files", () => {
    expect(wroteGameSource(writeCanvas)).toBe(true);
    expect(wroteGameSource(writeGameJs)).toBe(true);
    expect(wroteGameSource(writeVendor)).toBe(false);
    expect(
      wroteGameSource(call("apply_patch", { patch: "*** Update File: game.js\n@@\n-a\n+b" })),
    ).toBe(true);
  });
});

describe("game review: playtest staleness", () => {
  it("uses the playtest after the last game-source write this turn", () => {
    const messages = [
      msg("user"),
      msg("assistant", [writeCanvas, look("first")]),
      msg("assistant", [writeGameJs]),
    ];
    expect(latestGamePlaytest(messages)).toBeUndefined();
    messages.push(msg("assistant", [look("second")]));
    expect(latestGamePlaytest(messages)).toBe("second");
  });

  it("ignores playtests from an earlier turn", () => {
    expect(latestGamePlaytest([msg("assistant", [look("old")]), msg("user")])).toBeUndefined();
  });

  it("wants balance once per game-source change", () => {
    const balanced = look("live\nbalance seed=1 score=3 deaths=1 time=5");
    expect(wantsGameBalance([msg("user"), msg("assistant", [writeCanvas])])).toBe(true);
    expect(wantsGameBalance([msg("user"), msg("assistant", [writeCanvas, balanced])])).toBe(false);
    expect(
      wantsGameBalance([msg("user"), msg("assistant", [writeCanvas, balanced, writeGameJs])]),
    ).toBe(true);
  });

  it("seeds the extra balance runs after the main run", () => {
    expect(gameBalanceSeeds(10)).toHaveLength(GAME_BALANCE_RUNS - 1);
    expect(gameBalanceSeeds(10)[0]).toBe(11);
    expect(gameBalanceSteps("match-3").length).toBeGreaterThan(0);
    expect(gameBalanceSteps(undefined)).toContain("press Space");
  });
});

describe("game review: studio review", () => {
  it("skips an empty canvas", async () => {
    expect(await studioGameReview(async () => "", session(), "  ")).toBeUndefined();
  });

  it("reads local scripts and blocks on runtime errors from the latest playtest", async () => {
    const files: Record<string, string> = { "game.js": "throw new Error('boom')" };
    const read = async (path: string) => {
      const body = files[path.replace(/^\/workspace\//, "")];
      if (body == null) throw new Error("missing");
      return body;
    };
    const s = session({
      messages: [
        msg("user"),
        msg("assistant", [
          writeCanvas,
          look("Playwright (live) phone\nruntime errors:\n  TypeError: player is undefined"),
        ]),
      ],
    });
    const html = `${PLAYABLE}<script src="game.js"></script>`;
    const got = await studioGameReview(read, s, html);
    expect(got).toBeDefined();
    expect(got?.source).toContain('data-locus-src="game.js"');
    expect(got?.review.blocking.join("\n")).toMatch(/player is undefined/);
    expect(got?.detail).toMatch(/^Game review after the playtest:/);
  });

  it("ranks explored directions once all three exist", async () => {
    const dry = "<html><body><p>Coming soon</p></body></html>";
    const files: Record<string, string> = {
      ".locus-variants/direction-1.html": dry,
      ".locus-variants/direction-2.html": PLAYABLE,
    };
    const read = async (path: string) => {
      const body = files[path];
      if (body == null) throw new Error("missing");
      return body;
    };
    expect(await gameVariantRankNote(read, session())).toBeUndefined();
    files[".locus-variants/direction-3.html"] = dry;
    const note = await gameVariantRankNote(read, session());
    expect(note).toMatch(/^Direction ranking/);
    expect(note).toMatch(/Copy direction-2 to \/workspace\/index\.html/);
    const rows = note?.split("\n").filter((line) => line.startsWith("- ")) ?? [];
    expect(rows[0]).toMatch(/^- direction-2:/);
  });

  it("ranks a direction that breaks when played below one that runs", async () => {
    const juicy = `${PLAYABLE}<script>new AudioContext();screenShake();</script>`;
    const read = async (path: string) =>
      path.endsWith("direction-1.html")
        ? juicy
        : path.startsWith(".locus-variants/")
          ? PLAYABLE
          : undefined;
    const note = await gameVariantRankNote(read, session(), async (id) =>
      id === "direction-1"
        ? "Playwright (live) phone\nruntime errors:\n  TypeError: boom"
        : "Playwright (live) phone\nstats score=2 deaths=0 time=3",
    );
    expect(note).toMatch(/each one played in a browser/);
    const rows = note?.split("\n").filter((line) => line.startsWith("- ")) ?? [];
    expect(rows[2]).toMatch(/^- direction-1:.*breaks when played/);
  });
});
