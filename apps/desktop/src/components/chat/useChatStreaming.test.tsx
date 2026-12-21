import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useChatStreaming } from "./useChatStreaming";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function Reply({ value, live }: { value: string; live: boolean }) {
  return <span>{useChatStreaming(value, live)}</span>;
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function mount() {
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (value: string, live = true) =>
    act(() => {
      root.render(<Reply value={value} live={live} />);
    });
  const unmount = () => act(() => root.unmount());
  show("Hello");
  return { show, host, unmount };
}
it("buffers bursts, drains on frames and flushes the final text", () => {
  vi.useFakeTimers();
  const { show, host, unmount } = mount();
  const full = "Hello" + "🪐".repeat(90);
  show(full);
  act(() => vi.advanceTimersToNextFrame());
  expect(host.textContent!.length).toBeGreaterThan(5);
  expect(host.textContent!.length).toBeLessThan(full.length);
  expect(host.textContent!.endsWith("🪐")).toBe(true);
  act(() => vi.advanceTimersByTime(500));
  expect(host.textContent).toBe(full);
  show(full + full);
  show(full + full + "!", false);
  expect(host.textContent).toBe(full + full + "!");
  unmount();
});
it("honours reduced motion and replaces non-prefix updates immediately", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { show, host, unmount } = mount();
  const text = "Hello" + "x".repeat(200);
  show(text);
  expect(host.textContent).toBe(text);
  show("Correction");
  expect(host.textContent).toBe("Correction");
  unmount();
});
