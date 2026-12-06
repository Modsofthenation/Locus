import { afterEach, describe, expect, it, vi } from "vitest";
import { clipFileName, pickClipMime, recordCanvas } from "./swarmRecord";

class FakeRecorder {
  static isTypeSupported = (mime: string) => mime === "video/webm;codecs=vp8";
  static last: FakeRecorder | undefined;
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    public stream: { getTracks: () => Array<{ stop: () => void }> },
    public opts: { mimeType: string },
  ) {
    FakeRecorder.last = this;
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["frame"], { type: this.opts.mimeType }) });
    this.onstop?.();
  }
}

describe("swarm clips", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
  });

  it("picks the first format the recorder supports", () => {
    expect(pickClipMime(FakeRecorder as never)).toBe("video/webm;codecs=vp8");
    expect(pickClipMime(undefined)).toBeUndefined();
  });

  it("names clips by date with the right extension", () => {
    const at = new Date(2026, 11, 6, 7, 5);
    expect(clipFileName("video/webm;codecs=vp9", at)).toBe("locus-swarm-2026-12-06-0705.webm");
    expect(clipFileName("video/mp4", at)).toBe("locus-swarm-2026-12-06-0705.mp4");
  });

  it("records the canvas for the clip length and stops its stream", async () => {
    vi.useFakeTimers();
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeRecorder;
    const track = { stop: vi.fn() };
    const canvas = {
      captureStream: vi.fn(() => ({ getTracks: () => [track] })),
    } as unknown as HTMLCanvasElement;
    const clip = recordCanvas(canvas, 15_000);
    expect(canvas.captureStream).toHaveBeenCalledWith(30);
    expect(FakeRecorder.last?.state).toBe("recording");
    vi.advanceTimersByTime(15_000);
    const blob = await clip.done;
    expect(blob.type).toBe("video/webm;codecs=vp8");
    expect(blob.size).toBeGreaterThan(0);
    expect(track.stop).toHaveBeenCalled();
  });

  it("refuses when the runtime cannot record", () => {
    expect(() => recordCanvas({} as HTMLCanvasElement)).toThrow("cannot record");
  });
});
