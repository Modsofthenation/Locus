import { useEffect, useState } from "react";
import {
  CANVAS_MANAGED_TOKENS,
  PALETTE_ROLES,
  PALETTE_ROLE_LABELS,
  cssContrast,
  formatContrast,
  parseCanvasTokens,
  safeCssValue,
  type CanvasToken,
  type DesignPalette,
} from "@locus/shared";

export interface TokenTune {
  spacePx: number;
  radiusPx: number;
  fontPx: number;
}

const CONTRAST_PAIRS: Array<{ fg: keyof DesignPalette; bg: keyof DesignPalette; label: string }> = [
  { fg: "text", bg: "bg", label: "Text on background" },
  { fg: "muted", bg: "bg", label: "Muted on background" },
  { fg: "bg", bg: "primary", label: "Button label on primary" },
];

function looksLikeColor(value: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim());
}

export function TokenRow(props: {
  token: CanvasToken;
  disabled?: boolean;
  onPreview: (name: string, value: string) => void;
  onApply: (name: string, value: string) => Promise<void>;
}) {
  const [value, setValue] = useState(props.token.value);
  const [saving, setSaving] = useState(false);
  useEffect(() => setValue(props.token.value), [props.token.value]);
  const dirty = value.trim() !== props.token.value;
  const valid = Boolean(safeCssValue(value));
  return (
    <li className="design-token-row">
      <label>
        <code>{props.token.name}</code>
        <span className="design-token-input">
          {looksLikeColor(value) ? (
            <input
              type="color"
              value={
                value.length === 4 ? `#${[...value.slice(1)].map((c) => c + c).join("")}` : value
              }
              aria-label={`${props.token.name} colour`}
              disabled={props.disabled}
              onChange={(event) => {
                setValue(event.target.value);
                props.onPreview(props.token.name, event.target.value);
              }}
            />
          ) : null}
          <input
            type="text"
            value={value}
            spellCheck={false}
            aria-label={props.token.name}
            aria-invalid={!valid}
            disabled={props.disabled}
            onChange={(event) => {
              setValue(event.target.value);
              if (safeCssValue(event.target.value)) {
                props.onPreview(props.token.name, event.target.value);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && dirty && valid) {
                event.preventDefault();
                setSaving(true);
                void props.onApply(props.token.name, value).finally(() => setSaving(false));
              }
            }}
          />
        </span>
      </label>
      {dirty ? (
        <span className="design-token-actions">
          <button
            type="button"
            className="btn small"
            disabled={props.disabled || saving || !valid}
            onClick={() => {
              setSaving(true);
              void props.onApply(props.token.name, value).finally(() => setSaving(false));
            }}
          >
            {saving ? "Saving…" : "Apply"}
          </button>
          <button
            type="button"
            className="btn small ghost"
            disabled={saving}
            onClick={() => {
              setValue(props.token.value);
              props.onPreview(props.token.name, "");
            }}
          >
            Reset
          </button>
        </span>
      ) : null}
    </li>
  );
}

/**
 * Design tokens on the canvas: palette roles and the space / radius / type scale (the same
 * values as the palette picker and Tune), plus every other :root custom property in the file.
 */
export function DesignTokensPanel(props: {
  html: string | null | undefined;
  palette: DesignPalette;
  tune: TokenTune;
  busy?: boolean;
  onPaletteRole: (role: keyof DesignPalette, hex: string) => void;
  onTune: (next: Partial<TokenTune>) => void;
  onPreviewToken: (name: string, value: string) => void;
  onApplyToken: (name: string, value: string) => Promise<void>;
  onSaveSystem: (name: string) => Promise<void>;
}) {
  const tokens = parseCanvasTokens(props.html ?? "").filter(
    (token) => !CANVAS_MANAGED_TOKENS.has(token.name),
  );
  const [systemName, setSystemName] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <section className="design-side-section" aria-label="Design tokens">
      <div className="design-side-head">
        <span>Tokens</span>
        <span className="meta">{PALETTE_ROLES.length + 3 + tokens.length} total</span>
      </div>
      <div className="design-token-group" role="group" aria-label="Colour tokens">
        {PALETTE_ROLES.map((role) => (
          <label key={role} className="design-token-color">
            <input
              type="color"
              value={props.palette[role]}
              aria-label={`${PALETTE_ROLE_LABELS[role]} colour`}
              disabled={props.busy}
              onChange={(event) => props.onPaletteRole(role, event.target.value)}
            />
            <span>
              <code>--{role}</code>
              <span className="meta">{props.palette[role]}</span>
            </span>
          </label>
        ))}
      </div>
      <ul className="design-contrast-list" aria-label="Palette contrast">
        {CONTRAST_PAIRS.map((pair) => {
          const ratio = cssContrast(props.palette[pair.fg], props.palette[pair.bg]);
          const ok = ratio != null && ratio >= 4.5;
          return (
            <li key={pair.label} className={ok ? "is-ok" : "is-bad"}>
              <span
                className="design-contrast-chip"
                style={{ color: props.palette[pair.fg], background: props.palette[pair.bg] }}
                aria-hidden="true"
              >
                Aa
              </span>
              <span>{pair.label}</span>
              <strong>{ratio != null ? formatContrast(ratio) : "—"}</strong>
              <span className="meta">{ok ? "AA" : "Below AA"}</span>
            </li>
          );
        })}
      </ul>
      <div className="design-token-group" role="group" aria-label="Scale tokens">
        {(
          [
            ["spacePx", "--space", 2, 32],
            ["radiusPx", "--radius", 0, 32],
            ["fontPx", "--font-size", 10, 24],
          ] as const
        ).map(([key, name, min, max]) => (
          <label key={key} className="design-token-scale">
            <code>{name}</code>
            <input
              type="number"
              min={min}
              max={max}
              value={props.tune[key]}
              aria-label={`${name} in px`}
              disabled={props.busy}
              onChange={(event) => {
                const n = Number(event.target.value);
                if (Number.isFinite(n) && n >= min && n <= max) props.onTune({ [key]: n });
              }}
            />
            <span className="meta">px</span>
          </label>
        ))}
      </div>
      {tokens.length ? (
        <ul className="design-token-list" aria-label="Other tokens">
          {tokens.map((token) => (
            <TokenRow
              key={token.name}
              token={token}
              disabled={props.busy}
              onPreview={props.onPreviewToken}
              onApply={props.onApplyToken}
            />
          ))}
        </ul>
      ) : (
        <p className="hint">
          Other :root custom properties in index.html show up here, ready to edit.
        </p>
      )}
      <form
        className="design-token-save"
        onSubmit={(event) => {
          event.preventDefault();
          const name = systemName.trim();
          if (!name || saving) return;
          setSaving(true);
          setSaved(null);
          void props
            .onSaveSystem(name)
            .then(() => {
              setSaved(name);
              setSystemName("");
            })
            .finally(() => setSaving(false));
        }}
      >
        <input
          value={systemName}
          placeholder="Design system name"
          aria-label="New design system name"
          onChange={(event) => setSystemName(event.target.value)}
        />
        <button type="submit" className="btn small" disabled={!systemName.trim() || saving}>
          {saving ? "Saving…" : "Save as design system"}
        </button>
      </form>
      {saved ? (
        <p className="hint" role="status">
          Saved “{saved}”. Pick it from the design system menu on any canvas.
        </p>
      ) : null}
    </section>
  );
}
