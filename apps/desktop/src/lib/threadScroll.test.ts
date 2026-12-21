import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  followAfterScroll,
  isScrollUpKey,
  jumpToLatestLabel,
  observeScrollUpIntent,
  isStuckToBottom,
  observePinThreadToLatest,
  pinThreadToLatest,
  schedulePinThreadToLatest,
  STICK_BOTTOM_PX,
} from "./threadScroll";

const dir = dirname(fileURLToPath(import.meta.url));
const css = [
  readFileSync(join(dir, "../index.css"), "utf8"),
  readFileSync(join(dir, "../styles/phone.css"), "utf8"),
].join("\n");

describe("isStuckToBottom", () => {
  it("treats a small gap as stuck and a larger gap as pinned", () => {
    expect(isStuckToBottom({ scrollTop: 920, scrollHeight: 1000, clientHeight: 80 })).toBe(true);
    expect(isStuckToBottom({ scrollTop: 0, scrollHeight: 1000, clientHeight: 80 })).toBe(false);
    expect(
      isStuckToBottom({
        scrollTop: 1000 - 80 - STICK_BOTTOM_PX,
        scrollHeight: 1000,
        clientHeight: 80,
      }),
    ).toBe(true);
    expect(
      isStuckToBottom({
        scrollTop: 1000 - 80 - STICK_BOTTOM_PX - 1,
        scrollHeight: 1000,
        clientHeight: 80,
      }),
    ).toBe(false);
  });
});

describe("chat thread scroll CSS", () => {
  it("opts the thread out of overflow anchoring so a tall message cannot snap the viewport", () => {
    expect(css).toMatch(/\.thread \{[\s\S]*?min-height:\s*0/);
    expect(css).toMatch(/\.thread \{[\s\S]*?overflow-anchor:\s*none/);
    expect(css).toMatch(/\.mobile-thread \{[\s\S]*?overflow-anchor:\s*none/);
  });

  it("stops the in-progress task icon when the operator prefers reduced motion", () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.task-list li\[data-status="in_progress"\] \.task-list-icon/,
    );
  });
});

describe("pinThreadToLatest", () => {
  it("sets scrollTop to scrollHeight", () => {
    const el = { scrollTop: 12, scrollHeight: 1800 };
    pinThreadToLatest(el);
    expect(el.scrollTop).toBe(1800);
  });

  it("pins again after animation frames once the thread grows", async () => {
    const el = document.createElement("div");
    let height = 400;
    let top = 0;
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(el, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });
    const stop = schedulePinThreadToLatest(el);
    expect(top).toBe(400);
    height = 2200;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    expect(top).toBe(2200);
    stop();
  });

  it("pins when the observed thread resizes", () => {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          callbacks.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    const el = document.createElement("div");
    let height = 400;
    let top = 0;
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(el, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });
    const stop = observePinThreadToLatest(el);
    expect(top).toBe(400);
    height = 2600;
    callbacks[0]?.();
    expect(top).toBe(2600);
    stop();
    vi.unstubAllGlobals();
  });
});

describe("followAfterScroll", () => {
  it("keeps following when the viewport grows and clamps the scroll position", () => {
    const before = { scrollTop: 500, scrollHeight: 1000, clientHeight: 500 };
    expect(followAfterScroll(true, before, { ...before, clientHeight: 560, scrollTop: 440 })).toBe(
      true,
    );
  });
  const at = (scrollTop: number, scrollHeight = 1000) => ({
    scrollTop,
    scrollHeight,
    clientHeight: 100,
  });

  it("stops following on a small upward scroll the content did not cause", () => {
    expect(followAfterScroll(true, at(900), at(880))).toBe(false);
  });

  it("keeps following when the content grew or shrank under the reader", () => {
    expect(followAfterScroll(true, at(900), at(900, 1050))).toBe(true);
    expect(followAfterScroll(true, at(900), at(850, 950))).toBe(true);
  });

  it("keeps following when zoom leaves a fractional gap after a clamp", () => {
    const before = { scrollTop: 500, scrollHeight: 1000, clientHeight: 500 };
    expect(
      followAfterScroll(true, before, { ...before, clientHeight: 558.5, scrollTop: 440 }),
    ).toBe(true);
  });

  it("stops following after a jump far from the bottom", () => {
    expect(followAfterScroll(true, null, at(0))).toBe(false);
  });

  it("resumes only at the bottom once unpinned", () => {
    expect(followAfterScroll(false, at(800), at(850))).toBe(false);
    expect(followAfterScroll(false, at(850), at(895))).toBe(true);
  });
});

describe("isScrollUpKey", () => {
  it("matches keys that scroll up", () => {
    expect(isScrollUpKey({ key: "PageUp", shiftKey: false })).toBe(true);
    expect(isScrollUpKey({ key: "Home", shiftKey: false })).toBe(true);
    expect(isScrollUpKey({ key: "ArrowUp", shiftKey: false })).toBe(true);
    expect(isScrollUpKey({ key: " ", shiftKey: true })).toBe(true);
    expect(isScrollUpKey({ key: "ArrowDown", shiftKey: false })).toBe(false);
    expect(isScrollUpKey({ key: " ", shiftKey: false })).toBe(false);
  });
});

describe("jumpToLatestLabel", () => {
  it("adds the new-row count", () => {
    expect(jumpToLatestLabel(0)).toBe("Jump to latest");
    expect(jumpToLatestLabel(3)).toBe("Jump to latest · 3 new");
  });
});

describe("observeScrollUpIntent", () => {
  it("reports upward wheel and keys, not downward or typing", () => {
    const el = document.createElement("div");
    const input = document.createElement("textarea");
    el.appendChild(input);
    const onUp = vi.fn();
    const stop = observeScrollUpIntent(el, onUp);
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
    expect(onUp).not.toHaveBeenCalled();
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    expect(onUp).toHaveBeenCalledTimes(1);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }));
    expect(onUp).toHaveBeenCalledTimes(2);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(onUp).toHaveBeenCalledTimes(2);
    stop();
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    expect(onUp).toHaveBeenCalledTimes(2);
  });
});
