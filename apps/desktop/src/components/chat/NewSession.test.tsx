import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, LocusConfig } from "@locus/shared";
import { NewSessionModal } from "./NewSession";
import { api } from "@/lib/api";
import { Store, initialState, type Action } from "@/state/store";

vi.mock("@/lib/api", () => ({
  api: {
    createSession: vi.fn(),
    fanout: vi.fn(),
    browseHost: vi.fn(async () => ({ path: "/", entries: [] })),
    workersStatus: vi.fn(async () => []),
    e2bReleaseTemplate: vi.fn(),
    latestE2BTemplateBuild: vi.fn(),
    setupCloudWorker: vi.fn(),
    saveConfig: vi.fn(),
    images: vi.fn(async () => []),
    listImages: vi.fn(async () => []),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const provider = (id: string, name: string, model: string) => ({
  id,
  name,
  kind: "openai-compatible" as const,
  baseUrl: "http://127.0.0.1:1/v1",
  models: [model],
  defaultModel: model,
  enabled: true,
  extraHeaders: {},
});

const config = {
  theme: "ember",
  providers: [provider("claude", "Claude Code", "opus"), provider("codex", "Codex CLI", "gpt")],
  templates: [{ id: "ubuntu-24.04", os: "ubuntu", name: "Ubuntu" }],
  hardwareProfiles: [],
  forges: [],
  workers: [],
  advanced: { dataDir: "/tmp", bindHost: "127.0.0.1", bindPort: 7420 },
} as unknown as LocusConfig;

const session = (id: string): AgentSession => ({
  id,
  title: "t",
  os: "ubuntu",
  templateId: "ubuntu-24.04",
  providerId: "claude",
  model: "opus",
  status: "idle",
  messages: [],
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
});

describe("NewSessionModal parallel agents", () => {
  let host: HTMLDivElement;
  let root: Root;
  let actions: Action[];

  beforeEach(() => {
    localStorage.clear();
    actions = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  async function render() {
    await act(async () => {
      root.render(
        <Store.Provider
          value={{
            state: {
              ...initialState,
              config,
              newOpen: true,
              newRuntime: "host",
              newHostDir: "/home/me/repo",
              newPrompt: "make the build faster",
              newRepoUrl: "https://github.com/example/repo",
            },
            dispatch: (action) => actions.push(action),
          }}
        >
          <NewSessionModal />
        </Store.Provider>,
      );
    });
  }

  const byText = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === label) as
      HTMLButtonElement | undefined;

  it("fans the task out to the primary pick plus each added agent", async () => {
    vi.mocked(api.fanout).mockResolvedValue({
      parent: session("p"),
      workers: [session("w1"), session("w2")],
    });
    await render();
    await act(async () => byText("+ Add agent")!.click());
    expect(byText("Start 2 agents")).toBeDefined();
    await act(async () => byText("Start 2 agents")!.click());
    expect(api.createSession).not.toHaveBeenCalled();
    const body = vi.mocked(api.fanout).mock.calls[0]![0];
    expect(body.prompt).toBe("make the build faster");
    expect(body.create.prompt).toBeUndefined();
    expect(body.create.hostDir).toBe("/home/me/repo");
    expect(body.agents).toEqual([
      { providerId: "claude", model: "opus" },
      { providerId: "codex", model: "gpt" },
    ]);
    expect(actions).toContainEqual({ type: "select", id: "p" });
    expect(actions.filter((a) => a.type === "session")).toHaveLength(3);
  });

  it("creates a single worktree agent when the toggle is on", async () => {
    vi.mocked(api.createSession).mockResolvedValue(session("s"));
    await render();
    const toggle = [...document.querySelectorAll("label")]
      .find((l) => l.textContent?.includes("new git worktree"))!
      .querySelector("input")!;
    await act(async () => toggle.click());
    await act(async () => byText("Start chat")!.click());
    expect(api.fanout).not.toHaveBeenCalled();
    expect(vi.mocked(api.createSession).mock.calls[0]![0]).toMatchObject({
      runtime: "host",
      hostDir: "/home/me/repo",
      worktree: true,
      prompt: "make the build faster",
    });
  });

  it("verifies E2B before launching the existing prompt, repository, and model on the cloud worker", async () => {
    vi.mocked(api.e2bReleaseTemplate).mockResolvedValue({
      release: {
        version: "0.33.0",
        template: "locus/locus-worker-v0-32-0",
        templateId: "tpl-1",
        rate: { hourlyUsd: 0.6, verifiedOn: new Date().toISOString().slice(0, 10) },
      },
    });
    vi.mocked(api.setupCloudWorker).mockImplementation(async (input) => {
      const worker = { ...input, token: "••••••••" };
      return { worker, config: { ...config, workers: [worker] } };
    });
    vi.mocked(api.createSession).mockResolvedValue(session("cloud"));
    await render();
    await act(async () => byText("Set up cloud")!.click());
    expect(byText("Start chat")).toBeUndefined();
    expect(byText("This machine")).toBeUndefined();
    expect(host.querySelector('[aria-label="Cloud provider: E2B"]')).toBeTruthy();
    expect(host.querySelector("[data-testid='new-session-more-options']")).toBeNull();
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector<HTMLDetailsElement>(".cloud-setup-advanced")?.open).toBe(false);
    expect(host.textContent).toContain("Session compute limit: USD 0.17.");
    expect(byText("Verify and launch")?.disabled).toBe(true);
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        password,
        "test-key",
      );
      password.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => byText("Verify and launch")!.click());
    const [worker] = vi.mocked(api.setupCloudWorker).mock.calls[0]!;
    expect(worker).toMatchObject({
      token: "test-key",
      maxConcurrent: 1,
      sandbox: { maxMinutes: 15, maxUsd: 0.17, template: "locus/locus-worker-v0-32-0" },
    });
    expect(api.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        backendId: worker.id,
        placement: "worker",
        runtime: "host",
        startVm: true,
        hostDir: undefined,
        prompt: "make the build faster",
        repo: expect.objectContaining({ url: "https://github.com/example/repo.git" }),
        providerId: "claude",
        model: "opus",
      }),
    );
    expect(actions).toContainEqual({ type: "select", id: "cloud" });
  });

  const cloudFingerprint = `sha256:${"ab".repeat(32)}`;
  const fargateConfig = JSON.stringify({
    schema: "locus-fargate-worker/v1",
    name: "locus-workers",
    region: "us-east-1",
    cluster: "arn:aws:ecs:us-east-1:123456789012:cluster/locus-workers",
    taskDefinition: "arn:aws:ecs:us-east-1:123456789012:task-definition/locus-worker:1",
    subnet: "subnet-0123456789abcdef0",
    securityGroup: "sg-0123456789abcdef0",
    allowedSizes: ["1-2"],
  });
  const sandboxPricing = { "All-in hourly rate (USD)": "0.60" };
  it.each([
    {
      provider: "Daytona",
      kind: "daytona",
      runtime: "host",
      fields: { "API key": "demo-key", "Snapshot name": "locus", ...sandboxPricing },
    },
    {
      provider: "Modal",
      kind: "modal",
      runtime: "host",
      fields: {
        "Modal app name": "locus",
        "Token ID": "ak-demo",
        "Token secret": "demo-secret",
        "Image ID": "im-demo",
        ...sandboxPricing,
      },
    },
    {
      provider: "Runloop",
      kind: "runloop",
      runtime: "host",
      fields: { "API key": "demo-key", "Blueprint ID": "demo-blueprint", ...sandboxPricing },
    },
    {
      provider: "AWS Fargate",
      kind: "fargate",
      runtime: "host",
      fields: {
        "CloudFormation WorkerConfig": fargateConfig,
        "AWS access key ID": "AKIADEMO",
        "AWS secret access key": "demo-secret",
      },
    },
    {
      provider: "Azure",
      kind: "azure",
      runtime: "host",
      fields: {
        "Tenant ID": "tenant",
        "Client ID": "app",
        "Client secret": "demo-secret",
        "Subscription ID": "sub",
        "Resource group": "workers",
        "Azure region": "eastus",
        "Locus worker image": "ghcr.io/demo/locus-worker:1",
      },
    },
    {
      provider: "Google Cloud",
      kind: "gcp",
      runtime: "docker",
      fields: {
        "Project ID": "demo-project",
        Zone: "us-central1-a",
        "Instance template": "locus-worker",
        "Google Cloud access token": "demo-key",
        "Worker TLS fingerprint": cloudFingerprint,
      },
    },
    {
      provider: "Cloud VM",
      kind: "cloud",
      runtime: "docker",
      fields: {
        "Worker pairing line": `locus-worker:add?url=https%3A%2F%2Fworker.example%3A7421&fp=${cloudFingerprint}&token=demo-key`,
        "VM hourly rate (USD)": "0.60",
      },
    },
  ])(
    "launches a prepared $provider worker without losing the agent draft",
    async ({ provider, kind, runtime, fields }) => {
      vi.mocked(api.e2bReleaseTemplate).mockResolvedValue({ release: null });
      vi.mocked(api.latestE2BTemplateBuild).mockResolvedValue({ build: null });
      vi.mocked(api.setupCloudWorker).mockImplementation(async (worker) => ({
        worker,
        config: { ...config, workers: [worker] },
      }));
      vi.mocked(api.createSession).mockResolvedValue(session("cloud"));
      await render();
      await act(async () => byText("Set up cloud")!.click());
      await act(async () =>
        (host.querySelector('[aria-label="Cloud provider: E2B"]') as HTMLButtonElement).click(),
      );
      await act(async () => byText(provider)!.click());
      expect(host.querySelector(`[aria-label="Cloud provider: ${provider}"]`)).toBeTruthy();
      expect(byText("Verify and launch")?.disabled).toBe(true);
      await act(async () => {
        for (const [label, value] of Object.entries(fields)) {
          const element = [...host.querySelectorAll<HTMLLabelElement>("label[for]")].find(
            (row) => row.textContent?.trim() === label,
          )?.control;
          expect(element).toBeTruthy();
          const prototype =
            element instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
          element!.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      expect(byText("Verify and launch")?.disabled).toBe(false);
      await act(async () => byText("Verify and launch")!.click());
      const [worker] = vi.mocked(api.setupCloudWorker).mock.calls[0]!;
      expect(worker.kind).toBe(kind);
      expect(api.createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          backendId: worker.id,
          placement: "worker",
          runtime,
          startVm: true,
          ...(runtime === "docker" ? { dockerImage: worker.allowedImages?.[0] } : {}),
          prompt: "make the build faster",
          repo: expect.objectContaining({ url: "https://github.com/example/repo.git" }),
          providerId: "claude",
          model: "opus",
        }),
      );
    },
  );

  it("returns to local placement without losing the task", async () => {
    vi.mocked(api.e2bReleaseTemplate).mockResolvedValue({ release: null });
    vi.mocked(api.latestE2BTemplateBuild).mockResolvedValue({ build: null });
    await render();
    await act(async () => byText("Set up cloud")!.click());
    expect(host.querySelector("[aria-label='Agent runtime']")).toBeNull();
    expect(host.querySelector("textarea")).toBeNull();
    await act(async () => byText("Back to task")!.click());
    expect(byText("This machine")).toBeDefined();
    expect(document.activeElement).toBe(byText("Set up cloud"));
    expect(byText("Start chat")?.disabled).toBe(false);
    expect(host.querySelector("textarea")?.value).toBe("make the build faster");
  });

  it("does not request a worktree by default", async () => {
    vi.mocked(api.createSession).mockResolvedValue(session("s"));
    await render();
    await act(async () => byText("Start chat")!.click());
    expect(vi.mocked(api.createSession).mock.calls[0]![0].worktree).toBeUndefined();
  });
});

describe("NewSessionModal progressive disclosure", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  async function render(extra: Partial<LocusConfig> = {}, runtime: "host" | "docker" = "host") {
    await act(async () => {
      root.render(
        <Store.Provider
          value={{
            state: {
              ...initialState,
              config: { ...config, ...extra },
              newOpen: true,
              newRuntime: runtime,
              newHostDir: "/home/me/repo",
              newPrompt: "",
            },
            dispatch: () => undefined,
          }}
        >
          <NewSessionModal />
        </Store.Provider>,
      );
    });
  }

  const more = () =>
    host.querySelector<HTMLDetailsElement>("[data-testid='new-session-more-options']")!;
  const limits = () => host.querySelector<HTMLElement>("[data-testid='new-session-advanced']");
  const spendCap = () => host.querySelector<HTMLInputElement>('[aria-label="Spend cap (USD)"]')!;
  const tab = (label: string) =>
    [...more().querySelectorAll<HTMLButtonElement>("[role='tab']")].find((b) =>
      b.textContent?.startsWith(label),
    )!;

  it("puts the task first and keeps every option under a collapsed Customize group", async () => {
    await render({}, "docker");
    const textarea = host.querySelector("textarea")!;
    const runtimes = host.querySelector("[aria-label='Agent runtime']")!;
    expect(
      textarea.compareDocumentPosition(runtimes) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(more().open).toBe(false);
    expect([...more().querySelectorAll("[role='tab']")].map((b) => b.textContent)).toEqual([
      "Repository",
      "Behavior",
      "Tools",
      "Machine",
      "Limits",
    ]);
  });

  it("keeps environment, network, and spend cap on the Limits tab", async () => {
    await render({}, "docker");
    expect(limits()).toBeNull();
    // Branch lock lives with the repository, not with limits.
    expect(
      [...more().querySelectorAll("label")].some((l) =>
        l.textContent?.includes("Lock branch after create"),
      ),
    ).toBe(true);
    await act(async () => tab("Limits").click());
    expect(limits()!.contains(host.querySelector(".env-picker"))).toBe(true);
    expect(limits()!.contains(spendCap())).toBe(true);
    expect(limits()!.querySelector('[aria-label="Jail"], [aria-label^="Jail: "]')).toBeTruthy();
  });

  it("hides the Machine tab for host agents", async () => {
    await render();
    expect(tab("Machine")).toBeUndefined();
  });

  it("opens Customize on Limits when a limit is already set", async () => {
    await render(
      {
        managedPolicy: {
          active: true,
          locked: [],
          policy: { sandbox: { defaultJail: "none" } },
        },
      } as unknown as Partial<LocusConfig>,
      "docker",
    );
    expect(more().open).toBe(true);
    expect(tab("Limits").getAttribute("aria-selected")).toBe("true");
    expect(tab("Limits").querySelector(".tab-dot")).toBeTruthy();
  });

  it("marks a tab as changed once a spend cap is entered", async () => {
    await render();
    await act(async () => tab("Limits").click());
    expect(tab("Limits").querySelector(".tab-dot")).toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(spendCap(), "5");
      spendCap().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(tab("Limits").querySelector(".tab-dot")).toBeTruthy();
    expect(more().querySelector("summary")!.textContent).toContain("1 section changed");
  });

  it("switches runtime from the cards and keeps the summary in step", async () => {
    await render({}, "docker");
    const card = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>(".runtime-card")].find((b) =>
        b.textContent?.startsWith(label),
      )!;
    expect(card("Docker").getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector(".new-agent-summary")!.textContent).toContain("Docker");
    await act(async () => card("Host").click());
    expect(card("Host").getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector(".new-agent-summary")!.textContent).toContain("This machine");
    expect(host.querySelector(".new-agent-summary")!.textContent).toContain("repo");
  });

  it("creates the agent with Ctrl+Enter from the task", async () => {
    vi.mocked(api.createSession).mockResolvedValue(session("s"));
    await render();
    const textarea = host.querySelector("textarea")!;
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
    });
    expect(api.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ runtime: "host", hostDir: "/home/me/repo" }),
    );
  });
});
