import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "@locus/shared";
import { AgentSwarm } from "./AgentSwarm";

const api = vi.hoisted(() => ({
  resolveApproval: vi.fn(),
  chat: vi.fn(),
  abortChat: vi.fn(),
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
    expect(host.querySelector('[data-testid="swarm-record"]')).toBeNull();
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Hide")).toBe(true);
  });

  it("shows a dormant hive with the first-run call to action, even when hidden", () => {
    localStorage.setItem("locus.home.swarmHidden", "1");
    render([], vi.fn(), <button type="button">Race three agents</button>);
    expect(host.querySelector("h3")?.textContent).toBe("Your hive is quiet");
    expect(host.querySelector("canvas")?.getAttribute("aria-label")).toContain("first run");
    expect(host.querySelector('[data-testid="swarm-idle"]')?.textContent).toBe("Race three agents");
    expect(host.querySelector(".swarm-roster")).toBeNull();
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Hide")).toBe(false);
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
    const hide = [...host.querySelectorAll("button")].find((b) => b.textContent === "Hide")!;
    act(() => hide.click());
    expect(host.querySelector(".swarm-sky")).toBeNull();
    expect(localStorage.getItem("locus.home.swarmHidden")).toBe("1");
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
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Hide")).toBe(false);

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
});
