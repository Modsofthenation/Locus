import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TurnErrorCard } from "./TurnErrorCard";

it("waits for explicit opt-in, supports cancellation and retries only once", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const retry = vi.fn();
  try {
    act(() =>
      root.render(
        <TurnErrorCard
          info={{ kind: "rate_limit", title: "Rate limited", hint: "Wait" }}
          raw="Retry in 5s"
          createdAt={new Date().toISOString()}
          onRetry={retry}
        />,
      ),
    );
    const toggle = host.querySelector("button")!;
    act(() => toggle.click());
    act(() => toggle.click());
    act(() => vi.advanceTimersByTime(2000));
    expect(retry).not.toHaveBeenCalled();
    expect(toggle.textContent).toContain("Retry automatically");
    act(() => toggle.click());
    act(() => vi.advanceTimersByTime(3000));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(10000));
    expect(retry).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
