import {
  emptyGameStudio,
  gameControlSupport,
  type AgentSession,
  type GameStudioState,
} from "@locus/shared";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameStudioPanel } from "./GameStudioPanel";
import { api } from "@/lib/api";

vi.mock("@/lib/api", () => ({
  api: {
    workspaceFile: vi.fn(async () => undefined),
    saveWorkspaceFile: vi.fn(async () => ({})),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = {
  id: "g1",
  title: "Arcade",
  os: "ubuntu",
  kind: "game",
  runtime: "docker",
  templateId: "t1",
  providerId: "p1",
  model: "mock",
  status: "idle",
  messages: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  designVariants: [{ id: "cruise", name: "Cruise" }],
} as AgentSession;

describe("GameStudioPanel", () => {
  let root: Root | undefined;
  let host: HTMLDivElement;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
  });

  function render(
    onStudio: (next: GameStudioState) => void = () => undefined,
    extra: Partial<ComponentProps<typeof GameStudioPanel>> = {},
  ) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(
        <GameStudioPanel
          session={session}
          html="<html><body>Score</body></html>"
          seed={4}
          tape={["ArrowRight@0+40"]}
          stats={{ score: 2, deaths: 1, time: 3 }}
          studio={emptyGameStudio()}
          onStudio={onStudio}
          postGame={() => undefined}
          onReplay={() => undefined}
          onFixMoment={() => undefined}
          onStart={() => undefined}
          onContentSaved={() => undefined}
          onPinBuild={async () => "b1"}
          onPlayBuild={async () => undefined}
          onPlaySeed={() => undefined}
          onSplit={async () => undefined}
          onRenameBuild={async () => true}
          onDeleteBuild={async () => true}
          playtesting={false}
          onPlaytest={() => undefined}
          sending={false}
          onFixRelease={() => undefined}
          {...extra}
        />,
      );
    });
  }

  it("pins the current tape as a moment", async () => {
    const onStudio = vi.fn();
    render(onStudio);
    await act(async () => {
      await Promise.resolve();
    });
    const pin = [...host.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Pin moment",
    );
    expect(pin).toBeTruthy();
    await act(async () => {
      pin!.click();
    });
    expect(onStudio).toHaveBeenCalled();
    const next = onStudio.mock.calls[0]?.[0] as GameStudioState;
    expect(next.moments[0]?.seed).toBe(4);
    expect(next.moments[0]?.deaths).toBe(1);
    expect(next.moments[0]?.tape).toEqual(["ArrowRight@0+40"]);
  });

  const named = (name: string) =>
    [...host.querySelectorAll("button")].find(
      (btn) => (btn.getAttribute("aria-label") ?? btn.textContent) === name,
    )!;

  it("shows one section at a time and moves between them with the arrow keys", () => {
    render();
    const visible = () =>
      [...host.querySelectorAll<HTMLElement>("[role=tabpanel]")]
        .filter((panel) => !panel.hidden)
        .map((panel) => panel.id);
    expect(visible()).toEqual(["game-studio-moments"]);
    const tab = host.querySelector<HTMLElement>("#game-studio-tab-moments")!;
    act(() => {
      tab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(visible()).toEqual(["game-studio-builds"]);
    expect(document.activeElement?.id).toBe("game-studio-tab-builds");
  });

  it("deletes a pinned build after asking, but never the one on the canvas", async () => {
    const onDeleteBuild = vi.fn(async () => true);
    const onStudio = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const builds = [
      { id: "cruise", name: "Cruise" },
      { id: "dash", name: "Dash" },
      { id: "live", name: "Live" },
    ];
    render(onStudio, {
      session: { ...session, designVariants: builds, activeVariantId: "dash" } as AgentSession,
      studio: { ...emptyGameStudio(), activeBuildId: "cruise" },
      onDeleteBuild,
    });
    expect(named("Delete Dash").disabled).toBe(true);
    expect(named("Delete Live").disabled).toBe(true);
    act(() => named("Delete Cruise").click());
    expect(onDeleteBuild).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await act(async () => named("Delete Cruise").click());
    expect(onDeleteBuild).toHaveBeenCalledWith("cruise");
    expect(onStudio.mock.lastCall![0].activeBuildId).toBeUndefined();
    confirm.mockRestore();
  });

  it("maps WASD in one click and removes one mapping", () => {
    const onStudio = vi.fn();
    render(onStudio, { studio: { ...emptyGameStudio(), inputMap: { KeyE: "Space" } } });
    act(() => named("Move with WASD").click());
    expect(onStudio.mock.lastCall![0].inputMap).toMatchObject({ KeyE: "Space", KeyW: "ArrowUp" });
    act(() => named("Remove E mapping").click());
    expect(onStudio.mock.lastCall![0].inputMap).toEqual({});
  });

  it("offers a playtest until there is one, and a fix for each miss", () => {
    const onPlaytest = vi.fn();
    const onFixRelease = vi.fn();
    render(undefined, { onPlaytest, onFixRelease });
    act(() => named("Run playtest").click());
    expect(onPlaytest).toHaveBeenCalled();
    act(() => named("Fix Mute persisted").click());
    expect(onFixRelease).toHaveBeenCalledWith(expect.objectContaining({ id: "mute" }));
  });

  it("shows the release checklist and the pinned build", async () => {
    render();
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.querySelector("[aria-label='Release check']")?.textContent).toContain(
      "Playable loop",
    );
    expect(host.textContent).toContain("Play Cruise");
    expect(api.workspaceFile).toHaveBeenCalled();
  });

  it("saves only the edited wave, on top of what the agent wrote since", async () => {
    const waves = JSON.stringify({
      version: 1,
      waves: [{ id: "w1", enemies: [{ kind: "bat", count: 2 }] }],
    });
    vi.mocked(api.workspaceFile).mockImplementation(async (_id, path) =>
      path === "waves.json"
        ? ({
            path,
            content:
              '{"version":1,"waves":[{"id":"w0"},{"id":"w1","enemies":[{"kind":"bat","count":2,"speed":7}]}]}',
          } as Awaited<ReturnType<typeof api.workspaceFile>>)
        : Promise.reject(new Error("missing")),
    );
    const onContentSaved = vi.fn();
    const source = 'fetch("waves.json")';
    render(undefined, {
      files: { "index.html": source, "waves.json": waves, "rooms.json": '{"rooms":[{"id":"r1"}]}' },
      support: gameControlSupport(source),
      onContentSaved,
    });
    // The game never loads rooms.json and cannot start at a wave.
    expect(host.textContent).not.toContain("r1");
    expect(host.textContent).not.toContain("Play wave");
    expect(host.textContent).not.toContain("Step back");
    const count = host.querySelector<HTMLInputElement>("[aria-label='Wave w1 enemy 1 count']")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(count, "9");
      count.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      [...host.querySelectorAll("button")]
        .find((btn) => btn.textContent === "Save content")!
        .click();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(api.saveWorkspaceFile).toHaveBeenCalledTimes(1);
    const [, path, body] = vi.mocked(api.saveWorkspaceFile).mock.calls[0]!;
    expect(path).toBe("waves.json");
    expect(JSON.parse(body)).toEqual({
      version: 1,
      waves: [{ id: "w0" }, { id: "w1", enemies: [{ kind: "bat", count: 9, speed: 7 }] }],
    });
    expect(onContentSaved).toHaveBeenCalled();
  });

  it("paints a room, moves the player start, and removes a room with the doors to it", async () => {
    const rooms = JSON.stringify({
      version: 1,
      rooms: [
        { id: "a", tiles: ["##", "#."], exits: { east: "b" }, music: "x.ogg" },
        { id: "b", tiles: ["##", "##"] },
      ],
    });
    vi.mocked(api.saveWorkspaceFile).mockClear();
    vi.mocked(api.workspaceFile).mockImplementation(async (_id, path) =>
      path === "rooms.json"
        ? ({ path, content: rooms } as Awaited<ReturnType<typeof api.workspaceFile>>)
        : Promise.reject(new Error("missing")),
    );
    const source = 'fetch("rooms.json")';
    render(undefined, {
      files: { "index.html": source, "rooms.json": rooms },
      support: gameControlSupport(source),
    });
    const click = (name: string) =>
      act(async () => {
        const button = [...host.querySelectorAll("button")].find(
          (btn) => (btn.getAttribute("aria-label") ?? btn.textContent) === name,
        );
        expect(button, name).toBeTruthy();
        button!.click();
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });
    await click("Edit layout of room a");
    await click(".");
    await click("Row 1, column 2: #");
    await click("Player start");
    await click("Row 2, column 2: .");
    await click("Remove room b");
    await click("Save content");
    const [, path, body] = vi.mocked(api.saveWorkspaceFile).mock.calls[0]!;
    expect(path).toBe("rooms.json");
    expect(JSON.parse(body).rooms).toEqual([
      { id: "a", tiles: ["#.", "#."], exits: {}, music: "x.ogg", spawn: [1, 1] },
    ]);
  });
});
