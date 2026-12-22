import { useEffect, useState } from "react";
import {
  INSPECTOR_STYLE_PROPS,
  pickSelector,
  safeCssValue,
  type DesignComment,
  type InspectorBox,
  type InspectorStyleProp,
} from "@locus/shared";

export interface CanvasInspectPick {
  tag: string;
  id: string;
  className: string;
  text: string;
  /** Precise CSS path from the canvas (nth-of-type), used for style edits. */
  path?: string;
  styles?: Partial<Record<InspectorStyleProp, string>>;
  box?: InspectorBox;
}

function BoxModel({ box }: { box: InspectorBox }) {
  const fmt = (q: [number, number, number, number]) =>
    q.every((v) => v === q[0]) ? `${q[0]}` : q.join(" ");
  return (
    <div className="design-box-model" aria-label="Box model">
      <div className="design-box-margin">
        <span className="design-box-tag">margin {fmt(box.margin)}</span>
        <div className="design-box-border">
          <span className="design-box-tag">border {fmt(box.border)}</span>
          <div className="design-box-padding">
            <span className="design-box-tag">padding {fmt(box.padding)}</span>
            <div className="design-box-content">
              {Math.round(box.width)} × {Math.round(box.height)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Inspect mode: the picked element's selector, box model, and computed styles. Editing a value
 * previews it live on the canvas; Apply writes it to the page, Ask agent hands it to chat.
 */
export function DesignInspector(props: {
  pick: CanvasInspectPick | null;
  pins: DesignComment[];
  busy?: boolean;
  onSelectPin: (pin: DesignComment) => void;
  onPreviewStyles?: (selector: string, styles: Record<string, string>) => void;
  onApplyStyles?: (selector: string, styles: Record<string, string>) => Promise<void>;
  onAskAgent?: (selector: string, styles: Record<string, string>) => void;
}) {
  const selector = props.pick ? pickSelector(props.pick) : "";
  const target = props.pick?.path || selector;
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => setEdits({}), [target, props.pick]);
  const changed = Object.fromEntries(
    Object.entries(edits).filter(
      ([prop, value]) => value !== (props.pick?.styles?.[prop as InspectorStyleProp] ?? ""),
    ),
  );
  const dirty = Object.keys(changed).length > 0;
  const invalid = Object.values(changed).some((value) => value.trim() && !safeCssValue(value));

  function edit(prop: string, value: string) {
    const next = { ...edits, [prop]: value };
    setEdits(next);
    const live = Object.fromEntries(
      Object.entries(next).filter(([, v]) => v.trim() && safeCssValue(v)),
    );
    props.onPreviewStyles?.(target, live);
  }

  return (
    <div className="design-inspector" role="region" aria-label="Inspector">
      <div className="design-inspector-head">Inspector</div>
      {props.pick ? (
        <>
          <dl className="design-inspector-pick">
            <div>
              <dt>Selector</dt>
              <dd>
                <code>{selector}</code>
              </dd>
            </div>
            {props.pick.path && props.pick.path !== selector ? (
              <div>
                <dt>Path</dt>
                <dd>
                  <code>{props.pick.path}</code>
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Tag</dt>
              <dd>{props.pick.tag}</dd>
            </div>
            {props.pick.id ? (
              <div>
                <dt>Id</dt>
                <dd>{props.pick.id}</dd>
              </div>
            ) : null}
            {props.pick.className ? (
              <div>
                <dt>Class</dt>
                <dd>{props.pick.className}</dd>
              </div>
            ) : null}
            {props.pick.text ? (
              <div>
                <dt>Text</dt>
                <dd>{props.pick.text}</dd>
              </div>
            ) : null}
          </dl>
          {props.pick.box ? <BoxModel box={props.pick.box} /> : null}
          {props.pick.styles && Object.keys(props.pick.styles).length ? (
            <div className="design-inspector-styles" role="group" aria-label="Styles">
              <div className="design-inspector-head">Styles</div>
              {INSPECTOR_STYLE_PROPS.filter((prop) => props.pick?.styles?.[prop] != null).map(
                (prop) => {
                  const value = edits[prop] ?? props.pick?.styles?.[prop] ?? "";
                  const bad = Boolean(value.trim()) && !safeCssValue(value);
                  return (
                    <label
                      key={prop}
                      className={`design-style-row${edits[prop] != null ? " is-edited" : ""}`}
                    >
                      <span title={prop}>{prop}</span>
                      <input
                        value={value}
                        spellCheck={false}
                        aria-label={prop}
                        aria-invalid={bad}
                        disabled={props.busy}
                        onChange={(event) => edit(prop, event.target.value)}
                      />
                    </label>
                  );
                },
              )}
              {dirty ? (
                <div className="design-side-actions">
                  <button
                    type="button"
                    className="btn small"
                    disabled={props.busy || saving || invalid || !props.onApplyStyles}
                    title="Write these styles to the page (undo restores them)"
                    onClick={() => {
                      if (!props.onApplyStyles) return;
                      setSaving(true);
                      void props
                        .onApplyStyles(target, changed)
                        .then(() => setEdits({}))
                        .finally(() => setSaving(false));
                    }}
                  >
                    {saving ? "Applying…" : "Apply"}
                  </button>
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={invalid || !props.onAskAgent}
                    title="Ask the agent to make this change in the page's own CSS"
                    onClick={() => props.onAskAgent?.(target, changed)}
                  >
                    Ask agent
                  </button>
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => {
                      setEdits({});
                      props.onPreviewStyles?.(target, {});
                    }}
                  >
                    Reset
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <p className="hint">Click an element on the canvas to inspect it.</p>
      )}
      {props.pins.length ? (
        <div className="design-inspector-pins">
          <div className="design-inspector-head">Pins</div>
          <ul>
            {props.pins.map((pin, index) => (
              <li key={pin.id ?? `${pin.selector}-${index}`}>
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => props.onSelectPin(pin)}
                >
                  {index + 1}. {pin.selector}
                  {pin.text ? ` — ${pin.text}` : ""}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
