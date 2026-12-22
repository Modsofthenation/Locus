export const DESIGN_VIEWPORTS = ["desktop", "tablet", "phone"] as const;
export type DesignViewport = (typeof DESIGN_VIEWPORTS)[number];

export function isDesignViewport(value: unknown): value is DesignViewport {
  return DESIGN_VIEWPORTS.includes(value as DesignViewport);
}

export type DesignCommentStatus = "open" | "resolved";

export interface DesignComment {
  id?: string;
  selector: string;
  text?: string;
  viewport: DesignViewport;
  /** Missing means open (pins saved before threads existed). */
  status?: DesignCommentStatus;
  /** ISO time the pin was created. */
  createdAt?: string;
  /** ISO time the pin was resolved. */
  resolvedAt?: string;
  /** Who resolved it: an agent turn that changed the canvas, or the operator. */
  resolvedBy?: "agent" | "you";
  /** Hash of index.html when the pin was placed; a turn that changes it can resolve the pin. */
  canvasHash?: string;
  /** Pins placed together with shift-click share a group id. */
  group?: string;
}

export const MAX_DESIGN_PINS = 24;
export const MAX_DESIGN_COMMENT_GROUP = 12;

export function isDesignCommentOpen(pin: DesignComment): boolean {
  return pin.status !== "resolved";
}

export function openDesignPins(pins: DesignComment[] | undefined): DesignComment[] {
  return (pins ?? []).filter(isDesignCommentOpen);
}

/** Short, stable FNV-1a hash of canvas HTML (not for security). */
export function hashCanvasHtml(html: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < html.length; i++) {
    h ^= html.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16).padStart(8, "0")}:${html.length.toString(36)}`;
}

/**
 * After an agent turn: resolve open pins placed on an older canvas when the canvas changed.
 * Returns undefined when nothing changed.
 */
export function resolvePinsAfterTurn(
  pins: DesignComment[] | undefined,
  canvasHash: string,
  at: string,
): DesignComment[] | undefined {
  if (!pins?.length) return undefined;
  let changed = false;
  const next = pins.map((pin) => {
    if (!isDesignCommentOpen(pin) || !pin.canvasHash || pin.canvasHash === canvasHash) return pin;
    changed = true;
    return { ...pin, status: "resolved" as const, resolvedAt: at, resolvedBy: "agent" as const };
  });
  return changed ? next : undefined;
}

export function summarizeDesignPins(pins: DesignComment[] | undefined): {
  open: number;
  resolved: number;
} {
  const all = pins ?? [];
  const open = all.filter(isDesignCommentOpen).length;
  return { open, resolved: all.length - open };
}

export function pickSelector(pick: { tag: string; id?: string; className?: string }): string {
  const tag = pick.tag.trim().toLowerCase();
  const id = pick.id?.trim();
  const cls = (pick.className ?? "").trim().split(/\s+/).filter(Boolean)[0];
  return [tag, id ? `#${id}` : "", cls ? `.${cls}` : ""].join("");
}

export function parseDesignComment(raw: unknown): DesignComment | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const selector = typeof value.selector === "string" ? value.selector.trim().slice(0, 200) : "";
  if (!selector) return undefined;
  if (!isDesignViewport(value.viewport)) return undefined;
  const text = typeof value.text === "string" ? value.text.trim().slice(0, 80) : "";
  const id = typeof value.id === "string" ? value.id.trim().slice(0, 64) : "";
  const iso = (v: unknown) =>
    typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v.slice(0, 40) : undefined;
  const group = typeof value.group === "string" ? value.group.trim().slice(0, 64) : "";
  const hash = typeof value.canvasHash === "string" ? value.canvasHash.trim().slice(0, 40) : "";
  const resolved = value.status === "resolved";
  return {
    id: id || undefined,
    selector,
    text: text || undefined,
    viewport: value.viewport,
    ...(resolved ? { status: "resolved" as const } : {}),
    ...(iso(value.createdAt) ? { createdAt: iso(value.createdAt) } : {}),
    ...(resolved && iso(value.resolvedAt) ? { resolvedAt: iso(value.resolvedAt) } : {}),
    ...(resolved && (value.resolvedBy === "agent" || value.resolvedBy === "you")
      ? { resolvedBy: value.resolvedBy }
      : {}),
    ...(hash ? { canvasHash: hash } : {}),
    ...(group ? { group } : {}),
  };
}

