import { useMemo, useRef } from "react";
import { canvasIframeSandbox } from "@locus/shared";
import { filesPath } from "./studioAudit";
import { VIEW_HEIGHT } from "./studioModel";
import { canvasFrameSrc, useCanvasFrameHtml } from "@/lib/canvasFrame";
import { paintCanvasSrcDoc, type CanvasPaintInput } from "@/lib/canvasPaint";

// Separate browsing context from the script-free, inspectable editing frame.
export function StudioLive({
  html,
  width,
  paint,
}: {
  html: string;
  width: number;
  paint: Omit<CanvasPaintInput, "html">;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const src = useMemo(
    () =>
      paintCanvasSrcDoc({
        ...paint,
        html,
        filesBase: filesPath(paint.session.id),
      }),
    [paint, html],
  );
  useCanvasFrameHtml(src, ref);
  return (
    <div className="studio-frame" style={{ width, height: VIEW_HEIGHT }}>
      <iframe
        ref={ref}
        title={"Interactive preview " + width}
        sandbox={canvasIframeSandbox(false)}
        src={canvasFrameSrc()}
      />
    </div>
  );
}
