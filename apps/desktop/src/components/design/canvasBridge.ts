/**
 * Talk to the canvas tools hook inside the design iframe (see withCanvasToolsHook in
 * @locus/shared). srcdoc canvases sit inside the /api/canvas-frame runner, which relays
 * messages both ways, so the frame's contentWindow is always the right target.
 */

export type CanvasToolMessage =
  | { type: "locus-tools-audit"; id: number; opts: { minTarget?: number; perKind?: number } }
  | { type: "locus-tools-focus"; selector: string }
  | { type: "locus-tools-style"; selector: string; styles: Record<string, string> }
  | { type: "locus-tools-style-reset" }
  | { type: "locus-tools-tokens"; id: number }
  | { type: "locus-tools-token-preview"; name: string; value: string }
  | { type: "locus-tools-sync"; on: boolean }
  | { type: "locus-tools-scroll"; ratio: number }
  | { type: "locus-tools-clear-selection" };

export function postCanvasTool(
  frame: HTMLIFrameElement | null | undefined,
  message: CanvasToolMessage,
): void {
  try {
    frame?.contentWindow?.postMessage(message, "*");
  } catch {
    /* a frame mid-swap can throw; the next call reaches the new one */
  }
}

let nextId = 1;

/**
 * Send a request and wait for the matching `resultType` reply from that frame. Resolves
 * undefined on timeout (for example an HTTP canvas served without the hook).
 */
export function requestCanvasTool<T>(
  frame: HTMLIFrameElement | null | undefined,
  build: (id: number) => CanvasToolMessage,
  resultType: string,
  pick: (data: Record<string, unknown>) => T,
  timeoutMs = 4000,
): Promise<T | undefined> {
  const win = frame?.contentWindow;
  if (!win) return Promise.resolve(undefined);
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(undefined);
    }, timeoutMs);
    function onMessage(event: MessageEvent) {
      if (event.source !== win) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.type !== resultType || data.id !== id) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(pick(data));
    }
    window.addEventListener("message", onMessage);
    postCanvasTool(frame, build(id));
  });
}