/** Parse one comment or a shift-click group (`selectors` + optional `texts`). */
export function parseDesignCommentGroup(raw: unknown): DesignComment[] {
  if (!raw || typeof raw !== "object") return [];
  const value = raw as Record<string, unknown>;
  if (!Array.isArray(value.selectors)) {
    const one = parseDesignComment(raw);
    return one ? [one] : [];
  }
  const texts = Array.isArray(value.texts) ? value.texts : [];
  const seen = new Set<string>();
  const out: DesignComment[] = [];
  value.selectors.forEach((selector, index) => {
    const pin = parseDesignComment({
      selector,
      text: texts[index],
      viewport: value.viewport,
    });
    if (!pin || seen.has(pin.selector)) return;
    seen.add(pin.selector);
    out.push(pin);
  });
  return out.slice(0, MAX_DESIGN_COMMENT_GROUP);
}

export type CommentSurface = "canvas" | "preview";

/** One user message for several pins placed together. */
export function formatDesignCommentGroup(
  pins: DesignComment[],
  surface: CommentSurface = "canvas",
): string {
  if (pins.length === 1) return formatDesignComment(pins[0]!, surface);
  return [
    `${surface === "preview" ? "Preview" : "Design"} comment on ${pins.length} elements. Apply the operator's next instruction to all of them and keep them consistent with each other.`,
    ...pins.map(
      (pin, index) =>
        `${index + 1}. ${pin.id ? `pin ${pin.id} ` : ""}selector: ${pin.selector}${pin.text ? ` — text: ${pin.text}` : ""}`,
    ),
    `viewport: ${pins[0]!.viewport}`,
    "Keep these CSS selectors valid across file rewrites so the pins can stick.",
  ].join("\n");
}

export function formatDesignComment(
  comment: DesignComment,
  surface: CommentSurface = "canvas",
): string {
  return [
    surface === "preview"
      ? "Preview comment on the live app. Apply the operator's next instruction to this element."
      : "Design comment on the canvas. Apply the operator's next instruction to this element.",
    comment.id ? `pin: ${comment.id}` : undefined,
    `selector: ${comment.selector}`,
    comment.text ? `text: ${comment.text}` : undefined,
    `viewport: ${comment.viewport}`,
    "Keep this CSS selector valid across file rewrites so the pin can stick.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function parseSimpleSelector(
  selector: string,
): { tag: string; id?: string; className?: string } | undefined {
  const match = selector
    .trim()
    .match(/^([a-z][\w-]*)?(?:#([a-zA-Z][\w-]*))?(?:\.([a-zA-Z][\w-]*))?$/i);
  if (!match?.[1] && !match?.[2] && !match?.[3]) return undefined;
  return {
    tag: (match[1] ?? "").toLowerCase(),
    id: match[2] || undefined,
    className: match[3] || undefined,
  };
}

export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const EDITABLE_CANVAS_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "span",
  "a",
  "button",
  "label",
  "li",
  "td",
  "th",
  "figcaption",
  "dt",
  "dd",
  "strong",
  "em",
  "small",
  "legend",
]);

/** Replace the inner HTML of the first text-ish element matching a simple selector. */
export function replaceElementText(
  html: string,
  selector: string,
  text: string,
): string | undefined {
  const parsed = parseSimpleSelector(selector);
  if (!parsed) return undefined;
  if (parsed.tag && !EDITABLE_CANVAS_TAGS.has(parsed.tag)) return undefined;
  const tag = parsed.tag || `(?:${[...EDITABLE_CANVAS_TAGS].join("|")})`;
  const open = new RegExp(`<(${tag})(\\b[^>]*)>`, "gi");
  let match: RegExpExecArray | null;
  while ((match = open.exec(html))) {
    const attrs = match[2] ?? "";
    if (parsed.id && htmlAttr(attrs, "id") !== parsed.id) continue;
    if (parsed.className && !classAttrHas(attrs, parsed.className)) continue;
    const tagName = match[1]!;
    const start = match.index + match[0].length;
    const close = new RegExp(`</${tagName}\\s*>`, "i");
    const rest = html.slice(start);
    const end = rest.search(close);
    if (end < 0) continue;
    const inner = rest.slice(0, end);
    if (/<[a-z][\s\S]*?>/i.test(inner)) return undefined;
    const escaped = escapeHtmlText(text).replace(/\n/g, "<br>");
    return `${html.slice(0, start)}${escaped}${html.slice(start + end)}`;
  }
  return undefined;
}

function htmlAttr(attrs: string, name: string): string | undefined {
  const quoted = attrs.match(
    new RegExp(`(?:^|\\s)${escapeRe(name)}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"),
  );
  if (quoted) return quoted[2];
  const unquoted = attrs.match(
    new RegExp(`(?:^|\\s)${escapeRe(name)}\\s*=\\s*([^\\s"'=<>]+)`, "i"),
  );
  return unquoted?.[1];
}

function classAttrHas(attrs: string, className: string): boolean {
  const value = htmlAttr(attrs, "class");
  if (value == null) return false;
  return value.split(/\s+/).includes(className);
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
