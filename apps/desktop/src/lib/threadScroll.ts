export const STICK_BOTTOM_PX = 80;

export function isStuckToBottom(
  el: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
  slack = STICK_BOTTOM_PX,
): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= slack;
}

export function pinThreadToLatest(
  el: Pick<HTMLElement, "scrollTop" | "scrollHeight"> | null | undefined,
): void {
  if (!el) return;
  el.scrollTop = el.scrollHeight;
}

/** Pin now and after the next two frames, once layout/images can change scrollHeight. */
export function schedulePinThreadToLatest(el: HTMLElement | null | undefined): () => void {
  pinThreadToLatest(el);
  if (!el || typeof requestAnimationFrame !== "function") return () => undefined;
  let second = 0;
  const first = requestAnimationFrame(() => {
    pinThreadToLatest(el);
    second = requestAnimationFrame(() => pinThreadToLatest(el));
  });
  return () => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

/** Keep the thread at latest while its size is still settling (open chat, images, zoom). */
export function observePinThreadToLatest(el: HTMLElement | null | undefined): () => void {
  const stopRaf = schedulePinThreadToLatest(el);
  if (!el || typeof ResizeObserver === "undefined") return stopRaf;
  const pin = () => pinThreadToLatest(el);
  const ro = new ResizeObserver(pin);
  ro.observe(el);
  for (const child of el.children) ro.observe(child);
  return () => {
    stopRaf();
    ro.disconnect();
  };
}

/** Back at the bottom: close enough to resume following new output. */
export const REPIN_BOTTOM_PX = 16;

export type ScrollSample = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;

/**
 * Whether the thread should keep following new output after a scroll event.
 * While following, any upward move the content did not cause (scrollTop went down while
 * scrollHeight did not shrink) or a jump far from the bottom stops following. While not
 * following, only reaching the bottom again resumes it.
 */
export function followAfterScroll(
  following: boolean,
  prev: ScrollSample | null,
  next: ScrollSample,
): boolean {
  // Within a few pixels of the bottom is the bottom: a growing viewport (the composer
  // shrinking after a send) clamps scrollTop upwards, and zoom leaves fractional gaps.
  if (isStuckToBottom(next, REPIN_BOTTOM_PX)) return true;
  if (!following) return false;
  if (prev && next.scrollTop < prev.scrollTop - 1 && next.scrollHeight >= prev.scrollHeight) {
    return false;
  }
  return isStuckToBottom(next);
}

/** How long scroll-up intent may take to move the thread before it counts as nothing. */
export const INTENT_SETTLE_MS = 250;

/** Keys that scroll a focused thread up (the reader wants to look back). */
export function isScrollUpKey(event: Pick<KeyboardEvent, "key" | "shiftKey">): boolean {
  return (
    event.key === "PageUp" ||
    event.key === "Home" ||
    event.key === "ArrowUp" ||
    (event.key === " " && event.shiftKey)
  );
}

/** "Jump to latest", with how many rows arrived since the reader scrolled away. */
export function jumpToLatestLabel(newCount: number): string {
  return newCount > 0 ? `Jump to latest · ${newCount} new` : "Jump to latest";
}

/**
 * Watch for the reader scrolling up on purpose (wheel, touch drag, keys) and call `onUp`
 * before the next pin can pull the thread back down. Scrollbar drags show up as an upward
 * scroll the content did not cause; `followAfterScroll` catches those.
 */
export function observeScrollUpIntent(el: HTMLElement | null, onUp: () => void): () => void {
  if (!el) return () => undefined;
  let touchY: number | null = null;
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) onUp();
  };
  const onTouchStart = (event: TouchEvent) => {
    touchY = event.touches[0]?.clientY ?? null;
  };
  const onTouchMove = (event: TouchEvent) => {
    const y = event.touches[0]?.clientY;
    // Finger moving down drags the content down: the reader is scrolling up.
    if (touchY != null && y != null && y > touchY + 4) onUp();
    if (y != null) touchY = y;
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select")) {
      return;
    }
    if (isScrollUpKey(event)) onUp();
  };
  el.addEventListener("wheel", onWheel, { passive: true });
  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchmove", onTouchMove, { passive: true });
  el.addEventListener("keydown", onKey);
  return () => {
    el.removeEventListener("wheel", onWheel);
    el.removeEventListener("touchstart", onTouchStart);
    el.removeEventListener("touchmove", onTouchMove);
    el.removeEventListener("keydown", onKey);
  };
}
