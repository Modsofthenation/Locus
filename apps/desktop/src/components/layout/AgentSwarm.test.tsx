import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "@locus/shared";
import { AgentSwarm } from "./AgentSwarm";

const api = vi.hoisted(() => ({
  resolveApproval: vi.fn(),
  chat: vi.fn(),
  abortChat: vi.fn(),
  swarmJournal: vi.fn(async () => ({ days: 0, events: [] })),
}));
vi.mock("@/lib/api", () => ({ api }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no 2D canvas; the swarm skips drawing without one.
HTMLCanvasElement.prototype.getContext = (() => null) as never;

function session(over: Partial<AgentSession>): AgentSession {
  return {
    id: "s",
    title: "Fix login",
    status: "running",
    model: "m",
    messages: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: new Date().toISOString(),
    ...over,
  } as AgentSession;
}

describe("AgentSwarm", () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.clearAllMocks();
  });

  function render(
    sessions: AgentSession[],
    onOpen = vi.fn(),
    idle?: ReactNode,
    extra: { waitingIds?: Set<string>; onSessionUpdate?: (s: AgentSession) => void } = {},
  ) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <AgentSwarm
          sessions={sessions}
          waitingIds={extra.waitingIds ?? new Set()}
          onOpen={onOpen}
          onSessionUpdate={extra.onSessionUpdate}
          idle={idle}
        />,
      );
    });
    return onOpen;
  }

  const button = (text: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
  /** Pick a view: Hive and Race are tabs, the rest sit under "More views". */
  const view = async (name: string) => {
    if (!button(name)) {
      act(() => host.querySelector<HTMLButtonElement>('[data-testid="swarm-more-views"]')!.click());
    }
    await act(async () => button(name)!.click());
  };
  /** Open the header's ⋯ menu (zoom, recording, wall display, alerts, hide). */
  const options = () =>
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="swarm-options"]')!.click());
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const waiting = (calls: unknown[], over: Partial<AgentSession> = {}) =>
    session({
      id: "w",
      title: "Deploy",
      messages: [
        { id: "u", role: "user", content: "go", createdAt: ago(60_000) },
        { id: "r", role: "assistant", content: "", createdAt: ago(50_000), toolCalls: calls },
      ],
      ...over,
    } as Partial<AgentSession>);

  it("still shows the resting hive when no run is in flight", () => {
    render([session({ status: "idle", updatedAt: "2020-01-01T00:00:00.000Z" })]);
    expect(host.querySelector('[data-testid="dash-swarm"]')).not.toBeNull();
    expect(host.querySelector("h3")?.textContent).toBe("Live swarm");
    expect(host.querySelector("canvas")?.getAttribute("aria-label")).toContain("resting");
    expect(host.querySelector('[data-testid="swarm-quiet"]')?.textContent).toContain(
      "Nothing in flight",
    );
    expect(host.querySelector(".swarm-roster")).toBeNull();
    options();
    expect(host.querySelector('[data-testid="swarm-record"]')).toBeNull();
    expect(host.querySelector('[data-testid="swarm-hide"]')).not.toBeNull();
  });

  it("shows a dormant hive with the first-run call to action, even when hidden", () => {
    localStorage.setItem("locus.home.swarmHidden", "1");
    render([], vi.fn(), <button type="button">Race three agents</button>);
    expect(host.querySelector("h3")?.textContent).toBe("Your hive is quiet");
    expect(host.querySelector("canvas")?.getAttribute("aria-label")).toContain("first run");
    expect(host.querySelector('[data-testid="swarm-idle"]')?.textContent).toBe("Race three agents");
    expect(host.querySelector(".swarm-roster")).toBeNull();
    expect(host.querySelector('[data-testid="swarm-options"]')).toBeNull();
    expect(host.querySelector('[data-testid="swarm-hide"]')).toBeNull();
  });

  it("lists each run, opens it from the roster, and filters by range", () => {
    const onOpen = render([
      session({ id: "a" }),
      session({ id: "r", kind: "review", title: "Review #9" }),
    ]);
    expect(host.querySelector(".dash-panel-count")?.textContent).toBe("2 live");
    expect(host.querySelector("canvas")?.getAttribute("aria-label")).toContain("Locus hive");
    expect(host.querySelectorAll(".swarm-roster li")).toHaveLength(2);

    const rosterButton = host.querySelector<HTMLButtonElement>(".swarm-roster button")!;
    expect(rosterButton.getAttribute("aria-label")).toContain("Fix login");
    act(() => rosterButton.click());
    expect(onOpen).toHaveBeenCalledWith({ type: "session", id: "a" });

    act(() => rosterButton.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(host.querySelector(".swarm-tip")?.textContent).toContain("Fix login");

    const reviews = [...host.querySelectorAll<HTMLButtonElement>(".swarm-filter")].find(
      (button) => button.textContent === "Reviews",
    )!;
    act(() => reviews.click());
    expect(host.querySelectorAll(".swarm-roster li")).toHaveLength(1);
    expect(host.querySelector(".swarm-roster-title")?.textContent).toBe("Review #9");
  });

  it("collapses and remembers it", () => {
    render([session({ id: "a" })]);
    options();
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="swarm-hide"]')!.click());
    expect(host.querySelector(".swarm-sky")).toBeNull();
    expect(localStorage.getItem("locus.home.swarmHidden")).toBe("1");
    // Collapsed, Show is the one control left.
    expect(host.querySelector('[data-testid="swarm-options"]')).toBeNull();
    act(() => button("Show")!.click());
    expect(host.querySelector(".swarm-sky")).not.toBeNull();
  });

  it("goes full screen, falling back to covering the window, and leaves on Esc", () => {
    render([session({ id: "a" })]);
    const panel = host.querySelector('[data-testid="dash-swarm"]')!;
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="swarm-fullscreen"]')!;
    expect(toggle.textContent).toBe("Full screen");
    // jsdom has no Fullscreen API, so this takes the in-window overlay.
    act(() => toggle.click());
    expect(panel.classList.contains("is-full")).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.textContent).toBe("Exit full screen");
    // Hide makes no sense while full screen.
    options();
    expect(host.querySelector('[data-testid="swarm-hide"]')).toBeNull();
    act(() =>
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(host.querySelector(".swarm-options-pop")).toBeNull();
    // Esc closed only the menu, not full screen.
    expect(panel.classList.contains("is-full")).toBe(true);

    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(panel.classList.contains("is-full")).toBe(false);
    expect(toggle.textContent).toBe("Full screen");
  });

  it("shows the stats strip and each run's numbers as chips", () => {
    const now = Date.now();
    const ago = (ms: number) => new Date(now - ms).toISOString();
    render([
      session({
        id: "a",
        context: {
          window: 100,
          used: 95,
          reserved: 0,
          charsPerToken: 4,
          measured: true,
          parts: [],
        },
        pull: {
          number: 9,
          url: "https://github.com/o/r/pull/9",
          title: "Fix",
          checkState: "success",
        },
        messages: [
          { id: "u", role: "user", content: "go", createdAt: ago(120_000) },
          {
            id: "r",
            role: "assistant",
            content: "",
            createdAt: ago(60_000),
            usage: { inputTokens: 2000, outputTokens: 500 },
            toolCalls: [
              {
                id: "c1",
                name: "file_read",
                arguments: { path: "a.ts" },
                startedAt: ago(50_000),
                finishedAt: ago(49_000),
              },
              {
                id: "c2",
                name: "exec",
                arguments: { command: "ls" },
                startedAt: ago(40_000),
                finishedAt: ago(39_000),
                error: "nope",
              },
            ],
          },
        ],
      } as Partial<AgentSession>),
    ]);
    const strip = host.querySelector('[data-testid="swarm-stats"]')!;
    expect(strip).not.toBeNull();
    expect(strip.querySelector('[data-testid="swarm-stat-pulse"]')?.textContent).toContain(
      "2 in 5 min",
    );
    expect(strip.querySelector('[data-testid="swarm-stat-wait"]')?.textContent).toContain("Nobody");
    expect(strip.querySelector('[data-testid="swarm-stat-models"]')?.textContent).toContain("m");
    const chips = [...host.querySelectorAll(".swarm-roster .swarm-chip")].map((c) => c.textContent);
    expect(chips).toContain("ctx 95%");
    expect(chips).toContain("2 calls · 1 failed · ~1.0s");
    expect(chips).toContain("PR #9");
    expect(chips).toContain("1 read · 0 edited");
    expect(host.querySelector(".swarm-chip-ctx")?.classList.contains("is-danger")).toBe(true);
    expect(host.querySelector(".swarm-bead.is-failed")).not.toBeNull();
  });

  it("hides the stats strip on a quiet first day", () => {
    render([]);
    expect(host.querySelector('[data-testid="swarm-stats"]')).toBeNull();
  });

  it("approves a waiting tool call from its roster row", async () => {
    const updated = session({ id: "w", title: "Deploy" });
    api.resolveApproval.mockResolvedValue(updated);
    const onSessionUpdate = vi.fn();
    render(
      [
        waiting([
          {
            id: "c1",
            name: "exec",
            arguments: { command: "npm publish" },
            startedAt: ago(40_000),
            approval: "needed",
          },
        ]),
      ],
      vi.fn(),
      undefined,
      { waitingIds: new Set(["w"]), onSessionUpdate },
    );
    const row = host.querySelector('[data-testid="swarm-row-actions"]')!;
    const approve = row.querySelector<HTMLButtonElement>('[data-testid="swarm-approve"]')!;
    expect(row.querySelector('[data-testid="swarm-deny"]')).not.toBeNull();
    await act(async () => approve.click());
    expect(api.resolveApproval).toHaveBeenCalledWith("w", "c1", "approved");
    expect(onSessionUpdate).toHaveBeenCalledWith(updated);
  });

  it("answers a question with one of its choices from the roster", async () => {
    api.resolveApproval.mockResolvedValue(session({ id: "w" }));
    render(
      [
        waiting([
          {
            id: "q1",
            name: "ask_user",
            arguments: { question: "Which DB?", choices: ["pg", "sqlite"] },
            startedAt: ago(40_000),
            approval: "needed",
          },
        ]),
      ],
      vi.fn(),
      undefined,
      { waitingIds: new Set(["w"]) },
    );
    const choice = [
      ...host.querySelectorAll<HTMLButtonElement>('[data-testid="swarm-choice"]'),
    ].find((b) => b.textContent === "sqlite")!;
    await act(async () => choice.click());
    expect(api.resolveApproval).toHaveBeenCalledWith("w", "q1", "approved", "sqlite");
  });

  it("pins a run's detail card, and steers or stops it from there", async () => {
    api.chat.mockResolvedValue({});
    api.abortChat.mockResolvedValue({});
    const onOpen = render([
      waiting(
        [
          {
            id: "c1",
            name: "file_read",
            arguments: { path: "src/a.ts" },
            startedAt: ago(45_000),
            finishedAt: ago(43_000),
          },
        ],
        { id: "a", title: "Fix login" },
      ),
    ]);
    expect(host.querySelector('[data-testid="swarm-card"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>(".swarm-roster-pin")!.click());
    const card = host.querySelector('[data-testid="swarm-card"]')!;
    expect(card.textContent).toContain("Fix login");
    expect(card.querySelector(".swarm-card-trail")?.textContent).toContain("2.0s");

    const input = card.querySelector<HTMLInputElement>('[data-testid="swarm-steer-input"]')!;
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "Use the v2 endpoint");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      card.querySelector<HTMLButtonElement>('[data-testid="swarm-steer-send"]')!.click(),
    );
    expect(api.chat).toHaveBeenCalledWith("a", "Use the v2 endpoint", { steer: true });

    act(() => card.querySelector<HTMLButtonElement>('[data-testid="swarm-stop"]')!.click());
    expect(api.abortChat).not.toHaveBeenCalled();
    await act(async () =>
      card.querySelector<HTMLButtonElement>('[data-testid="swarm-stop-confirm"]')!.click(),
    );
    expect(api.abortChat).toHaveBeenCalledWith("a");

    act(() => card.querySelector<HTMLButtonElement>('[data-testid="swarm-card-open"]')!.click());
    expect(onOpen).toHaveBeenCalledWith({ type: "session", id: "a" });
    act(() => button("×")!.click());
    expect(host.querySelector('[data-testid="swarm-card"]')).toBeNull();
  });

  it("walks the flocks from the keyboard and pins one with Enter", () => {
    render([session({ id: "a" }), session({ id: "b", title: "Add search" })]);
    const sky = host.querySelector("canvas")!;
    expect(sky.tabIndex).toBe(0);
    const key = (k: string) =>
      act(() => sky.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
    key("ArrowRight");
    expect(host.querySelector(".swarm-tip")?.textContent).toContain("Fix login");
    key("ArrowRight");
    expect(host.querySelector(".swarm-tip")?.textContent).toContain("Add search");
    key("Enter");
    expect(host.querySelector('[data-testid="swarm-card"]')?.textContent).toContain("Add search");
    key("Escape");
    expect(host.querySelector('[data-testid="swarm-card"]')).toBeNull();
  });

  it("flags a quiet run and keeps alert settings", () => {
    render([
      session({
        id: "a",
        messages: [{ id: "u", role: "user", content: "go", createdAt: ago(15 * 60_000) }],
      } as Partial<AgentSession>),
    ]);
    expect(host.querySelector('[data-testid="swarm-alert-stall"]')?.textContent).toContain("Quiet");
    expect(host.querySelector('[data-testid="swarm-stat-stalled"]')?.textContent).toContain("1");
    // A misbehaving run can be stopped right from its row.
    expect(
      host.querySelector('[data-testid="swarm-row-actions"] [data-testid="swarm-stop"]'),
    ).not.toBeNull();
    options();
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="swarm-alerts"]')!.click());
    const stall = host.querySelector<HTMLInputElement>('[data-testid="swarm-alerts-stall"]')!;
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(stall, "0");
      stall.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(JSON.parse(localStorage.getItem("locus.home.swarmAlerts")!)).toMatchObject({
      stallMin: 0,
    });
    expect(host.querySelector('[data-testid="swarm-alert-stall"]')).toBeNull();
  });

  it("runs a wall display that cycles a passive card and hides the controls", () => {
    render([session({ id: "a" })]);
    const panel = host.querySelector('[data-testid="dash-swarm"]')!;
    options();
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="swarm-wall"]')!.click());
    expect(panel.classList.contains("is-full")).toBe(true);
    expect(panel.classList.contains("is-wall")).toBe(true);
    expect(host.querySelector(".swarm-roster")).toBeNull();
    expect(host.querySelector('[data-testid="swarm-fullscreen"]')).toBeNull();
    const card = host.querySelector('[data-testid="swarm-card"]')!;
    expect(card.textContent).toContain("Fix login");
    expect(card.querySelector('[data-testid="swarm-card-actions"]')).toBeNull();
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(panel.classList.contains("is-wall")).toBe(false);
    expect(panel.classList.contains("is-full")).toBe(false);
  });

  it("shows the last hour's finished runs on the timeline", () => {
    const onOpen = render([
      session({ id: "a" }),
      session({
        id: "done",
        title: "Old fix",
        status: "idle",
        updatedAt: ago(20 * 60_000),
        messages: [
          { id: "u", role: "user", content: "go", createdAt: ago(30 * 60_000) },
          { id: "r", role: "assistant", content: "Fixed it", createdAt: ago(20 * 60_000) },
        ],
      } as Partial<AgentSession>),
    ]);
    const timeline = host.querySelector('[data-testid="swarm-timeline"]')!;
    expect(timeline.textContent).toContain("1 finished");
    const bar = timeline.querySelector<HTMLButtonElement>(".swarm-timeline-run")!;
    expect(bar.getAttribute("aria-label")).toContain("Old fix");
    act(() => bar.click());
    expect(onOpen).toHaveBeenCalledWith({ type: "session", id: "done" });
  });

  it("follows a file node and rewinds to a failed test", async () => {
    render([
      waiting([
        {
          id: "file",
          name: "file_write",
          arguments: { path: "src/a.ts" },
          startedAt: ago(40000),
          finishedAt: ago(30000),
        },
        {
          id: "test",
          name: "exec",
          arguments: { command: "npm test" },
          startedAt: ago(20000),
          finishedAt: ago(10000),
          result: "exit code: 1",
        },
      ]),
    ]);
    await view("Workspace");
    expect(host.querySelector(".swarm-graph")?.textContent).toContain("src/a.ts");
    act(() => host.querySelector<HTMLButtonElement>(".swarm-graph button")!.click());
    expect(host.querySelector(".swarm-roster-pin")?.getAttribute("aria-pressed")).toBe("true");
    await view("Timeline");
    expect(api.swarmJournal).toHaveBeenCalledTimes(1);
    act(() => button("First error")!.click());
    expect(host.querySelector(".swarm-inspector")?.textContent).toContain("test failed");
    act(() => button("Previous")!.click());
    expect(host.querySelector(".swarm-inspector")?.textContent).toContain("test start");
  });
  it("only mounts the canvas and its controls in Hive and opens a recorded session", async () => {
    const open = render([waiting([])]);
    for (const name of ["Network", "Workspace", "Race", "Focus", "Events", "Timeline", "Team"]) {
      await view(name);
      expect(host.querySelector("canvas"), name).toBeNull();
      expect(host.querySelector('[data-testid="swarm-options"]'), name).not.toBeNull();
      options();
      expect(host.querySelector('[aria-label="Animation rate"]'), name).toBeNull();
      options();
      expect(button(name)?.getAttribute("aria-pressed")).toBe("true");
      if (name === "Race") expect(host.querySelector('[aria-label="Race group"]')).toBeNull();
      if (name === "Events") {
        expect(host.querySelector('[aria-label="Replay time"]')).toBeNull();
        act(() => host.querySelector<HTMLButtonElement>(".swarm-event-session")!.click());
        expect(open).toHaveBeenCalledWith({ type: "session", id: "w" });
      }
    }
    act(() => button("Hive")!.click());
    expect(host.querySelector("canvas")).not.toBeNull();
    options();
    expect(host.querySelector('[aria-label="Animation rate"]')).not.toBeNull();
  });

  it("bounds long replays and keeps the track, stepping and list on the same filter", async () => {
    render([
      waiting(
        Array.from({ length: 2500 }, (_, i) => ({
          id: String(i),
          name: "exec",
          arguments: { command: i % 2 ? "npm test" : "ls" },
          startedAt: ago(50000 - i * 10),
          finishedAt: ago(49999 - i * 10),
          result: i % 2 ? "exit code: 1" : "ok",
        })),
      ),
    ]);
    await view("Timeline");
    expect(host.querySelectorAll(".swarm-event")).toHaveLength(60);
    expect(host.querySelectorAll(".swarm-track button").length).toBeLessThanOrEqual(101);
    const category = host.querySelector<HTMLSelectElement>('[aria-label="Event category"]')!;
    function filter(value: string) {
      act(() => {
        category.value = value;
        category.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    filter("errors");
    act(() => button("First error")!.click());
    expect(host.querySelectorAll(".swarm-event")).toHaveLength(1);
    act(() => button("Next")!.click());
    expect(host.querySelectorAll(".swarm-event")).toHaveLength(2);
    expect(host.querySelectorAll('.swarm-event:not([data-state="failed"])')).toHaveLength(0);
    filter("shell");
    expect(button("First error")?.disabled).toBe(true);
    expect(host.querySelector(".swarm-event-kind")?.textContent).toContain("shell");
    filter("overlap");
    expect(host.textContent).toContain("No events match");
    expect(host.querySelector(".swarm-track")).toBeNull();
  });

  it("dispatches a queued task once and only after starting a team plan", async () => {
    render([session({ surface: "swarm", projectId: "team", status: "idle" })]);
    api.chat.mockResolvedValue({ ok: true });
    await view("Team");
    const team = host.querySelector<HTMLSelectElement>('select[aria-label="Team"]')!;
    act(() => {
      team.value = "team";
      team.dispatchEvent(new Event("change", { bubbles: true }));
    });
    host.querySelector<HTMLInputElement>('input[name="task"]')!.value = "Check styles";
    act(() => button("Add task")!.click());
    expect(api.chat).not.toHaveBeenCalled();
    await act(async () => button("Start dispatch")!.click());
    expect(api.chat).toHaveBeenCalledTimes(1);
    expect(api.chat).toHaveBeenCalledWith("s", expect.stringContaining("Check styles"));
    act(() => button("Hive")!.click());
    await view("Team");
    expect(button("Start dispatch")).toBeDefined();
  });

  it("keeps the header and views simple: Hive and Race tabs, Full screen and one menu", async () => {
    render([session({ id: "a" })]);
    const head = host.querySelector(".swarm-head-actions")!;
    expect([...head.querySelectorAll(":scope > button")].map((b) => b.textContent)).toEqual([
      "Full screen",
    ]);
    expect(head.querySelector('[data-testid="swarm-options"]')).not.toBeNull();
    // Record, wall display, alerts and Hide wait in the ⋯ menu.
    for (const id of ["swarm-record", "swarm-wall", "swarm-alerts", "swarm-hide"]) {
      expect(host.querySelector(`[data-testid="${id}"]`), id).toBeNull();
    }
    expect(host.querySelector('[aria-label="Animation rate"]')).toBeNull();
    const tabs = () =>
      [...host.querySelectorAll('.swarm-views > button:not([data-testid="swarm-more-views"])')].map(
        (b) => b.textContent,
      );
    expect(tabs()).toEqual(["Hive", "Race"]);
    // A view picked from the menu shows as a tab while it is open.
    await view("Events");
    expect(tabs()).toEqual(["Hive", "Race", "Events"]);
    expect(button("Events")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".swarm-views-menu")).toBeNull();
  });

  const finished = (id: string, model: string, over: Partial<AgentSession> = {}) =>
    session({
      id,
      title: "Sample race: fix the receipt · 3 Ollama",
      model,
      status: "idle",
      compare: { groupId: "g", role: id, parentId: "p", kind: "workers" },
      messages: [
        { id: "u", role: "user", content: "fix it", createdAt: ago(60_000) },
        {
          id: "r",
          role: "assistant",
          content: "## Summary\nI looked at the **project**. Here is what I found:\n- `total.ts`",
          createdAt: ago(10_000),
        },
      ],
      ...over,
    } as Partial<AgentSession>);

  it("reports today's outcomes by evidence, never a green ring without it", () => {
    const plain = { title: "Fix the receipt" };
    render([
      finished("1", "qwen2.5", plain),
      finished("2", "mistral", plain),
      finished("3", "llama3.2", plain),
    ]);
    const today = host.querySelector('[data-testid="swarm-stat-today"]')!;
    expect(today.textContent).toContain("3 finished");
    expect(today.textContent).toContain("0 verified");
    expect(today.textContent).toContain("No changes in 3");
    expect(today.textContent).not.toContain("No failures");
    expect(today.querySelector(".swarm-ring")).toBeNull();
    expect(today.classList.contains("is-good")).toBe(false);
  });

  it("counts a sample race that missed the fix as missed, not done", () => {
    render([finished("1", "qwen2.5"), finished("2", "mistral"), finished("3", "llama3.2")]);
    const today = host.querySelector('[data-testid="swarm-stat-today"]')!;
    expect(today.textContent).toContain("3 finished");
    expect(today.textContent).toContain("0 verified · 3 missed the fix");
    expect(today.querySelector(".swarm-ring")).toBeNull();
    expect(today.classList.contains("is-good")).toBe(false);
  });

  it("shows a ring once a run's tests pass", () => {
    const tested = finished("1", "qwen2.5", {
      messages: [
        { id: "u", role: "user", content: "fix it", createdAt: ago(60_000) },
        {
          id: "t",
          role: "assistant",
          content: "",
          createdAt: ago(30_000),
          toolCalls: [
            {
              id: "c1",
              name: "exec",
              arguments: { command: "npm test" },
              startedAt: ago(30_000),
              finishedAt: ago(25_000),
              result: "exit code: 0",
            },
          ],
        },
        { id: "r", role: "assistant", content: "Fixed", createdAt: ago(10_000) },
      ],
    } as Partial<AgentSession>);
    render([tested, finished("2", "mistral")]);
    const today = host.querySelector('[data-testid="swarm-stat-today"]')!;
    expect(today.textContent).toContain("2 finished");
    expect(today.textContent).toContain("1 verified");
    expect(today.querySelector(".swarm-ring")).not.toBeNull();
    expect(today.classList.contains("is-good")).toBe(true);
  });

  it("keeps the same tiles whether or not models are in flight", () => {
    render([session({ id: "a" })]);
    const live = [...host.querySelectorAll(".swarm-stats > .swarm-stat")].map((t) =>
      t.getAttribute("data-testid"),
    );
    act(() => root.unmount());
    host.remove();
    render([finished("1", "")]);
    const settled = [...host.querySelectorAll(".swarm-stats > .swarm-stat")].map((t) =>
      t.getAttribute("data-testid"),
    );
    expect(settled).toEqual(live);
    expect(live).toHaveLength(6);
    expect(host.querySelector('[data-testid="swarm-stat-models"]')?.textContent).toContain(
      "None in flight",
    );
  });

  it("shows plain text and the model on each roster card", () => {
    render([finished("1", "qwen2.5"), finished("2", "mistral")]);
    const cards = [...host.querySelectorAll(".swarm-roster-card")];
    expect(cards).toHaveLength(2);
    const meta = cards[0]!.querySelector(".swarm-roster-meta")!.textContent!;
    expect(meta).toContain(
      "Done · Summary: I looked at the project. Here is what I found: total.ts",
    );
    expect(meta).not.toMatch(/[#*`]/);
    const models = cards.map((card) => card.querySelector(".swarm-roster-model")?.textContent);
    expect(models.sort()).toEqual(["· #1 · qwen2.5", "· #2 · mistral"]);
  });

  it("puts Approve and Deny in the waiting run's card", () => {
    render(
      [
        waiting([
          {
            id: "c1",
            name: "exec",
            arguments: { command: "npm publish" },
            startedAt: ago(40_000),
            approval: "needed",
          },
        ]),
      ],
      vi.fn(),
      undefined,
      { waitingIds: new Set(["w"]) },
    );
    const card = host.querySelector(".swarm-roster-card")!;
    expect(card.querySelector(".swarm-roster-row")).not.toBeNull();
    expect(
      card.querySelector('[data-testid="swarm-row-actions"] [data-testid="swarm-approve"]'),
    ).not.toBeNull();
    expect(card.lastElementChild?.getAttribute("data-testid")).toBe("swarm-row-actions");
  });
});
