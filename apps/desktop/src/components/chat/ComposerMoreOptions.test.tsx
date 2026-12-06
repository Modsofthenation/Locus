import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ComposerMoreOptions, type ComposerMoreOptionsProps } from "./ComposerMoreOptions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ComposerMoreOptions", () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function render(overrides: Partial<ComposerMoreOptionsProps> = {}) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(
        <ComposerMoreOptions
          hostChat={false}
          hasRepo
          network="restricted"
          maxUsd=""
          namedEnvId=""
          environments={[]}
          branchLock={false}
          onNetworkChange={() => undefined}
          onMaxUsdChange={() => undefined}
          onNamedEnvChange={() => undefined}
          onBranchLockChange={() => undefined}
          bypassGates={[]}
          onBypassGatesChange={() => undefined}
          {...overrides}
        />,
      );
    });
  }

  const advanced = () =>
    host.querySelector<HTMLDetailsElement>("[data-testid='composer-more-advanced']")!;

  it("keeps Branch lock visible and tucks the rarely used settings under Advanced", async () => {
    await render();
    expect(advanced().open).toBe(false);
    const lock = host.querySelector('[aria-label="Branch lock"]')!;
    expect(advanced().contains(lock)).toBe(false);
    for (const selector of [
      '[aria-label="Jail"]',
      '[aria-label="Spend cap (USD)"]',
      "[data-testid='composer-harness-gates']",
    ]) {
      expect(advanced().contains(host.querySelector(selector))).toBe(true);
    }
    expect(advanced().textContent).toContain("Named environment");
  });

  it.each([
    ["a spend cap", { maxUsd: "10" }],
    ["an open network", { network: "open" as const }],
    ["a bypassed gate", { bypassGates: ["test-gate" as const] }],
    ["a named environment", { namedEnvId: "env-1" }],
  ])("opens Advanced when %s is already set", async (_label, overrides) => {
    await render(overrides);
    expect(advanced().open).toBe(true);
  });
});
