import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntegrationAccount, LocusConfig, ToolCall } from "@locus/shared";
import { api } from "@/lib/api";
import { Store, initialState, reducer, type UiState } from "@/state/store";
import {
  IntegrationSetupCard,
  integrationSetupDraft,
  upsertIntegration,
} from "./IntegrationSetupCard";

vi.mock("@/lib/api", () => ({
  api: {
    config: vi.fn(),
    saveConfig: vi.fn(async (c: unknown) => c),
    resolveApproval: vi.fn(async () => ({ ok: true })),
    startSlackOauth: vi.fn(),
    startGoogleOauth: vi.fn(),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = "2020-01-01T00:00:00.000Z";
const slack: IntegrationAccount = {
  id: "slack",
  kind: "slack",
  name: "Slack",
  enabled: true,
  baseUrl: "https://slack.com/api",
  token: "xoxb-1",
};
const config = { templates: [], providers: [], integrations: [slack] } as unknown as LocusConfig;
const call: ToolCall = {
  id: "r1",
  name: "request_integration",
  arguments: { kind: "linear", reason: "To read ENG-12" },
  approval: "needed",
  startedAt: at,
};

describe("integrationSetupDraft / upsertIntegration", () => {
  it("reuses (and re-enables) an account of that kind, or starts a fresh one", () => {
    expect(integrationSetupDraft("slack", [{ ...slack, enabled: false }]).enabled).toBe(true);
    expect(integrationSetupDraft("linear", [slack], () => "new")).toEqual({
      id: "new",
      kind: "linear",
      name: "Linear",
      enabled: true,
      baseUrl: "https://api.linear.app",
    });
  });

  it("replaces by id and leaves other rows alone", () => {
    const next = upsertIntegration(config, { ...slack, token: "xoxb-2" });
    expect(next.integrations).toEqual([{ ...slack, token: "xoxb-2" }]);
    const added = upsertIntegration(
      config,
      integrationSetupDraft("linear", [], () => "l"),
    );
    expect(added.integrations?.map((row) => row.kind)).toEqual(["slack", "linear"]);
  });
});

describe("IntegrationSetupCard", () => {
  let host: HTMLDivElement;
  let root: Root;
  let state: UiState;

  beforeEach(() => {
    vi.mocked(api.config).mockResolvedValue(config);
    vi.mocked(api.saveConfig).mockClear();
    vi.mocked(api.resolveApproval).mockClear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    state = { ...initialState, config };
    act(() =>
      root.render(
        <Store.Provider
          value={{
            state,
            dispatch: (action) => {
              state = reducer(state, action);
            },
          }}
        >
          <IntegrationSetupCard sessionId="s1" call={call} />
        </Store.Provider>,
      ),
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function setToken(value: string) {
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function click(testId: string) {
    return act(async () => {
      host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
    });
  }

  it("names the integration and why the agent needs it", () => {
    expect(host.textContent).toContain("Connect Linear");
    expect(host.querySelector('[data-testid="integration-setup-reason"]')?.textContent).toContain(
      "To read ENG-12",
    );
    expect(host.textContent).not.toContain("Remove");
    expect(host.querySelector('[aria-label="Service"]')).toBeNull();
  });

  it("saves the token into config and resumes the turn", async () => {
    setToken("lin_api_x");
    await click("integration-setup-save");
    const saved = vi.mocked(api.saveConfig).mock.calls[0]![0];
    expect(saved.integrations?.map((row) => row.kind)).toEqual(["slack", "linear"]);
    expect(saved.integrations?.[1]?.token).toBe("lin_api_x");
    expect(api.resolveApproval).toHaveBeenCalledWith("s1", "r1", "approved", "connected");
    expect(state.config?.integrations).toHaveLength(2);
  });

  it("keeps the turn paused when no token was entered", async () => {
    await click("integration-setup-save");
    expect(api.resolveApproval).not.toHaveBeenCalled();
    expect(host.textContent).toContain("has no token yet");
  });

  it("Skip resumes the turn without connecting", async () => {
    await click("integration-setup-skip");
    expect(api.saveConfig).not.toHaveBeenCalled();
    expect(api.resolveApproval).toHaveBeenCalledWith("s1", "r1", "denied", undefined);
  });
});
