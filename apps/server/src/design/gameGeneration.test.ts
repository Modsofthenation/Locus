import { afterEach, describe, expect, it } from "vitest";
import {
  GAME_CONTENT_FILES,
  GAME_STYLE_FORMAT,
  DEFAULT_DESIGN_PALETTE,
  type AgentSession,
  type LocusConfig,
} from "@locus/shared";
import { createApp } from "../app.js";
import { Hub } from "../core/hub.js";
import { SessionService } from "../session/sessions.js";
import { JsonStore } from "../core/store.js";
import { MockHypervisor } from "@locus/hypervisor";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const cleanup: string[] = [];

afterEach(() => {
  cleanup.length = 0;
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "locus-gg-"));
  cleanup.push(dir);
  const store = new JsonStore(dir);
  await store.init();
  const hypervisor = new MockHypervisor(dir);
  const hub = new Hub();
  const sessions = new SessionService(store, hypervisor, hub);
  const app = createApp({ store, sessions, hypervisor });
  return { dir, store, app, sessions };
}

async function createGame(
  app: ReturnType<typeof createApp>,
  extra: Record<string, unknown> = {},
): Promise<AgentSession> {
  const config = (await (await app.request("/api/config")).json()) as LocusConfig;
  const res = await app.request("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      os: "ubuntu",
      templateId: config.templates.find((t) => t.os === "ubuntu")!.id,
      kind: "game",
      providerId: config.providers[0]!.id,
      model: config.providers[0]!.defaultModel,
      startVm: false,
      title: "Arena",
      designSystemId: "three-starter",
      ...extra,
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as AgentSession;
}

const PAGE =
  '<!doctype html><html><body><canvas></canvas><script src="./game.js"></script></body></html>';

async function writeGame(dir: string, id: string, files: Record<string, string | Buffer>) {
  for (const [rel, body] of Object.entries(files)) {
    const path = join(dir, "docker-workspaces", id, rel);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }
}

const post = (body: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("shared builds and tester feedback", () => {
  type Link = { token: string; outdated: boolean };

  it("keeps serving the shared build until it is updated, and stops when turned off", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    const link = `/api/sessions/${session.id}/play-link`;
    await writeGame(ctx.dir, session.id, {
      "index.html": PAGE,
      "game.js": "one",
      ".env": "SECRET=1",
    });
    const first = (await (await ctx.app.request(link)).json()) as Link;
    expect(first.outdated).toBe(false);

    await writeGame(ctx.dir, session.id, { "game.js": "two" });
    const play = (rel: string) => ctx.app.request(`/play/${first.token}/${rel}`);
    expect(await (await play("game.js")).text()).toBe("one");
    expect((await play(".env")).status).toBe(404);
    const again = (await (await ctx.app.request(link)).json()) as Link;
    expect(again).toMatchObject({ token: first.token, outdated: true });

    const updated = (await (await ctx.app.request(link, { method: "POST" })).json()) as Link;
    expect(updated).toMatchObject({ token: first.token, outdated: false });
    expect(await (await play("game.js")).text()).toBe("two");

    expect((await ctx.app.request(link, { method: "DELETE" })).status).toBe(200);
    expect((await play("game.js")).status).toBe(404);
    expect((await play("booth")).status).toBe(404);
    const renewed = (await (await ctx.app.request(link)).json()) as Link;
    expect(renewed.token).not.toBe(first.token);
  });

  it("lists feedback with the build it was about, and marks it done", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    await writeGame(ctx.dir, session.id, {
      "index.html": PAGE,
      ".locus-game/studio.json": JSON.stringify({
        version: 1,
        booth: [{ at: "2026-01-01T00:00:00.000Z", note: "from an older Locus" }],
      }),
    });
    const { token } = (await (
      await ctx.app.request(`/api/sessions/${session.id}/play-link`)
    ).json()) as Link;
    const sent = { note: "stuck", tape: ["Space@0+4"], done: true, build: "forged", id: "forged" };
    await Promise.all(
      ["a", "b", "c"].map((name) =>
        ctx.app.request(`/play/${token}/booth`, post({ ...sent, handle: name })),
      ),
    );
    const url = `/api/sessions/${session.id}/game-feedback`;
    type Feedback = { build: string; notes: Array<Record<string, unknown> & { id: string }> };
    const listed = (await (await ctx.app.request(url)).json()) as Feedback;
    expect(listed.notes.map((note) => note.note)).toEqual([
      "from an older Locus",
      "stuck",
      "stuck",
      "stuck",
    ]);
    expect(listed.notes[1]).toMatchObject({ build: listed.build, tape: ["Space@0+4"] });
    expect(listed.notes[1]?.done).toBeUndefined();
    expect(listed.notes[1]?.id).not.toBe("forged");

    const marked = await ctx.app.request(
      `${url}/${listed.notes[1]!.id}`,
      post({ done: true }, "PATCH"),
    );
    const after = (await marked.json()) as Feedback;
    expect(after.notes.map((note) => Boolean(note.done))).toEqual([false, true, false, false]);
    expect((await ctx.app.request(`${url}/nope`, post({}, "PATCH"))).status).toBe(404);
  });

  it("brings back every file of a pinned build", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    const root = join(ctx.dir, "docker-workspaces", session.id);
    const url = `/api/sessions/${session.id}/design/variants`;
    await writeGame(ctx.dir, session.id, { "index.html": PAGE, "src/game.js": "one" });
    const pinned = (await (
      await ctx.app.request(url, post({ name: "Good one", keepActive: true }))
    ).json()) as AgentSession;
    const id = pinned.designVariants!.at(-1)!.id;
    await writeGame(ctx.dir, session.id, {
      "index.html": `${PAGE}<!-- two -->`,
      "src/game.js": "two",
    });
    expect((await ctx.app.request(`${url}/${id}/activate`, post({}))).status).toBe(200);
    expect(await readFile(join(root, "src/game.js"), "utf8")).toBe("one");
    expect(await readFile(join(root, "index.html"), "utf8")).toBe(PAGE);
  });

  it("exports every game file and none of the private ones", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    const shipped = ["src/main.js", "art/hero.webp", "art/bg.jpg", "fonts/a.woff2", "m/ship.glb"];
    const kept = [
      ".locus-game/studio.json",
      ".locus-game/last-run.json",
      ".locus-variants/direction-1.html",
      "node_modules/x/index.js",
      "package.json",
    ];
    await writeGame(ctx.dir, session.id, {
      "index.html": PAGE,
      ...Object.fromEntries([...shipped, ...kept].map((rel) => [rel, `{"file":"${rel}"}`])),
    });
    const pack = (await (
      await ctx.app.request(`/api/sessions/${session.id}/game-export`)
    ).json()) as { zipBase64: string };
    const zip = Buffer.from(pack.zipBase64, "base64").toString("latin1");
    for (const rel of shipped) expect(zip, rel).toContain(rel);
    for (const rel of kept) expect(zip, rel).not.toContain(rel);
  });

  it("puts back art and removes new files when a turn is undone, and can redo it", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    const turn = `/api/sessions/${session.id}/game-turn`;
    const root = join(ctx.dir, "docker-workspaces", session.id);
    const read = (rel: string) => readFile(join(root, rel), "utf8").catch(() => null);
    const change = async () =>
      (await (await ctx.app.request(turn)).json()) as { saved: boolean; paths: string[] };
    await writeGame(ctx.dir, session.id, {
      "index.html": PAGE,
      "game.js": "one",
      "art/hero.png": "old art",
      "NOTES.md": "mine",
    });
    await ctx.sessions.design.rememberGameTurn(session);
    expect(await change()).toEqual({ saved: false, paths: [] });

    await writeGame(ctx.dir, session.id, {
      "game.js": "two",
      "art/hero.png": "new art",
      "art/boss.png": "boss",
    });
    expect((await change()).paths).toEqual(["art/boss.png", "art/hero.png", "game.js"]);
    const undo = () => ctx.app.request(`${turn}/revert`, { method: "POST" });
    expect((await undo()).status).toBe(200);
    expect(await read("game.js")).toBe("one");
    expect(await read("art/hero.png")).toBe("old art");
    expect(await read("art/boss.png")).toBeNull();
    expect(await read("NOTES.md")).toBe("mine");

    expect((await undo()).status).toBe(200);
    expect(await read("game.js")).toBe("two");
    expect(await read("art/boss.png")).toBe("boss");

    // A turn that changes nothing is not reported as a change.
    await ctx.sessions.design.rememberGameTurn(session);
    expect(await change()).toEqual({ saved: true, paths: [] });
  });

  it("serves the earlier art beside the new one", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    await writeGame(ctx.dir, session.id, { "index.html": PAGE, "art/hero.png": "old art" });
    await ctx.sessions.design.rememberGameTurn(session);
    await writeGame(ctx.dir, session.id, { "art/hero.png": "new art" });
    const versions = { before: { "index.html": PAGE }, after: { "index.html": PAGE } };
    await ctx.app.request(`/api/sessions/${session.id}/game-compare`, post(versions, "PUT"));
    const base = `/api/sessions/${session.id}/canvas-files/.locus-version`;
    const text = async (rel: string) => (await ctx.app.request(`${base}/${rel}`)).text();
    expect(await text("before/art/hero.png")).toBe("old art");
    expect(await text("after/art/hero.png")).toBe("new art");
  });

  it("does not treat a pinned build as the one on the canvas", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    await writeGame(ctx.dir, session.id, { "index.html": PAGE });
    await ctx.app.request(
      `/api/sessions/${session.id}/design/variants`,
      post({ name: "Alpha", id: "alpha", keepActive: true }),
    );
    await ctx.sessions.design.syncExploredVariants(session.id);
    const after = await ctx.sessions.get(session.id);
    expect(after?.designVariants?.map((row) => row.name)).toEqual(["Alpha"]);
    expect(after?.activeVariantId).toBeUndefined();
  });

  it("limits what a play link can send", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    await writeGame(ctx.dir, session.id, { "index.html": PAGE });
    const link = (await (
      await ctx.app.request(`/api/sessions/${session.id}/play-link`)
    ).json()) as Link;
    const booth = `/play/${link.token}/booth`;
    const big = await ctx.app.request(booth, post({ note: "x".repeat(200_000) }));
    expect(big.status).toBe(413);
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) {
      codes.push((await ctx.app.request(booth, post({ note: `note ${i}` }))).status);
    }
    expect(codes[0]).toBeLessThan(300);
    expect(codes.at(-1)).toBe(429);
  });

  it("serves two versions of a module game beside each other", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    await writeGame(ctx.dir, session.id, { "index.html": PAGE, "vendor/lib.js": "lib" });
    const saved = await ctx.app.request(
      `/api/sessions/${session.id}/game-compare`,
      post(
        {
          before: { "index.html": PAGE, "src/a.js": "old", "../../x.js": "no" },
          after: { "index.html": PAGE, "src/a.js": "new" },
        },
        "PUT",
      ),
    );
    expect(saved.status).toBe(200);
    const base = `/api/sessions/${session.id}/canvas-files/.locus-version`;
    const text = async (rel: string) => (await ctx.app.request(`${base}/${rel}`)).text();
    expect(await text("before/src/a.js")).toBe("old");
    expect(await text("after/src/a.js")).toBe("new");
    expect(await text("before/vendor/lib.js")).toBe("lib");
    expect(await text("before/")).toContain(`${base}/before/`);
  });
});

