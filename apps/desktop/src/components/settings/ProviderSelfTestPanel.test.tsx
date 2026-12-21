import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import type { ProviderSelfTest } from "@locus/shared";

const selfTestProviders = vi.fn();
const runLocusFix = vi.fn();
vi.mock("@/lib/api", () => ({
  api: { selfTestProviders: (...a: unknown[]) => selfTestProviders(...a) },
}));
vi.mock("@/lib/locusFix", () => ({ runLocusFix: (...a: unknown[]) => runLocusFix(...a) }));
vi.mock("@/lib/appInfo", () => ({ APP_VERSION: "9.9.9" }));
vi.mock("@/lib/notice", () => ({ showErrorNotice: vi.fn() }));
vi.mock("@/state/store", () => ({
  useStore: () => ({ state: { config: null }, dispatch: vi.fn() }),
}));

import { ProviderSelfTestPanel } from "./ProviderSelfTestPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function result(patch: Partial<ProviderSelfTest>): ProviderSelfTest {
  return {
    providerId: "claude-code",
    providerName: "Claude Code",
    kind: "claude-code",
    cli: true,
    ok: true,
    ms: 2_000,
    steps: [{ id: "turn", label: "Answers a prompt", status: "pass", ms: 1_500 }],
    findings: [],
    ...patch,
  };
}

const failing = result({
  providerId: "codex-cli",
  providerName: "Codex CLI",
  kind: "codex-cli",
  ok: false,
  steps: [{ id: "turn", label: "Answers a prompt", status: "fail", ms: 120_000 }],
  findings: [
    {
      severity: "error",
      area: "locus",
      problem: "Codex CLI started but wrote nothing Locus could read before it timed out.",
      fix: "Check Locus' spawn for this CLI.",
    },
  ],
  transcript: { command: "codex", args: ["exec"], stdout: [], stdoutLines: 0, stderr: "stuck" },
});

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let root: Root | undefined;
  await act(async () => {
    root = createRoot(host);
    root.render(<ProviderSelfTestPanel />);
  });
  return {
    host,
    click: async (testId: string) => {
      await act(async () => {
        host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
      });
    },
    unmount: () => {
      act(() => root?.unmount());
      host.remove();
    },
  };
}

describe("ProviderSelfTestPanel", () => {
  beforeEach(() => {
    selfTestProviders.mockReset();
    runLocusFix.mockReset();
  });

  it("shows each provider's verdict and diagnosis", async () => {
    selfTestProviders.mockResolvedValue({ results: [result({}), failing], platform: "linux x64" });
    const view = await mount();
    await view.click("self-test-run");
    expect(selfTestProviders).toHaveBeenCalledWith({});
    expect(view.host.textContent).toContain("1 of 2 working");
    expect(view.host.querySelector('[data-testid="self-test-claude-code"]')?.textContent).toContain(
      "Working",
    );
    const bad = view.host.querySelector('[data-testid="self-test-codex-cli"]')?.textContent ?? "";
    expect(bad).toContain("Failing");
    expect(bad).toContain("Locus needs a fix");
    expect(bad).toContain("wrote nothing");
    view.unmount();
  });

  it("hands failures to a Locus fix agent running on a provider that passed", async () => {
    selfTestProviders.mockResolvedValue({ results: [failing, result({})], platform: "linux x64" });
    runLocusFix.mockResolvedValue({ id: "s1" });
    const view = await mount();
    await view.click("self-test-run");
    await view.click("self-test-fix");
    expect(runLocusFix).toHaveBeenCalledTimes(1);
    const arg = runLocusFix.mock.calls[0]![0] as Record<string, string>;
    expect(arg.providerId).toBe("claude-code");
    expect(arg.source).toBe("Provider self-test");
    expect(arg.error).toContain("Codex CLI");
    expect(arg.context).toContain("FAILING: Codex CLI");
    expect(arg.context).toContain("stuck");
    expect(arg.context).not.toContain("OK: Claude Code");
    view.unmount();
  });

  it("cannot start a fix when no provider passed", async () => {
    selfTestProviders.mockResolvedValue({ results: [failing], platform: "linux x64" });
    const view = await mount();
    await view.click("self-test-run");
    const fix = view.host.querySelector<HTMLButtonElement>('[data-testid="self-test-fix"]');
    expect(fix?.disabled).toBe(true);
    view.unmount();
  });
});
