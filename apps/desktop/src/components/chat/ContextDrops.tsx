import { useState } from "react";
import { classifyPaste } from "@/lib/chatTools";

export const contextMime = "application/x-locus-context";
export function dragContext(data: DataTransfer, value: string) {
  data.setData(contextMime, value);
  data.effectAllowed = "copy";
}

export function ContextDrops({
  text,
  replace,
}: {
  text: string;
  replace: (value: string) => void;
}) {
  const [preview, select] = useState("");
  const blocks = text
    .split(/\n{2,}/)
    .filter(
      (s) =>
        s.length > 0 &&
        (s.length > 600 ||
          /^(?:> Reply to |diff --git |@@ |https?:\/\/|\[Terminal\]|\[Review\])/.test(s) ||
          ["Error", "Log", "Terminal"].includes(classifyPaste(s))),
    );
  if (!blocks.length) return null;
  return (
    <div className="context-drops">
      <div className="chat-row">
        {Array.from(new Set(blocks))
          .slice(0, 8)
          .map((s, i) => (
            <span className="context-pill" key={i}>
              <button
                type="button"
                aria-expanded={preview === s}
                onClick={() => select(preview === s ? "" : s)}
              >
                {s.startsWith("> Reply") ? "Reply" : classifyPaste(s)} · {s.length} chars
              </button>
              <button
                type="button"
                aria-label={"Remove excerpt " + (i + 1)}
                onClick={() => {
                  replace(text.replace(s, ""));
                  select("");
                }}
              >
                ×
              </button>
            </span>
          ))}
      </div>
      {preview && blocks.includes(preview) && <pre>{preview}</pre>}
    </div>
  );
}
