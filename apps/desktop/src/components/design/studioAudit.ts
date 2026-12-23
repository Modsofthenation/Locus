import {
  CANVAS_FRAME_HTML_TYPE,
  canvasIframeSandbox,
  parseDesignAuditIssues,
  type DesignAuditIssue,
} from "@locus/shared";
import { canvasFrameSrc, isCanvasFrameReady } from "@/lib/canvasFrame";
import { paintCanvasSrcDoc, type CanvasPaintInput } from "@/lib/canvasPaint";
import { requestCanvasTool } from "./canvasBridge";
import { read, write } from "./studioModel";

export type StudioPaint = Omit<CanvasPaintInput, "html">;

export function filesPath(session: string) {
  return "/api/sessions/" + encodeURIComponent(session) + "/canvas-files/";
}
export function tapTarget(width: number) {
  return width < 600 ? 44 : 24;
}

/** Run the canvas design checks on a draft, in the isolated canvas runner and without its scripts. */
export async function auditDraft(html: string, width: number, paint: StudioPaint) {
  const doc = read(html);
  doc.querySelectorAll("script").forEach((node) => node.remove());
  const src = paintCanvasSrcDoc({
    ...paint,
    html: write(doc),
    filesBase: filesPath(paint.session.id),
  });
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", canvasIframeSandbox(false));
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText =
    "position:fixed;left:0;top:0;height:900px;border:0;opacity:0;pointer-events:none;z-index:-1;width:" +
    width +
    "px";
  const ready = (event: MessageEvent) => {
    if (event.source === frame.contentWindow && isCanvasFrameReady(event.data))
      frame.contentWindow?.postMessage({ type: CANVAS_FRAME_HTML_TYPE, html: src }, "*");
  };
  window.addEventListener("message", ready);
  frame.src = canvasFrameSrc();
  document.body.append(frame);
  try {
    // The runner does not say when the page inside it is ready, so ask until it answers.
    for (let i = 0; i < 12; i++) {
      const issues = await requestCanvasTool(
        frame,
        (id) => ({ type: "locus-tools-audit", id, opts: { minTarget: tapTarget(width) } }),
        "locus-tools-audit-result",
        (data) => parseDesignAuditIssues(data.issues),
        500,
      );
      if (issues) return issues;
    }
    throw Error("Design checks could not run on this board");
  } finally {
    window.removeEventListener("message", ready);
    frame.remove();
  }
}

export function compareAudits(before: DesignAuditIssue[], after: DesignAuditIssue[]) {
  const id = (issue: DesignAuditIssue) => issue.kind + " " + issue.selector;
  const had = new Set(before.map(id)),
    has = new Set(after.map(id));
  return {
    fixed: before.filter((issue) => !has.has(id(issue))),
    added: after.filter((issue) => !had.has(id(issue))),
  };
}
