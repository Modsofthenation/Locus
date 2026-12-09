import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "@locus/shared";
import { AgentSwarm } from "./AgentSwarm";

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
  });

  function render(sessions: AgentSession[], onOpen = vi.fn(), idle?: ReactNode) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <AgentSwarm sessions={sessions} waitingIds={new Set()} onOpen={onOpen} idle={idle} />,
      );
    });
    return onOpen;
  }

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
});
