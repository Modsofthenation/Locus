import { useEffect, useMemo, useRef } from "react";
import { highlightDocument, languageFromPath } from "@/lib/highlight";

export type LineRange = { from: number; to: number };

/** One file with line numbers. Click a number to pick a line, Shift+click to pick up to it. */
export function CodeView(props: {
  path: string;
  text: string;
  range: LineRange | null;
  onRange: (range: LineRange | null) => void;
}) {
  const { path, text, range } = props;
  const host = useRef<HTMLDivElement>(null);
  const html = useMemo(() => {
    // The newline that ends a file is not another line.
    const lines = highlightDocument(text.replace(/\n$/, ""), languageFromPath(path)).html;
    return lines
      .map(
        (line, index) =>
          `<div class="cb-line" data-line="${index + 1}"><button type="button" tabindex="-1" class="cb-ln" aria-label="Line ${index + 1}">${index + 1}</button><code>${line || " "}</code></div>`,
      )
      .join("");
  }, [text, path]);

  useEffect(() => {
    const root = host.current;
    if (!root) return;
    for (const node of root.querySelectorAll(".cb-line.on")) node.classList.remove("on");
    if (!range) return;
    for (let line = range.from; line <= range.to; line += 1)
      root.children[line - 1]?.classList.add("on");
  }, [range, html]);

  return (
    <div
      ref={host}
      className="cb-code"
      tabIndex={0}
      role="region"
      aria-label={`Contents of ${path}`}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (!target.closest(".cb-ln")) return;
        const line = Number(target.closest<HTMLElement>(".cb-line")?.dataset.line);
        if (!line) return;
        if (event.shiftKey && range) {
          props.onRange({ from: Math.min(range.from, line), to: Math.max(range.from, line) });
        } else if (range?.from === line && range.to === line) {
          props.onRange(null);
        } else {
          props.onRange({ from: line, to: line });
        }
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
