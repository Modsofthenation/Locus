import { useEffect, useRef, useState } from "react";
import { parseCssColor } from "@locus/shared";

type Field = { prop: string; name: string; kind?: "color"; options?: string[] };
const align = ["start", "center", "end", "stretch"];
const groups: Array<{ name: string; fields: Field[] }> = [
  {
    name: "Layout",
    fields: [
      {
        prop: "display",
        name: "Display",
        options: ["block", "flex", "grid", "inline", "inline-block", "inline-flex", "none"],
      },
      {
        prop: "flex-direction",
        name: "Direction",
        options: ["row", "column", "row-reverse", "column-reverse"],
      },
      {
        prop: "justify-content",
        name: "Justify",
        options: ["start", "center", "end", "space-between", "space-around", "space-evenly"],
      },
      { prop: "align-items", name: "Align items", options: [...align, "baseline"] },
      { prop: "align-self", name: "Align self", options: ["auto", ...align] },
      { prop: "flex-wrap", name: "Wrap", options: ["nowrap", "wrap", "wrap-reverse"] },
      { prop: "grid-template-columns", name: "Grid columns" },
      { prop: "gap", name: "Gap" },
      { prop: "order", name: "Order" },
      { prop: "width", name: "Width" },
      { prop: "min-width", name: "Min width" },
      { prop: "max-width", name: "Max width" },
      { prop: "height", name: "Height" },
      { prop: "padding", name: "Padding" },
      { prop: "padding-left", name: "Padding left" },
      { prop: "padding-top", name: "Padding top" },
      { prop: "margin", name: "Margin" },
      { prop: "margin-left", name: "Margin left" },
      { prop: "margin-top", name: "Margin top" },
    ],
  },
  {
    name: "Type",
    fields: [
      { prop: "color", name: "Text colour", kind: "color" },
      { prop: "font-family", name: "Font" },
      { prop: "font-size", name: "Size" },
      {
        prop: "font-weight",
        name: "Weight",
        options: ["300", "400", "500", "600", "700", "800", "900"],
      },
      { prop: "line-height", name: "Line height" },
      { prop: "letter-spacing", name: "Spacing" },
      { prop: "text-align", name: "Align", options: ["left", "center", "right", "justify"] },
    ],
  },
  {
    name: "Fill",
    fields: [
      { prop: "background-color", name: "Background", kind: "color" },
      { prop: "border", name: "Border" },
      { prop: "border-radius", name: "Radius" },
      {
        prop: "object-fit",
        name: "Image fit",
        options: ["fill", "contain", "cover", "none", "scale-down"],
      },
      { prop: "object-position", name: "Image position" },
    ],
  },
  {
    name: "Effects",
    fields: [
      { prop: "box-shadow", name: "Shadow" },
      { prop: "opacity", name: "Opacity" },
      { prop: "transition", name: "Transition" },
      { prop: "cursor", name: "Cursor", options: ["auto", "default", "pointer", "text", "grab"] },
    ],
  },
];

/** #rrggbb for a colour input, which cannot show transparency or other colour spaces. */
export function hex(value: string) {
  const color = parseCssColor(value);
  if (!color) return "#000000";
  return (
    "#" +
    [color.r, color.g, color.b]
      .map((n) =>
        Math.round(Math.min(255, Math.max(0, n)))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
/** Step the first number in a value, so arrows work on "16px" and on "8px 12px". */
export function step(value: string, by: number) {
  const next = value.replace(/-?\d*\.?\d+/, (n) =>
    String(Math.round((parseFloat(n) + by) * 1000) / 1000),
  );
  return next === value ? undefined : next;
}

/** A colour drag sends many values. They share one undo step until the picker is used again. */
export function ColorInput(props: {
  label: string;
  value: string;
  /** Show the colour in the frame at once. Saving it reloads the frame, so that waits for a pause. */
  live?: (value: string) => void;
  change: (value: string, burst: string) => void;
}) {
  const timer = useRef(0);
  const [picked, pick] = useState("");
  useEffect(() => pick(""), [props.value]);
  const [burst, begin] = useState(0);
  const next = () => begin((n) => n + 1);
  return (
    <input
      type="color"
      title={props.label}
      aria-label={props.label}
      value={picked || hex(props.value)}
      onPointerDown={next}
      onFocus={next}
      onChange={(e) => {
        const value = e.target.value;
        pick(value);
        props.live?.(value);
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => props.change(value, props.label + burst), 120);
      }}
    />
  );
}

function TextValue(props: {
  prop: string;
  value: string;
  commit: (value: string, burst?: string) => void;
}) {
  const [text, type] = useState(props.value);
  useEffect(() => type(props.value), [props.value]);
  return (
    <input
      value={text}
      spellCheck={false}
      aria-label={props.prop}
      onChange={(e) => type(e.target.value)}
      onBlur={() => {
        if (text.trim() !== props.value) props.commit(text.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        const unit = props.prop === "opacity" || /^\d*\.?\d+$/.test(text) ? 0.1 : 1;
        const by = (e.key === "ArrowUp" ? 1 : -1) * unit * (e.shiftKey ? 10 : 1);
        const next = step(text, by);
        if (!next) return;
        e.preventDefault();
        type(next);
        props.commit(next, "step " + props.prop);
      }}
    />
  );
}

/** Rendered values, grouped. A value set in Studio is marked and can be cleared. */
export function StudioProperties(props: {
  computed: Record<string, string>;
  explicit: (prop: string) => string;
  live: (prop: string, value: string) => void;
  commit: (prop: string, value: string, burst?: string) => void;
}) {
  return (
    <>
      {groups.map((group) => (
        <details key={group.name} open={group.name !== "Effects"} className="studio-group">
          <summary>{group.name}</summary>
          {group.fields.map(({ prop, name, kind, options }) => {
            const own = props.explicit(prop);
            const value = own || (props.computed[prop] ?? "");
            const commit = (next: string, burst?: string) => props.commit(prop, next, burst);
            return (
              <div key={prop} className={"studio-field" + (own ? " is-set" : "")}>
                <span title={prop}>{name}</span>
                {kind === "color" && (
                  <ColorInput
                    label={name + " swatch"}
                    value={parseCssColor(own) ? own : (props.computed[prop] ?? "")}
                    live={(next) => props.live(prop, next)}
                    change={commit}
                  />
                )}
                {options ? (
                  <select aria-label={prop} value={value} onChange={(e) => commit(e.target.value)}>
                    {!options.includes(value) && <option value={value}>{value || "–"}</option>}
                    {options.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                ) : (
                  <TextValue prop={prop} value={value} commit={commit} />
                )}
                <button
                  type="button"
                  aria-label={"Clear " + prop}
                  title="Clear this Studio value"
                  disabled={!own}
                  onClick={() => commit("")}
                >
                  ×
                </button>
              </div>
            );
          })}
        </details>
      ))}
    </>
  );
}
