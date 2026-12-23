import { act, useReducer } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, VmInstance } from "@locus/shared";
import { DesignCanvas } from "./DesignCanvas";
import { canvasFrameDoc } from "@/lib/canvasFrame";
import { api } from "@/lib/api";
import { Store, initialState, reducer, type Action } from "@/state/store";

const files: Record<string, string> = {};

vi.mock("@/lib/api", () => ({
  api: {
    canvas: vi.fn(async () => ({ html: files["index.html"] ?? null, path: "index.html" })),
    workspaceFile: vi.fn(async (_id: string, path: string) => {
      if (files[path] == null) throw new Error("missing");
      return { path, content: files[path] };
    }),
    saveWorkspaceFile: vi.fn(async (_id: string, path: string, content: string) => {
      files[path] = content;
      return { path };
    }),
    chat: vi.fn(async () => ({ ok: true })),
    execTool: vi.fn(),
    patchSession: vi.fn(async (_id: string, patch: object) => ({ ...game, ...patch })),
    designHistory: vi.fn(async () => ({ steps: [], at: -1 })),
    saveDesignHistory: vi.fn(async () => undefined),
    gameStyles: vi.fn(async () => []),
    assetStyles: vi.fn(async () => []),
    designSystems: vi.fn(async () => []),
    ingestAssetPack: vi.fn(async () => null),
    gameTurnChange: vi.fn(async () => ({ saved: false, paths: [] as string[] })),
    revertGameTurn: vi.fn(),
    previewHttpUrl: () => "",
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stamp = { createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
const game: AgentSession = {
  id: "g1",
  title: "Arcade",
  kind: "game",
  os: "ubuntu",
  templateId: "ubuntu-24.04",
  runtime: "docker",
  providerId: "p",
  model: "m",
  status: "idle",
  vmId: "v1",
  messages: [],
  ...stamp,
};
const vm: VmInstance = {
  id: "v1",
  sessionId: "g1",
  templateId: "ubuntu-24.04",
  os: "ubuntu",
  name: "Game",
  status: "ready",
  runtime: "docker",
  diskPath: "/tmp/ws",
  ...stamp,
};
const page = (body: string) =>
  `<html><body><canvas></canvas><p>Score 0</p><script>const g = css.getPropertyValue("--gravity");${body}</script></body></html>`;

describe("DesignCanvas games", () => {
  let root: Root;
  let host: HTMLDivElement;
  let dispatch: (action: Action) => void;

  function App() {
    const [state, send] = useReducer(reducer, {
      ...initialState,
      section: "games" as const,
      selectedId: "g1",
      sessions: [game],
      vms: [vm],
      vmCollapsed: false,
    });
    dispatch = send;
    return (
      <Store.Provider value={{ state, dispatch: send }}>
        <DesignCanvas />
      </Store.Provider>
    );
  }

  const flush = () =>
    act(async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((btn) => btn.textContent === label);
  async function click(label: string) {
    expect(button(label), label).toBeTruthy();
    act(() => button(label)!.click());
    await flush();
  }
  const frame = () => host.querySelector<HTMLIFrameElement>('iframe[title="Design canvas"]')!;
  async function fromGame(data: Record<string, unknown>) {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data, source: frame().contentWindow }));
    });
    await flush();
  }
  async function turn(change: Record<string, string>) {
    act(() => dispatch({ type: "session", session: { ...game, status: "running" } }));
    await flush();
    Object.assign(files, change);
    if (change["index.html"]) {
      act(() => dispatch({ type: "canvas", sessionId: "g1", html: change["index.html"]! }));
    }
    act(() => dispatch({ type: "session", session: { ...game, status: "idle" } }));
    await flush();
  }

  beforeEach(async () => {
    for (const path of Object.keys(files)) delete files[path];
    files["index.html"] = page("v1()");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<App />));
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  it("changes feel without reloading the page or restarting anything else", async () => {
    const doc = canvasFrameDoc(frame());
    const node = frame();
    const post = vi.spyOn(node.contentWindow!, "postMessage");
    act(() => dispatch({ type: "session", session: { ...game, designTune: { gravity: 111 } } }));
    await flush();
    expect(frame()).toBe(node);
    expect(canvasFrameDoc(frame())).toBe(doc);
    const types = post.mock.calls.map((call) => (call[0] as { type: string }).type);
    expect(types).toContain("locus-game-feel");
    expect(types).not.toContain("locus-game-seed");
    expect(types).not.toContain("locus-game-resume");
  });

  it("leaves Play when the game reports Esc", async () => {
    await click("Play");
    expect(host.querySelector(".is-play-mode")).toBeTruthy();
    await fromGame({ type: "locus-game-exit" });
    expect(host.querySelector(".is-play-mode")).toBeNull();
  });

  it("shows a crash and clears it when the new page reports none", async () => {
    await fromGame({ type: "locus-game-errors", errors: ["TypeError: boom (game.js:4)"] });
    expect(host.querySelector(".game-bar[role='alert']")?.textContent).toContain(
      "TypeError: boom (game.js:4)",
    );
    await fromGame({ type: "locus-game-errors", errors: [] });
    expect(host.querySelector(".game-bar[role='alert']")).toBeNull();
  });

  it("says why an iterate request failed", async () => {
    vi.mocked(api.chat).mockRejectedValueOnce(new Error("Provider is offline"));
    await click("Soften");
    expect(host.textContent).toContain("Provider is offline");
  });

  it("sends the operator's own run with Fix this", async () => {
    const post = vi.spyOn(frame().contentWindow!, "postMessage");
    act(() => button("Fix this")!.click());
    const ask = post.mock.calls
      .map((call) => call[0] as { type: string; id?: string })
      .find((data) => data.type === "locus-game-capture");
    expect(ask).toBeTruthy();
    await fromGame({
      type: "locus-game-captured",
      id: ask!.id,
      seed: 6,
      stats: { score: 3, deaths: 1, time: 9.5 },
      tape: ["Space@100+40", "ArrowRight@120+900"],
      errors: [],
      shot: "aGk=",
    });
    expect(host.querySelector(".game-fix")?.textContent).toContain("seed 6");
    act(() => host.querySelector<HTMLFormElement>(".game-fix")!.requestSubmit());
    await flush();
    expect(api.chat).toHaveBeenCalledWith(
      "g1",
      expect.stringMatching(/Fix from my run[\s\S]*seed 6, score 3[\s\S]*Space@100\+40/),
      { attachments: [expect.objectContaining({ contentBase64: "aGk=" })] },
    );
    expect(JSON.parse(files[".locus-game/last-run.json"]!)).toMatchObject({
      source: "player",
      seed: 6,
      tape: ["Space@100+40", "ArrowRight@120+900"],
    });
    expect(host.querySelector(".game-fix")).toBeNull();
  });

  it("keeps the bot's inputs with the bot's report", async () => {
    await fromGame({ type: "locus-game-tape", keys: ["KeyQ"], tape: ["KeyQ@1+40"], seed: 0 });
    vi.mocked(api.execTool).mockResolvedValue({
      ok: false,
      output: "Playwright desktop 1280×800 (live)\nfail  expect Score — not found",
    } as Awaited<ReturnType<typeof api.execTool>>);
    await click("Playtest");
    const run = JSON.parse(files[".locus-game/last-run.json"]!);
    expect(run.source).toBe("bot");
    expect(run.tape).not.toContain("KeyQ@1+40");
    expect(run.tape).toContain("ArrowRight");
    expect(host.querySelector(".game-playtest strong")?.textContent).toMatch(/^Playtest/);
    await click("Fix it");
    expect(vi.mocked(api.chat).mock.calls.at(-1)?.[1]).not.toContain("KeyQ");
  });

  it("holds a finished turn until the player loads it", async () => {
    await click("Play");
    const node = frame();
    await turn({ "index.html": page("v2()") });
    expect(frame()).toBe(node);
    expect(canvasFrameDoc(frame())).toContain("v1()");
    expect(host.textContent).toContain("New version ready.");
    await click("Load");
    expect(host.textContent).not.toContain("New version ready.");
    const docs = [...host.querySelectorAll<HTMLIFrameElement>('iframe[title="Design canvas"]')];
    expect(docs.some((row) => canvasFrameDoc(row).includes("v2()"))).toBe(true);
  });

  it("holds a turn that only changed a script file", async () => {
    await turn({
      "index.html": page("").replace("</body>", '<script src="game.js"></script></body>'),
      "game.js": "one()",
    });
    await click("Play");
    await turn({ "game.js": "two()" });
    expect(host.textContent).toContain("New version ready.");
  });

  it("offers compare, revert and undo after a turn", async () => {
    const v1 = files["index.html"]!;
    const v2 = page("v2()");
    await turn({ "index.html": v2 });
    expect(host.textContent).toContain("The agent changed the game.");
    await click("Compare");
    const sides = [...host.querySelectorAll("[data-testid='game-compare'] iframe")];
    expect(sides).toHaveLength(2);
    await click("Revert");
    expect(files["index.html"]).toBe(v1);
    expect(host.textContent).toContain("You are back on the earlier version.");
    await click("Bring the change back");
    expect(files["index.html"]).toBe(v2);
    await click("Keep");
    expect(host.textContent).not.toContain("The agent changed the game.");
  });

  it("reports art changes and has the server put everything back", async () => {
    vi.mocked(api.gameTurnChange).mockResolvedValueOnce({
      saved: true,
      paths: ["art/hero.png", "index.html"],
    });
    const before = files["index.html"]!;
    await turn({ "index.html": page("v2()") });
    const bar = () => host.querySelector(".game-bar")?.textContent ?? "";
    expect(bar()).toContain("art/hero.png");
    expect(bar()).not.toContain("not art or sound");
    vi.mocked(api.revertGameTurn).mockImplementationOnce(async () => {
      files["index.html"] = before;
      return { html: before, paths: ["art/hero.png", "index.html"] };
    });
    await click("Revert");
    expect(api.revertGameTurn).toHaveBeenCalledWith("g1");
    expect(api.saveWorkspaceFile).not.toHaveBeenCalled();
    expect(bar()).toContain("back on the earlier version");
    expect(button("Bring the change back")).toBeTruthy();
  });

  it("shows only the knobs the game reads and offers to wire the rest", async () => {
    await click("Tune");
    const note = host.querySelector(".game-feel-hidden");
    expect(note?.textContent).toContain("This game does not use jump");
    expect(note?.textContent).not.toContain("gravity");
    await click("Ask the agent to add them");
    expect(api.chat).toHaveBeenCalledWith("g1", expect.stringContaining("--jump"));
  });
});
