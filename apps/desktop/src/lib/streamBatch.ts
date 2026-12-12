/** Streaming token chunks that can be concatenated before they reach the reducer. */
export type StreamChunk = {
  kind: "delta" | "thinkingDelta";
  sessionId: string;
  messageId: string;
  delta: string;
};

export type StreamBatcher = {
  /** Buffer one chunk; it is flushed on the next frame. */
  push: (chunk: StreamChunk) => void;
  /** Flush now everything buffered for one session (before applying another event for it). */
  flushSession: (sessionId: string) => void;
  /** Flush everything buffered now. */
  flushAll: () => void;
  /** Flush what is left and stop scheduling frames. */
  dispose: () => void;
};

type Schedule = (cb: () => void) => number;
type Cancel = (handle: number) => void;

function defaultSchedule(cb: () => void): number {
  if (typeof requestAnimationFrame === "function") return requestAnimationFrame(cb);
  return setTimeout(cb, 16) as unknown as number;
}

function defaultCancel(handle: number): void {
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle);
  else clearTimeout(handle);
}

/**
 * Coalesce per-token stream chunks into one chunk per (kind, session, message) per frame.
 * Chunks are emitted in first-arrival order, so a message's text stays in order.
 */
export function createStreamBatcher(
  emit: (chunks: StreamChunk[]) => void,
  schedule: Schedule = defaultSchedule,
  cancel: Cancel = defaultCancel,
): StreamBatcher {
  const pending = new Map<string, StreamChunk>();
  let frame: number | null = null;
  let disposed = false;

  function keyOf(chunk: StreamChunk): string {
    return `${chunk.kind}\u0000${chunk.sessionId}\u0000${chunk.messageId}`;
  }

  function flushAll() {
    if (frame != null) {
      cancel(frame);
      frame = null;
    }
    if (!pending.size) return;
    const chunks = [...pending.values()];
    pending.clear();
    emit(chunks);
  }

  function flushSession(sessionId: string) {
    if (!pending.size) return;
    const chunks: StreamChunk[] = [];
    for (const [key, chunk] of pending) {
      if (chunk.sessionId !== sessionId) continue;
      chunks.push(chunk);
      pending.delete(key);
    }
    if (!pending.size && frame != null) {
      cancel(frame);
      frame = null;
    }
    if (chunks.length) emit(chunks);
  }

  function push(chunk: StreamChunk) {
    if (!chunk.delta) return;
    if (disposed) {
      emit([chunk]);
      return;
    }
    const key = keyOf(chunk);
    const existing = pending.get(key);
    if (existing) existing.delta += chunk.delta;
    else pending.set(key, { ...chunk });
    if (frame == null) {
      frame = schedule(() => {
        frame = null;
        flushAll();
      });
    }
  }

  return {
    push,
    flushSession,
    flushAll,
    dispose() {
      flushAll();
      disposed = true;
    },
  };
}
