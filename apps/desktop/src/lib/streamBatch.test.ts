import { describe, expect, it } from "vitest";
import { createStreamBatcher, type StreamChunk } from "./streamBatch";

function harness() {
  const emitted: StreamChunk[][] = [];
  const frames: Array<() => void> = [];
  const batcher = createStreamBatcher(
    (chunks) => emitted.push(chunks),
    (cb) => frames.push(cb),
    (handle) => {
      frames[handle - 1] = () => undefined;
    },
  );
  const runFrame = () => {
    const cbs = frames.splice(0);
    for (const cb of cbs) cb();
  };
  return { emitted, frames, batcher, runFrame };
}

const d = (delta: string, messageId = "m1", sessionId = "s1"): StreamChunk => ({
  kind: "delta",
  sessionId,
  messageId,
  delta,
});

describe("createStreamBatcher", () => {
  it("concatenates chunks per message and emits once per frame", () => {
    const h = harness();
    h.batcher.push(d("Hel"));
    h.batcher.push(d("lo"));
    h.batcher.push(d("x", "m2"));
    h.batcher.push({ kind: "thinkingDelta", sessionId: "s1", messageId: "m1", delta: "hm" });
    expect(h.emitted).toEqual([]);
    expect(h.frames).toHaveLength(1);
    h.runFrame();
    expect(h.emitted).toEqual([
      [
        d("Hello"),
        d("x", "m2"),
        { kind: "thinkingDelta", sessionId: "s1", messageId: "m1", delta: "hm" },
      ],
    ]);
  });

  it("flushes one session synchronously and leaves the others for the frame", () => {
    const h = harness();
    h.batcher.push(d("a", "m1", "s1"));
    h.batcher.push(d("b", "m9", "s2"));
    h.batcher.flushSession("s1");
    expect(h.emitted).toEqual([[d("a", "m1", "s1")]]);
    h.runFrame();
    expect(h.emitted[1]).toEqual([d("b", "m9", "s2")]);
  });

  it("does not emit empty batches", () => {
    const h = harness();
    h.batcher.flushSession("s1");
    h.batcher.flushAll();
    h.batcher.push(d(""));
    expect(h.emitted).toEqual([]);
  });

  it("flushes what is left on dispose and passes later chunks straight through", () => {
    const h = harness();
    h.batcher.push(d("a"));
    h.batcher.dispose();
    expect(h.emitted).toEqual([[d("a")]]);
    h.batcher.push(d("b"));
    expect(h.emitted[1]).toEqual([d("b")]);
  });
});
