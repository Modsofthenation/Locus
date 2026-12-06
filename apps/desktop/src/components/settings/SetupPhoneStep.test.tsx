import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocusConfig } from "@locus/shared";
import { api } from "@/lib/api";
import { Store, initialState, reducer, type UiState } from "@/state/store";
import { SetupPhoneStep } from "./SetupPhoneStep";

vi.mock("@/lib/api", () => ({
  api: { setPhone: vi.fn(), config: vi.fn() },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("SetupPhoneStep", () => {
  let host: HTMLDivElement;
  let root: Root;
  let state: UiState;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function mount(config: Partial<LocusConfig> = {}) {
    state = { ...initialState, config: { providers: [], ...config } as unknown as LocusConfig };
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
          <ol>
            <SetupPhoneStep />
          </ol>
        </Store.Provider>
      );
    }
    act(() => root.render(<Slice />));
  }

  it("stays off until asked, then pairs and hands the wizard the paired config", async () => {
    vi.mocked(api.setPhone).mockResolvedValue({
      enabled: true,
      token: "abcd1234efgh5678",
      listenHost: "0.0.0.0",
      port: 7420,
      urls: [
        { address: "192.168.1.20", http: "https://192.168.1.20:7420/pair#t", app: "locus://pair" },
      ],
    });
    const paired = { providers: [], phoneRemote: { enabled: true } } as unknown as LocusConfig;
    vi.mocked(api.config).mockResolvedValue(paired);
    mount();
    expect(api.setPhone).not.toHaveBeenCalled();
    expect(host.querySelector("[data-testid='phone-qr']")).toBeNull();
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("Scan to pair a phone");
    await act(async () => {
      button.click();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(api.setPhone).toHaveBeenCalledWith(true);
    expect(host.querySelector("[data-testid='phone-qr']")?.getAttribute("data-pairing-url")).toBe(
      "https://192.168.1.20:7420/pair#t",
    );
    expect(host.querySelector("[data-testid='setup-phone-token']")).not.toBeNull();
    expect(state.config).toBe(paired);
  });

  it("is disabled when the organization manages phone pairing", () => {
    mount({
      managedPolicy: { active: true, locked: ["phoneRemote"] },
    } as unknown as Partial<LocusConfig>);
    const button = host.querySelector("button")!;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Your organization manages phone pairing");
  });
});
