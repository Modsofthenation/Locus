import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type WorkspaceDebugState } from "@/lib/api";
import { DebugPanel } from "./WorkspacePanels";

vi.mock("@/lib/api", () => ({
  api: { workspaceDebugVariables: vi.fn(), workspaceDebugEvaluate: vi.fn() },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("DebugPanel", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onAction = vi.fn();
  const paused: WorkspaceDebugState = {
    status: "paused",
    sessionId: "s1",
    breakpoints: [],
    stack: [{ id: 1, name: "main", path: "a.mjs", line: 4 }],
    variables: [
      { name: "n", value: "2" },
      { name: "user", value: "Object", ref: "r1" },
    ],
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  function render(debug: WorkspaceDebugState | null, error: string | null = null) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root.render(
        <DebugPanel
          sessionId="s1"
          debug={debug}
          error={error}
          program="a.mjs"
          busy={false}
          onAction={onAction}
          onOpen={() => undefined}
        />,
      ),
    );
  }
  async function press(label: RegExp) {
    const btn = [...host.querySelectorAll("button")].find((row) =>
      label.test(row.textContent ?? ""),
    );
    await act(async () => btn!.click());
  }

  it("shows why a launch failed", () => {
    render({ ...paused, status: "error", error: "Cannot find module 'x'", stack: [] });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Cannot find module 'x'");
  });

  it("steps out and opens nested values", async () => {
    vi.mocked(api.workspaceDebugVariables).mockResolvedValue({
      variables: [{ name: "name", value: "'Ada'" }],
    });
    render(paused);
    await press(/^Step out$/);
    expect(onAction).toHaveBeenCalledWith("stepOut");
    await press(/user/);
    expect(api.workspaceDebugVariables).toHaveBeenCalledWith("s1", "r1");
    expect(host.querySelector('[aria-label="Variables"]')?.textContent).toContain("name = 'Ada'");
  });

  it("evaluates watches while paused and remembers them", async () => {
    vi.mocked(api.workspaceDebugEvaluate).mockResolvedValue({ value: "20" });
    render(paused);
    const input = host.querySelector('[aria-label="Add watch expression"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "n * 10",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('[aria-label="Watches"]')?.textContent).toContain("n * 10 = 20");
    act(() => root.unmount());
    host.remove();
    render(null);
    expect(host.querySelector('[aria-label="Watches"]')?.textContent).toContain("n * 10");
  });
});
