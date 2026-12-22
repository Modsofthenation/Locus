import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, DesignHistory, VmInstance } from "@locus/shared";
import { DesignCanvas } from "./DesignCanvas";
import {
  clampCustomWidth,
  fitScale,
  formatCanvasZoom,
  parseCanvasZoom,
  stepCanvasZoom,
} from "./DesignStageViews";
import { api } from "@/lib/api";
import { selectValue } from "@/lib/selectControl";
import { Store, initialState, type Action, type UiState } from "@/state/store";

vi.mock("@/lib/api", () => ({
  api: {
    canvas: vi.fn(),
    patchSession: vi.fn(),
    designComment: vi.fn(),
    promote: vi.fn(),
    createDesignVariant: vi.fn(),
    activateDesignVariant: vi.fn(),
    renameDesignVariant: vi.fn(),
    deleteDesignVariant: vi.fn(),
    exploreDesignDirections: vi.fn(),
    exportGameZip: vi.fn(),
    saveHostFile: vi.fn(),
    ingestAssetPack: vi.fn().mockResolvedValue(null),
    browseHost: vi.fn(),
    editCanvasText: vi.fn(),
    chat: vi.fn(),
    execTool: vi.fn(),
    workspaceFile: vi.fn().mockRejectedValue(new Error("missing")),
    saveWorkspaceFile: vi.fn(),
    saveAssetStyleFromSession: vi.fn(),
    saveGameStyleFromSession: vi.fn(),
    assetStyles: vi.fn(),
    gameStyles: vi.fn(),
    playLink: vi.fn(),
    generateGameAsset: vi.fn(),
    session: vi.fn(),
    designHistory: vi.fn().mockResolvedValue({ steps: [], at: -1 }),
    saveDesignHistory: vi.fn().mockResolvedValue(undefined),
    designCommentGroup: vi.fn(),
    setDesignPinStatus: vi.fn(),
    deleteDesignPin: vi.fn(),
    applyCanvasStyle: vi.fn(),
    setCanvasToken: vi.fn(),
    createDesignSystem: vi.fn(),
    designSystems: vi.fn().mockResolvedValue([]),
    previewHttpUrl: (id: string, port: number, path = "/") =>
      `/api/sessions/${id}/preview-http/${port}${path}`,
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session: AgentSession = {
  id: "d1",
  title: "Landing page",
  kind: "design",
  os: "ubuntu",
  templateId: "ubuntu-24.04",
  runtime: "docker",
  dockerImage: "ubuntu:24.04",
  providerId: "p",
  model: "grok-4",
  status: "idle",
  vmId: "v1",
  messages: [],
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
};

const vm: VmInstance = {
  id: "v1",
  sessionId: "d1",
  templateId: "ubuntu-24.04",
  os: "ubuntu",
  name: "Design",
  status: "ready",
  runtime: "docker",
  diskPath: "/tmp/ws",
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
};

describe("canvas zoom helpers", () => {
  it("formats, parses and steps zoom levels", () => {
    expect(formatCanvasZoom("auto")).toBe("Responsive");
    expect(formatCanvasZoom("fit")).toBe("Fit");
    expect(formatCanvasZoom(1.25)).toBe("125%");
    expect(parseCanvasZoom("0.5")).toBe(0.5);
    expect(parseCanvasZoom("fit")).toBe("fit");
    expect(parseCanvasZoom("nonsense")).toBe("auto");
    expect(stepCanvasZoom(1, "in")).toBe(1.25);
    expect(stepCanvasZoom(1, "out")).toBe(0.75);
    expect(stepCanvasZoom(2, "in")).toBe(2);
  });

  it("clamps custom widths and fits a frame to the stage", () => {
    expect(clampCustomWidth(100)).toBe(280);
    expect(clampCustomWidth(9999)).toBe(2560);
    expect(clampCustomWidth(Number.NaN)).toBeUndefined();
    expect(fitScale(1280, 640)).toBe(0.5);
    expect(fitScale(390, 1200)).toBe(1);
  });
});

describe("DesignCanvas tools", () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.mocked(api.designHistory).mockReset();
    vi.mocked(api.designHistory).mockResolvedValue({ steps: [], at: -1 });
    vi.mocked(api.designCommentGroup).mockReset();
    vi.mocked(api.setDesignPinStatus).mockReset();
    vi.mocked(api.designComment).mockReset();
  });

  async function render(
    target: AgentSession = session,
    dispatch: (action: Action) => void = () => undefined,
  ) {
    vi.mocked(api.canvas).mockResolvedValue({
      html: '<html><body><h1 class="hero">Hello</h1><p>World</p></body></html>',
      path: "/workspace/index.html",
      mtime: "2020-01-01T00:00:00.000Z",
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const state: UiState = {
      ...initialState,
      section: "design",
      selectedId: target.id,
      sessions: [target],
      vms: [vm],
      vmCollapsed: false,
    };
    const node: ReactNode = (
      <Store.Provider value={{ state, dispatch }}>
        <DesignCanvas />
      </Store.Provider>
    );
    act(() => root.render(node));
    await act(async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
  }

  function button(label: string): HTMLButtonElement {
    const found = [...host.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no button ${label}`);
    return found as HTMLButtonElement;
  }

  function pick(data: Record<string, unknown>) {
    const frame = host.querySelector('iframe[title="Design canvas"]') as HTMLIFrameElement;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "locus-design-pick", id: "", className: "", ...data },
        source: frame.contentWindow,
      }),
    );
  }

  it("shows the side panels and loads saved canvas history", async () => {
    const history: DesignHistory = {
      steps: [
        {
          html: "<h1>One</h1>",
          palette: initialState.sessions[0]?.palette ?? ({} as never),
          label: "First draft",
          source: "initial",
          at: "2020-01-01T00:00:00.000Z",
        },
        {
          html: "<h1>Two</h1>",
          palette: {} as never,
          label: "After: make it bolder",
          source: "agent",
          at: "2020-01-01T00:01:00.000Z",
        },
      ],
      at: 1,
    };
    vi.mocked(api.designHistory).mockResolvedValue(history);
    await render();
    expect(api.designHistory).toHaveBeenCalledWith("d1");
    for (const id of ["history", "checks", "tokens", "comments"]) {
      expect(host.querySelector(`[data-testid="design-panel-${id}"]`)).toBeTruthy();
    }
    act(() => {
      (host.querySelector('[data-testid="design-panel-history"]') as HTMLButtonElement).click();
    });
    const panel = host.querySelector('.design-side-panel [aria-label="Canvas history"]');
    expect(panel).toBeTruthy();
    expect(panel!.textContent).toContain("2 of 2");
    expect(panel!.textContent).toContain("After: make it bolder");
    expect(panel!.textContent).toContain("First draft");
    expect(host.querySelector('[aria-label="Scrub canvas history"]')).toBeTruthy();
    act(() => {
      (host.querySelector('[data-testid="design-panel-history"]') as HTMLButtonElement).click();
    });
    expect(host.querySelector(".design-side-panel")).toBeNull();
  });

  it("comments on a shift-click selection as one group", async () => {
    vi.mocked(api.designCommentGroup).mockResolvedValue(session);
    const actions: Action[] = [];
    await render(session, (action) => actions.push(action));
    act(() => button("Comment").click());
    await act(async () => {
      pick({ tag: "h1", text: "Hello", path: "h1.hero", multi: true, selected: true });
      pick({ tag: "p", text: "World", path: "body > p", multi: true, selected: true });
      await Promise.resolve();
    });
    expect(api.designComment).not.toHaveBeenCalled();
    const bar = host.querySelector(".design-multi-bar");
    expect(bar?.textContent).toContain("2 selected");
    await act(async () => {
      button("Comment on all 2").click();
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(api.designCommentGroup).toHaveBeenCalledWith("d1", {
      selectors: ["h1.hero", "body > p"],
      texts: ["Hello", "World"],
      viewport: "desktop",
    });
    expect(actions.some((a) => a.type === "compose" && a.text === "On these 2 elements: ")).toBe(
      true,
    );
    expect(host.querySelector(".design-multi-bar")).toBeNull();
  });

  it("drops an element from the selection when it is shift-clicked again", async () => {
    await render();
    act(() => button("Comment").click());
    await act(async () => {
      pick({ tag: "h1", text: "Hello", path: "h1.hero", multi: true, selected: true });
      pick({ tag: "h1", text: "Hello", path: "h1.hero", multi: true, selected: false });
      await Promise.resolve();
    });
    expect(host.querySelector(".design-multi-bar")).toBeNull();
  });

  it("shows every viewport side by side", async () => {
    await render();
    act(() => button("All").click());
    const cols = host.querySelectorAll(".design-all-col");
    expect([...cols].map((col) => col.querySelector("figcaption")?.textContent)).toEqual([
      "Desktop 1280px",
      "Tablet 768px",
      "Phone 390px",
    ]);
    expect(button("Sync scroll").getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".canvas-foot")?.textContent).toContain("1280 · 768 · 390");
    act(() => button("Desktop").click());
    expect(host.querySelectorAll(".design-all-col")).toHaveLength(0);
  });

  it("offers zoom levels and a custom canvas width", async () => {
    await render();
    expect(selectValue(host, "Canvas zoom")).toBe("auto");
    const width = host.querySelector('[aria-label="Canvas width in px"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(width, "1000");
      width.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector(".canvas-foot")?.textContent).toContain("1000 ×");
  });

  it("lists open and resolved comments and resolves one", async () => {
    const pinned: AgentSession = {
      ...session,
      designPins: [
        { id: "p1", selector: "h1.hero", text: "Hello", viewport: "desktop", status: "open" },
        {
          id: "p2",
          selector: "body > p",
          viewport: "desktop",
          status: "resolved",
          resolvedBy: "agent",
        },
      ],
    };
    vi.mocked(api.setDesignPinStatus).mockResolvedValue(pinned);
    await render(pinned);
    const toggle = host.querySelector('[data-testid="design-panel-comments"]') as HTMLButtonElement;
    expect(toggle.querySelector(".design-badge")?.textContent).toBe("1");
    act(() => toggle.click());
    const panel = host.querySelector('[aria-label="Canvas comments"]')!;
    expect(panel.textContent).toContain("resolved by agent");
    expect(panel.textContent).toContain("Clear resolved");
    await act(async () => {
      button("Resolve").click();
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(api.setDesignPinStatus).toHaveBeenCalledWith("d1", "p1", "resolved");
  });
});
