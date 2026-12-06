/** Length of a swarm clip. Long enough for a race to visibly move, short enough to share. */
export const SWARM_CLIP_MS = 15_000;
const CLIP_FPS = 30;

/** Container/codec pairs to try, best first. Chromium (Electron) records WebM. */
const MIME_CANDIDATES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
  "video/mp4",
];

type RecorderCtor = {
  new (stream: MediaStream, opts?: MediaRecorderOptions): MediaRecorder;
  isTypeSupported?: (mime: string) => boolean;
};

function recorderCtor(): RecorderCtor | undefined {
  return (globalThis as { MediaRecorder?: RecorderCtor }).MediaRecorder;
}

/** The first clip format this runtime records, or undefined when it cannot record at all. */
export function pickClipMime(ctor: RecorderCtor | undefined = recorderCtor()): string | undefined {
  if (!ctor) return undefined;
  if (typeof ctor.isTypeSupported !== "function") return "video/webm";
  return MIME_CANDIDATES.find((mime) => ctor.isTypeSupported!(mime));
}

/** Whether a canvas can be recorded here: MediaRecorder plus canvas.captureStream. */
export function canRecordCanvas(canvas?: HTMLCanvasElement | null): boolean {
  return Boolean(
    pickClipMime() &&
    (canvas
      ? typeof canvas.captureStream === "function"
      : "captureStream" in HTMLCanvasElement.prototype),
  );
}

/** `locus-swarm-2026-12-06-0715.webm` */
export function clipFileName(mime: string, at = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `locus-swarm-${stamp}.${mime.startsWith("video/mp4") ? "mp4" : "webm"}`;
}

export interface CanvasClip {
  /** Resolves with the clip once `ms` have passed or `stop()` is called. */
  done: Promise<Blob>;
  stop: () => void;
}

/** Record a canvas for `ms` milliseconds. Throws when this runtime cannot record. */
export function recordCanvas(canvas: HTMLCanvasElement, ms = SWARM_CLIP_MS): CanvasClip {
  const Ctor = recorderCtor();
  const mime = pickClipMime(Ctor);
  if (!Ctor || !mime || typeof canvas.captureStream !== "function") {
    throw new Error("This window cannot record video");
  }
  const stream = canvas.captureStream(CLIP_FPS);
  const recorder = new Ctor(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
  const chunks: Blob[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      resolve(new Blob(chunks, { type: mime }));
    };
    recorder.onerror = () => reject(new Error("Recording failed"));
  });
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (recorder.state !== "inactive") recorder.stop();
  };
  recorder.start(1000);
  timer = setTimeout(stop, ms);
  return { done, stop };
}

/** Save a clip through the browser's download (Electron shows a save dialog). */
export function saveClip(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the download a moment to read the blob before it goes.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
