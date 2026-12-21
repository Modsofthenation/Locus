import {
  UBUNTU_DEFAULT_HARDWARE,
  defaultNetworking,
  type AgentSession,
  type LocusConfig,
  type SetupStatus,
} from "@locus/shared";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmptyState } from "@/components/layout/EmptyState";
import { api } from "@/lib/api";
import { paletteItems } from "@/lib/palette";
import { Store, initialState, reducer, type UiState } from "@/state/store";
import { SampleTaskButton } from "./SampleTaskButton";
import { SetupWizard } from "./SetupWizard";

vi.mock("@/lib/api", () => ({
  api: {
    images: vi.fn(async () => []),
    workersStatus: vi.fn(async () => []),
    saveConfig: vi.fn(async (config: unknown) => config),
    setup: vi.fn(),
    startSampleTask: vi.fn(),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const config: LocusConfig = {
  theme: "ember",
  providers: [
    {
      id: "p1",
      name: "OpenAI",
      kind: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
      models: ["gpt-4.1"],
      defaultModel: "gpt-4.1",
      enabled: true,
      extraHeaders: {},
    },
  ],
  templates: [
    {
      id: "ubuntu-24.04",
      name: "Ubuntu 24.04 LTS",
      os: "ubuntu",
      description: "Desktop Ubuntu guest",
      isoPath: "/iso/ubuntu.img",
      hardware: { ...UBUNTU_DEFAULT_HARDWARE },
      networking: defaultNetworking("ubuntu", 0),
      createdAt: "2020-01-01T00:00:00.000Z",
      updatedAt: "2020-01-01T00:00:00.000Z",
    },
  ],
  hardwareProfiles: [],
  forges: [],
  advanced: {
    dataDir: "/tmp",
    qemuBinary: "qemu-system-x86_64",
    swtpmBinary: "swtpm",
    ovmfCodePath: "",
    ovmfVarsPath: "",
    maxConcurrentVms: 4,
    defaultAcceleratorAuto: true,
    logLevel: "info",
    bindHost: "127.0.0.1",
    bindPort: 7420,
    openBrowserOnStart: true,
    hostSharePath: "",
  },
};

const setup: SetupStatus = {
  hypervisorKind: "mock",
  qemuFound: false,
  qemuHint: "",
  kvmLabel: "",
  linuxImageReady: false,
  dockerFound: false,
  hasProvider: true,
  hasGoldenImage: false,
  setupCompleted: false,
  ready: true,
  needsWizard: true,
  hostOs: { platform: "linux", label: "Linux" },
  qemuInstall: {
    method: "apt",
    displayCommand: "",
    canInstall: false,
    packages: [],
    manualHint: "",
  },
};

const sample: AgentSession = {
  id: "sample-1",
  title: "Sample race: fix the receipt",
  os: "ubuntu",
  templateId: "ubuntu-24.04",
  runtime: "host",
  providerId: "p1",
  model: "gpt-4.1",
  status: "running",
  messages: [],
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
};

const racers: AgentSession[] = [1, 2, 3].map((n) => ({
  ...sample,
  id: `racer-${n}`,
  title: `Sample race: fix the receipt · ${n} OpenAI`,
}));

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((btn) => btn.textContent === text);
}

async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe("Try a sample task", () => {
  let host: HTMLDivElement;
  let root: Root;
  let state: UiState;

  beforeEach(() => {
    vi.mocked(api.startSampleTask).mockReset();
    vi.mocked(api.startSampleTask).mockResolvedValue({ session: sample, workers: racers });
    vi.mocked(api.saveConfig).mockClear();
    vi.mocked(api.setup).mockResolvedValue({ ...setup, setupCompleted: true, needsWizard: false });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    window.localStorage.removeItem("locus.lastAgent");
  });

  function mount(initial: Partial<UiState>, child: ReactNode) {
    state = { ...initialState, config, setup, ...initial };
    function Slice() {
      return (
        <Store.Provider
          value={{
            state,
            dispatch: (action) => {
              state = reducer(state, action);
              act(() => root.render(<Slice />));
            },
          }}
        >
          {child}
        </Store.Provider>
      );
    }
    act(() => root.render(<Slice />));
  }

  it("finishes the wizard, starts the sample, and opens the new agent", async () => {
    mount({ setupOpen: true }, <SetupWizard />);
    // The wizard's mode step, where it still has one.
    const swarm = host.querySelector<HTMLButtonElement>("[data-testid='setup-mode-swarm']");
    if (swarm) act(() => swarm.click());
    const btn = buttonByText(host, "Race three agents");
    expect(btn).toBeTruthy();
    await act(async () => {
      btn!.click();
      await flush();
    });
    expect(api.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        setupCompleted: true,
        productMode: swarm ? "swarm" : "developer",
        setupFirstTask: "done",
      }),
    );
    expect(api.startSampleTask).toHaveBeenCalledWith({
      providerId: "p1",
      model: "gpt-4.1",
      surface: swarm ? "swarm" : "developer",
      race: true,
    });
    expect(state.setupOpen).toBe(false);
    expect(state.section).toBe("agents");
    // A race lands on its first attempt, where the racing bar is, not the idle parent.
    expect(state.selectedId).toBe("racer-1");
    expect(state.sessions.map((row) => row.id).sort()).toEqual([
      "racer-1",
      "racer-2",
      "racer-3",
      "sample-1",
    ]);
    // The broken receipt opens beside the chat in its Browser preview.
    expect(state.vmCollapsed).toBe(false);
    expect(state.workspaceOpen).toMatchObject({
      sessionId: "racer-1",
      path: "index.html",
      view: "browser",
    });
  });

  it("routes to Settings → Providers when no provider is ready", () => {
    mount(
      {
        setupOpen: true,
        setup: { ...setup, hasProvider: false },
      },
      <SampleTaskButton />,
    );
    expect(buttonByText(host, "Race three agents")).toBeUndefined();
    act(() => {
      buttonByText(host, "Add a provider first")!.click();
    });
    expect(api.startSampleTask).not.toHaveBeenCalled();
    expect(state.setupOpen).toBe(false);
    expect(state.section).toBe("settings");
    expect(state.settingsTab).toBe("providers");
  });

  it("offers the sample on the empty Agents state and marks the first task done", async () => {
    mount({ config: { ...config, setupFirstTask: "pending" }, dockerKind: "mock" }, <EmptyState />);
    const card = host.querySelector("[data-testid='first-task-card']") as HTMLElement;
    expect(card.querySelector("h3")?.textContent).toBe("Race three agents");
    await act(async () => {
      buttonByText(card, "Race three agents")!.click();
      await flush();
    });
    expect(api.startSampleTask).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: "p1", surface: "developer", race: true }),
    );
    expect(api.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({ setupFirstTask: "done" }),
    );
    expect(state.selectedId).toBe("racer-1");
  });

  it("runs one agent instead from the empty Agents state", async () => {
    vi.mocked(api.startSampleTask).mockResolvedValue({ session: sample });
    mount({ config: { ...config, setupFirstTask: "pending" }, dockerKind: "mock" }, <EmptyState />);
    const card = host.querySelector("[data-testid='first-task-card']") as HTMLElement;
    await act(async () => {
      buttonByText(card, "Run one agent instead")!.click();
      await flush();
    });
    expect(vi.mocked(api.startSampleTask).mock.calls[0]?.[0]).not.toHaveProperty("race");
    expect(state.selectedId).toBe("sample-1");
  });

  it("keeps the repo suggestions when a repo is linked, without the sample", () => {
    mount(
      {
        config: { ...config, setupFirstTask: "pending" },
        dockerKind: "mock",
        repos: [
          {
            id: "r1",
            name: "acme/app",
            checkout: { forge: "github", url: "https://github.com/acme/app.git", ref: "main" },
            createdAt: "2020-01-01T00:00:00.000Z",
            updatedAt: "2020-01-01T00:00:00.000Z",
          },
        ],
      },
      <EmptyState />,
    );
    const card = host.querySelector("[data-testid='first-task-card']") as HTMLElement;
    expect(card.textContent).toContain("acme/app");
    expect(buttonByText(card, "Race three agents")).toBeUndefined();
  });

  it("lists the sample race in the command palette", () => {
    const items = paletteItems({ sessions: [], setup, config });
    expect(items.find((row) => row.id === "sample-task")).toMatchObject({
      title: "Race three agents on a sample",
      hint: "Three Host agents fix a broken page, then you pick one",
    });
    const noProvider = paletteItems({
      sessions: [],
      setup: { ...setup, hasProvider: false },
      config,
    });
    expect(noProvider.find((row) => row.id === "sample-task")?.hint).toBe("Add a provider first");
  });
});
