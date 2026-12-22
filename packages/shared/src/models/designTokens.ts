/**
 * Design tokens and direct style edits on a canvas `index.html`.
 *
 * Tokens are CSS custom properties declared on `:root` (or `html`). Palette roles and the
 * space / radius / type scale already have first-class controls (palette, tune), so the tokens
 * panel lists those separately and edits everything else in the file.
 *
 * Style edits from the inspector land in one `<style data-locus-overrides>` block so they are
 * easy to see, undo, and hand to the agent.
 */
import { PALETTE_ROLES } from "./designPalette.js";

export interface CanvasToken {
  name: string;
  value: string;
}

/** Tokens that map to the palette or the tune sliders instead of a file edit. */
export const CANVAS_MANAGED_TOKENS = new Set<string>([
  ...PALETTE_ROLES.map((role) => `--${role}`),
  "--space",
  "--radius",
  "--font-size",
]);

export const CANVAS_TOKENS_ATTR = "data-locus-tokens";
export const CANVAS_OVERRIDES_ATTR = "data-locus-overrides";
const MAX_TOKENS = 80;

const TOKEN_NAME = /^--[a-zA-Z0-9_-]{1,60}$/;
const STYLE_PROP = /^-?[a-z][a-z0-9-]{0,40}$/;

export function isCanvasTokenName(name: string): boolean {
  return TOKEN_NAME.test(name);
}

/** A declaration value that cannot break out of its rule or the style element. */
export function safeCssValue(value: string): string | undefined {
  const v = value.trim();
  if (!v || v.length > 200) return undefined;
  if (/[{};<>]|\/\*|\\$/.test(v)) return undefined;
  return v;
}

export function safeCssSelector(selector: string): string | undefined {
  const s = selector.trim();
  if (!s || s.length > 300) return undefined;
  if (/[{}<;]|\/\*/.test(s)) return undefined;
  return s;
}

function styleBlocks(
  html: string,
): Array<{ start: number; end: number; css: string; attrs: string }> {
  const out: Array<{ start: number; end: number; css: string; attrs: string }> = [];
  const re = /<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const open = match[0].indexOf(">") + 1;
    out.push({
      start: match.index + open,
      end: match.index + open + match[2]!.length,
      css: match[2]!,
      attrs: match[1] ?? "",
    });
  }
  return out;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => " ".repeat(m.length));
}

/** `:root { … }` and `html { … }` rule bodies, with offsets into `css`. */
function rootRules(css: string): Array<{ start: number; end: number }> {
  const clean = stripComments(css);
  const out: Array<{ start: number; end: number }> = [];
  const re = /(^|[}\s;])((?::root|html)(?:\s*,\s*(?::root|html))*)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clean))) {
    const start = match.index + match[0].length;
    const end = clean.indexOf("}", start);
    if (end < 0) break;
    out.push({ start, end });
    re.lastIndex = end;
  }
  return out;
}

/** Custom properties declared on :root / html, in file order, last declaration wins. */
export function parseCanvasTokens(html: string): CanvasToken[] {
  const seen = new Map<string, string>();
  for (const block of styleBlocks(html)) {
    for (const rule of rootRules(block.css)) {
      const body = stripComments(block.css.slice(rule.start, rule.end));
      const re = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+?)\s*(?:;|$)/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(body))) {
        const name = match[1]!;
        if (!isCanvasTokenName(name)) continue;
        seen.delete(name);
        seen.set(name, match[2]!.trim());
      }
    }
  }
  return [...seen].slice(0, MAX_TOKENS).map(([name, value]) => ({ name, value }));
}