describe("games generation API", () => {
  it("creates a game style, applies it, and lands content plus the Three kit", async () => {
    const ctx = await setup();
    const created = await ctx.app.request("/api/game-styles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Neon tile",
        summary: "Night market",
        guidelines: "Hard pixels.",
        tilePx: 16,
        hud: "arcade",
        juice: "crunchy",
        palette: DEFAULT_DESIGN_PALETTE,
      }),
    });
    expect(created.status).toBe(201);
    const style = (await created.json()) as { id: string; name: string };
    await ctx.app.request(`/api/game-styles/${style.id}/default`, { method: "POST" });

    const session = await createGame(ctx.app);
    expect(session.kind).toBe("game");
    expect(session.gameStyleId).toBe(style.id);
    expect(session.designSystemId).toBe("three-starter");

    const root = join(ctx.dir, "docker-workspaces", session.id);
    const brief = await readFile(join(root, "GAME.md"), "utf8");
    expect(brief).toMatch(/Neon tile/);
    expect(brief).toMatch(/Hard pixels/);
    expect(await readFile(join(root, GAME_CONTENT_FILES.rooms), "utf8")).toContain('"start"');
    expect(await readFile(join(root, GAME_CONTENT_FILES.waves), "utf8")).toContain('"w1"');
    expect(await readFile(join(root, GAME_CONTENT_FILES.deck), "utf8")).toContain('"strike"');
    expect(await readFile(join(root, "GDD.md"), "utf8")).toMatch(/one-page GDD/);
    expect(await readFile(join(root, "vendor/boot-three.js"), "utf8")).toContain("three.module.js");

    const imported = await ctx.app.request("/api/game-styles/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: JSON.stringify({
          format: GAME_STYLE_FORMAT,
          version: 1,
          style: { name: "Imported neon", juice: "floaty" },
        }),
        filename: "neon.locus-game-style.json",
      }),
    });
    expect(imported.status).toBe(201);
    expect(((await imported.json()) as { juice: string }).juice).toBe("floaty");
  });

  it("mints a play link and serves the canvas without /api auth", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app, { designSystemId: "phaser" });
    const empty = await ctx.app.request(`/api/sessions/${session.id}/play-link`);
    expect(empty.status).toBe(400);
    expect(await empty.text()).toContain("no game to share yet");
    await writeGame(ctx.dir, session.id, { "index.html": PAGE });
    const minted = await ctx.app.request(`/api/sessions/${session.id}/play-link`);
    expect(minted.status).toBe(200);
    const link = (await minted.json()) as { token: string; url: string; lanUrls: string[] };
    expect(link.token).toMatch(/^pl_/);
    expect(link.url).toContain(`/play/${link.token}/`);
    expect(Array.isArray(link.lanUrls)).toBe(true);

    const page = await ctx.app.request(`/play/${link.token}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("data-locus-play-booth");
    const missing = await ctx.app.request("/play/pl_nope/");
    expect(missing.status).toBe(404);

    const boot = await ctx.app.request(`/play/${link.token}/vendor/boot-phaser.js`);
    expect(boot.status).toBe(200);
    expect(await boot.text()).toContain("phaser.esm.js");
  });

  it("queues an SFX generate on the game and rejects a bad kind", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app, { designSystemId: "" });
    const bad = await ctx.app.request(`/api/sessions/${session.id}/generate-asset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "cutscene" }),
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);

    const sfx = await ctx.app.request(`/api/sessions/${session.id}/generate-asset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "sfx" }),
    });
    expect(sfx.status).toBe(201);
    const body = (await sfx.json()) as { game: AgentSession; asset?: AgentSession };
    expect(body.asset).toBeUndefined();
    expect(body.game.id).toBe(session.id);
  });

  it("stores a play-booth note and splits the loop into game.js", async () => {
    const ctx = await setup();
    const session = await createGame(ctx.app);
    await writeGame(ctx.dir, session.id, { "index.html": PAGE });
    const minted = await ctx.app.request(`/api/sessions/${session.id}/play-link`);
    const link = (await minted.json()) as { token: string };
    const emptyScores = await ctx.app.request(`/play/${link.token}/scores`);
    expect(emptyScores.status).toBe(200);
    expect(((await emptyScores.json()) as { scores: unknown[] }).scores).toEqual([]);
    const booth = await ctx.app.request(`/play/${link.token}/booth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        note: "died on the straight",
        seed: 2,
        tape: ["ArrowUp@0+40"],
        score: 18,
        handle: "Ada",
      }),
    });
    expect(booth.status).toBe(200);
    const scored = (await booth.json()) as { scores: Array<{ score: number; handle?: string }> };
    expect(scored.scores[0]).toMatchObject({ score: 18, handle: "Ada" });
    const listed = await ctx.app.request(`/play/${link.token}/scores`);
    expect(((await listed.json()) as { scores: Array<{ score: number }> }).scores[0]?.score).toBe(
      18,
    );
    const root = join(ctx.dir, "docker-workspaces", session.id);
    // The agent, an export and the desktop's own studio saves must not reach tester notes.
    await expect(readFile(join(root, ".locus-game/studio.json"), "utf8")).rejects.toThrow();

    await writeFile(
      join(root, "index.html"),
      `<!doctype html><html><body><canvas></canvas><script>
function loop(){ var score = 0; addEventListener("keydown", function(){ score += 1; }); }
loop();
</script></body></html>`,
    );
    const split = await ctx.app.request(`/api/sessions/${session.id}/game/split`, {
      method: "POST",
    });
    expect(split.status).toBe(200);
    expect(await readFile(join(root, "game.js"), "utf8")).toContain("function loop");
    expect(await readFile(join(root, "index.html"), "utf8")).toContain('src="./game.js"');
  });
});
