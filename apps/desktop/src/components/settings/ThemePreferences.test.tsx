import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ThemePreferences as Prefs } from "@locus/shared";
import { ThemePreferences } from "./ThemePreferences";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(preferences: Prefs | undefined, onChange = vi.fn()) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      <ThemePreferences
        preferences={preferences}
        themes={[]}
        workspaces={[{ key: "repo:web", label: "web" }]}
        onChange={onChange}
      />,
    ),
  );
  return { host, onChange, done: () => act(() => root.unmount()) };
}

describe("ThemePreferences", () => {
  it("turns on a time-of-day schedule seeded from the light/dark pair", () => {
    const { host, onChange, done } = mount({ light: "linen", dark: "nord" });
    const toggle = [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((el) =>
      el.parentElement?.textContent?.includes("time of day"),
    )!;
    act(() => toggle.click());
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleOn: true,
        schedule: [
          { at: "08:00", theme: "linen" },
          { at: "19:00", theme: "nord" },
        ],
      }),
    );
    done();
  });

  it("lists adaptive themes for both slots and sets a workspace theme", () => {
    const { host, onChange, done } = mount({
      scheduleOn: true,
      schedule: [{ at: "09:00", theme: "ember" }],
    });
    const light = host.querySelector<HTMLSelectElement>("select[id$='-light']")!;
    expect([...light.options].map((o) => o.value)).toContain("riptide");
    expect(host.querySelector("input[aria-label='Slot 1 start']")).not.toBeNull();
    const workspace = host.querySelector<HTMLSelectElement>("select[id$='-workspace']")!;
    act(() => {
      workspace.value = "repo:web";
      workspace.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const pick = host.querySelector<HTMLSelectElement>("select[id$='-workspace-theme']")!;
    act(() => {
      pick.value = "velvet";
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceThemes: { "repo:web": "velvet" } }),
    );
    done();
  });

  it("adds the Warn on main preset", () => {
    const { host, onChange, done } = mount({ light: "linen" });
    const section = host.querySelector("[data-testid='theme-overlays']")!;
    expect(section.textContent).toContain("Context overlays");
    const preset = [...section.querySelectorAll("button")].find(
      (el) => el.textContent === "Warn on main",
    )!;
    act(() => preset.click());
    expect(onChange).toHaveBeenLastCalledWith({
      light: "linen",
      overlays: [
        {
          id: "overlay-1",
          name: "Warn on main",
          when: { branch: "main" },
          patch: { stripe: "#e5484d", frame: "#e5484d" },
        },
      ],
    });
    done();
  });

  it("edits, toggles and removes overlays", () => {
    const overlay = {
      id: "overlay-1",
      name: "Warn on main",
      when: { branch: "main" },
      patch: { stripe: "#e5484d", frame: "#e5484d" },
    };
    const { host, onChange, done } = mount({ overlays: [overlay] });
    const workspace = host.querySelector<HTMLSelectElement>(
      "select[aria-label='Overlay 1 workspace']",
    )!;
    act(() => {
      workspace.value = "repo:web";
      workspace.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith({
      overlays: [{ ...overlay, when: { branch: "main", workspace: "repo:web" } }],
    });
    const running = [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find(
      (el) => el.parentElement?.textContent === "Running",
    )!;
    act(() => running.click());
    expect(onChange).toHaveBeenLastCalledWith({
      overlays: [{ ...overlay, when: { branch: "main", agentState: ["running"] } }],
    });
    act(() => host.querySelector<HTMLInputElement>("input[aria-label='Overlay 1 on']")!.click());
    expect(onChange).toHaveBeenLastCalledWith({ overlays: [{ ...overlay, enabled: false }] });
    act(() =>
      host.querySelector<HTMLButtonElement>("button[aria-label='Clear overlay 1 frame']")!.click(),
    );
    expect(onChange).toHaveBeenLastCalledWith({
      overlays: [{ ...overlay, patch: { stripe: "#e5484d" } }],
    });
    expect(host.querySelector("button[aria-label='Clear overlay 1 accent']")).toBeNull();
    act(() =>
      host.querySelector<HTMLButtonElement>("button[aria-label='Remove overlay 1']")!.click(),
    );
    expect(onChange).toHaveBeenLastCalledWith({ overlays: [] });
    done();
  });
});