function insertStyle(html: string, attr: string, css: string): string {
  const tag = `<style ${attr}>\n${css}\n</style>`;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${tag}\n</head>`);
  if (/<body\b[^>]*>/i.test(html)) return html.replace(/<body\b[^>]*>/i, (m) => `${m}\n${tag}`);
  return `${tag}\n${html}`;
}

/**
 * Set a :root custom property. Rewrites the last declaration of it in the file, or adds it to a
 * `<style data-locus-tokens>` block. Returns undefined for an unsafe name or value.
 */
export function setCanvasToken(html: string, name: string, value: string): string | undefined {
  if (!isCanvasTokenName(name)) return undefined;
  const safe = safeCssValue(value);
  if (!safe) return undefined;
  let hit: { at: number; len: number } | undefined;
  for (const block of styleBlocks(html)) {
    for (const rule of rootRules(block.css)) {
      const body = stripComments(block.css.slice(rule.start, rule.end));
      const re = new RegExp(`(${escapeRe(name)}\\s*:\\s*)([^;]+?)(\\s*(?:;|$))`, "g");
      let match: RegExpExecArray | null;
      while ((match = re.exec(body))) {
        const at = block.start + rule.start + match.index + match[1]!.length;
        hit = { at, len: match[2]!.length };
      }
    }
  }
  if (hit) return `${html.slice(0, hit.at)}${safe}${html.slice(hit.at + hit.len)}`;
  const tokens = styleBlocks(html).find((b) => b.attrs.includes(CANVAS_TOKENS_ATTR));
  if (tokens) {
    const rule = rootRules(tokens.css)[0];
    if (rule) {
      const at = tokens.start + rule.end;
      return `${html.slice(0, at)}  ${name}: ${safe};\n${html.slice(at)}`;
    }
  }
  return insertStyle(html, CANVAS_TOKENS_ATTR, `:root {\n  ${name}: ${safe};\n}`);
}

export type CanvasStyleOverrides = Record<string, Record<string, string>>;

/** Rules in the `<style data-locus-overrides>` block. */
export function parseCanvasStyleOverrides(html: string): CanvasStyleOverrides {
  const block = styleBlocks(html).find((b) => b.attrs.includes(CANVAS_OVERRIDES_ATTR));
  if (!block) return {};
  const out: CanvasStyleOverrides = {};
  const re = /([^{}]+)\{([^}]*)\}/g;
  let match: RegExpExecArray | null;
  const css = stripComments(block.css);
  while ((match = re.exec(css))) {
    const selector = match[1]!.trim();
    if (!selector) continue;
    const decls: Record<string, string> = {};
    for (const part of match[2]!.split(";")) {
      const at = part.indexOf(":");
      if (at < 0) continue;
      const prop = part.slice(0, at).trim();
      const value = part
        .slice(at + 1)
        .replace(/\s*!important\s*$/i, "")
        .trim();
      if (prop && value) decls[prop] = value;
    }
    out[selector] = { ...(out[selector] ?? {}), ...decls };
  }
  return out;
}

function formatOverrides(rules: CanvasStyleOverrides): string {
  return Object.entries(rules)
    .filter(([, decls]) => Object.keys(decls).length)
    .map(
      ([selector, decls]) =>
        `${selector} {\n${Object.entries(decls)
          .map(([prop, value]) => `  ${prop}: ${value} !important;`)
          .join("\n")}\n}`,
    )
    .join("\n");
}

/**
 * Merge declarations for one selector into the overrides block. An empty value removes that
 * property. Returns undefined when the selector, a property, or a value is unsafe.
 */
export function applyCanvasStyleOverride(
  html: string,
  selector: string,
  styles: Record<string, string>,
): string | undefined {
  const sel = safeCssSelector(selector);
  if (!sel) return undefined;
  const current = parseCanvasStyleOverrides(html);
  const decls = { ...(current[sel] ?? {}) };
  for (const [prop, raw] of Object.entries(styles)) {
    if (!STYLE_PROP.test(prop)) return undefined;
    if (!raw.trim()) {
      delete decls[prop];
      continue;
    }
    const value = safeCssValue(raw);
    if (!value) return undefined;
    decls[prop] = value;
  }
  const next = { ...current, [sel]: decls };
  if (!Object.keys(decls).length) delete next[sel];
  const css = formatOverrides(next);
  const block = styleBlocks(html).find((b) => b.attrs.includes(CANVAS_OVERRIDES_ATTR));
  if (block) {
    if (!css) {
      const open = html.lastIndexOf("<style", block.start);
      const close = html.indexOf(">", block.end) + 1;
      return `${html.slice(0, open)}${html.slice(close)}`.replace(/\n{3,}/g, "\n\n");
    }
    return `${html.slice(0, block.start)}\n${css}\n${html.slice(block.end)}`;
  }
  if (!css) return html;
  return insertStyle(html, CANVAS_OVERRIDES_ATTR, css);
}

/** Chat text asking the agent to fold direct style edits into the real stylesheet. */
export function formatStyleChangePrompt(selector: string, styles: Record<string, string>): string {
  const decls = Object.entries(styles)
    .filter(([, value]) => value.trim())
    .map(([prop, value]) => `${prop}: ${value}`)
    .join("; ");
  return `On ${selector}: set ${decls}. Apply it in the page's own CSS (not inline), keep the rest of the layout, and remove the matching rule from <style ${CANVAS_OVERRIDES_ATTR}> if there is one.`;
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Computed style properties the inspector shows and lets the operator edit. */
export const INSPECTOR_STYLE_PROPS = [
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
  "padding",
  "margin",
  "gap",
  "border-radius",
  "border",
  "width",
  "height",
  "display",
] as const;
export type InspectorStyleProp = (typeof INSPECTOR_STYLE_PROPS)[number];

export function parseInspectorStyles(raw: unknown): Partial<Record<InspectorStyleProp, string>> {
  if (!raw || typeof raw !== "object") return {};
  const out: Partial<Record<InspectorStyleProp, string>> = {};
  for (const prop of INSPECTOR_STYLE_PROPS) {
    const value = (raw as Record<string, unknown>)[prop];
    if (typeof value === "string" && value.trim()) out[prop] = value.trim().slice(0, 200);
  }
  return out;
}

/** Box model numbers in CSS px. */
export interface InspectorBox {
  width: number;
  height: number;
  margin: [number, number, number, number];
  padding: [number, number, number, number];
  border: [number, number, number, number];
}

export function parseInspectorBox(raw: unknown): InspectorBox | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
  const quad = (v: unknown): [number, number, number, number] =>
    Array.isArray(v) && v.length === 4
      ? [num(v[0]), num(v[1]), num(v[2]), num(v[3])]
      : [0, 0, 0, 0];
  if (typeof row.width !== "number" || typeof row.height !== "number") return undefined;
  return {
    width: num(row.width),
    height: num(row.height),
    margin: quad(row.margin),
    padding: quad(row.padding),
    border: quad(row.border),
  };
}
