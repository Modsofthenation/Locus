import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TurnOutcome } from "@/lib/turnOutcome";
import { TurnOutcomeCard } from "./TurnOutcomeCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const outcome: TurnOutcome = {
  assistantId: "a1",
  files: [{ path: "src/add.ts", additions: 2, deletions: 1 } as TurnOutcome["files"][number]],
  patches: [],
  commands: 1,
  tests: [{ command: "npm test", passed: true }],
  durationMs: 75_000,
};

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function render(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
});

describe("TurnOutcomeCard", () => {
  it("opens failed checks, links their recorded output and identifies missing verification", () => {
    const el = render(
      <TurnOutcomeCard
        sessionId="s1"
        outcome={{
          ...outcome,
          checks: [
            {
              category: "Lint",
              command: "npm run lint",
              passed: false,
              output: "Unexpected token",
            },
          ],
        }}
        onContinue={vi.fn()}
        onOpenPath={vi.fn()}
      />,
    );
    expect(el.querySelector(".chat-verification[open]")?.textContent).toContain("1 failed");
    expect(el.querySelector(".chat-verification pre")?.textContent).toBe("Unexpected token");
    expect(el.textContent).toContain("Build · Not applicable by default");
    expect(el.textContent).toContain("Types · Not run");
  });
  it("shows spend over $0 and keeps tokens and time as hover detail", () => {
    const el = render(
      <TurnOutcomeCard
        sessionId="s1"
        outcome={outcome}
        usageText="2,200 in · 80 out · $0.01"
        onOpenPath={() => undefined}
        onContinue={() => undefined}
      />,
    );
    const usage = el.querySelector("[data-testid=turn-outcome-usage]") as HTMLElement;
    expect(usage.getAttribute("title")).toBe("This turn: 2,200 in · 80 out · $0.01 · 1m 15s");
    expect(el.querySelector("[data-testid=turn-outcome-cost]")?.textContent).toBe(
      "This turn $0.01",
    );
    const detail = el.querySelector("[data-testid=turn-outcome-usage-detail]") as HTMLElement;
    expect(detail.classList.contains("usage-quiet")).toBe(true);
    expect(detail.textContent).toBe(" · 2,200 in · 80 out · 1m 15s");
  });

  it("hides a $0 usage line until hover or focus", () => {
    const el = render(
      <TurnOutcomeCard
        sessionId="s1"
        outcome={outcome}
        usageText="76,111 in · 285 out · $0"
        onOpenPath={() => undefined}
        onContinue={() => undefined}
      />,
    );
    expect(el.querySelector("[data-testid=turn-outcome-cost]")).toBeNull();
    const detail = el.querySelector("[data-testid=turn-outcome-usage-detail]") as HTMLElement;
    expect(detail.classList.contains("usage-quiet")).toBe(true);
    // Labelled so it can't be confused with the composer's last-request usage.
    expect(detail.textContent).toBe("This turn · 76,111 in · 285 out · $0 · 1m 15s");
    // The headline stays visible outside the quiet span.
    expect(el.querySelector(".turn-outcome-title")?.closest(".usage-quiet")).toBeNull();
  });

  it("offers Merge only when given a merge action, and reports failures", async () => {
    const plain = render(
      <TurnOutcomeCard
        sessionId="s1"
        outcome={outcome}
        onOpenPath={() => undefined}
        onContinue={() => undefined}
      />,
    );
    expect([...plain.querySelectorAll("button")].some((b) => b.textContent === "Merge")).toBe(
      false,
    );
    act(() => root?.unmount());
    plain.remove();

    const onMerge = vi.fn().mockRejectedValue(new Error("Merge conflict in src/add.ts"));
    const el = render(
      <TurnOutcomeCard
        sessionId="s1"
        outcome={outcome}
        onOpenPath={() => undefined}
        onContinue={() => undefined}
        onMerge={onMerge}
      />,
    );
    const merge = [...el.querySelectorAll("button")].find((b) => b.textContent === "Merge")!;
    await act(async () => {
      merge.click();
    });
    expect(onMerge).toHaveBeenCalledOnce();
    expect(el.querySelector("[role=alert]")?.textContent).toBe("Merge conflict in src/add.ts");
  });
});
