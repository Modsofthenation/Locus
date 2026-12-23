import type { RefObject } from "react";

const formats = [
  { label: "Bold", symbol: <b>B</b>, marker: "*" },
  { label: "Italic", symbol: <i>I</i>, marker: "_" },
  { label: "Strikethrough", symbol: <s>S</s>, marker: "~" },
  { label: "Inline code", symbol: <code>&lt;/&gt;</code>, marker: "`" },
];

export function SlackFormatting({
  input,
  change,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  change: (value: string) => void;
}) {
  function format(marker: string) {
    const node = input.current;
    if (!node) return;
    const { selectionStart: start, selectionEnd: end, value } = node;
    const wrapped = start > 0 && value[start - 1] === marker && value[end] === marker;
    const selected = value.slice(start, end);
    const offset = wrapped ? -1 : 1;
    change(
      wrapped
        ? value.slice(0, start - 1) + selected + value.slice(end + 1)
        : value.slice(0, start) + marker + selected + marker + value.slice(end),
    );
    requestAnimationFrame(() => {
      if (!node.isConnected) return;
      node.focus();
      node.setSelectionRange(start + offset, end + offset);
    });
  }
  return (
    <div className="slack-format" role="group" aria-label="Format message">
      {formats.map(({ label, symbol, marker }) => (
        <button
          type="button"
          title={label}
          aria-label={label}
          key={label}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => format(marker)}
        >
          {symbol}
        </button>
      ))}
    </div>
  );
}
