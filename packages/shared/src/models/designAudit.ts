/**
 * Design checks for a canvas page: colour contrast, missing alt text and labels, unnamed
 * controls, small tap targets, horizontal overflow, and document basics.
 *
 * The same in-page function runs in the desktop canvas (through the canvas tools hook) and in the
 * agent's playwright tool after each live run, so the agent and the operator see the same list.
 */

export const DESIGN_AUDIT_KINDS = [
  "contrast",
  "alt",
  "label",
  "name",
  "target",
  "overflow",
  "lang",
  "title",
  "headings",
] as const;
export type DesignAuditKind = (typeof DESIGN_AUDIT_KINDS)[number];
export type DesignAuditSeverity = "error" | "warn";

export interface DesignAuditIssue {
  kind: DesignAuditKind;
  severity: DesignAuditSeverity;
  /** CSS selector for the element, or "html" for document-level checks. */
  selector: string;
  message: string;
}

export interface DesignAuditOptions {
  /** Smallest tap target edge in CSS px. WCAG 2.2 AA is 24; phones are better at 44. */
  minTarget?: number;
  /** Cap per kind so one broken pattern does not flood the list. */
  perKind?: number;
}

export const DESIGN_AUDIT_TARGET_PX = { desktop: 24, tablet: 24, phone: 44 } as const;

export const DESIGN_AUDIT_KIND_LABELS: Record<DesignAuditKind, string> = {
  contrast: "Contrast",
  alt: "Alt text",
  label: "Form label",
  name: "Control name",
  target: "Tap target",
  overflow: "Overflow",
  lang: "Language",
  title: "Title",
  headings: "Headings",
};

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Parse `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()` (computed styles use rgb()). */
export function parseCssColor(value: string): Rgba | undefined {
  const raw = value.trim().toLowerCase();
  if (raw === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const hex = raw.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    let h = hex[1]!;
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return undefined;
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  const fn = raw.match(/^rgba?\(([^)]+)\)$/);
  if (!fn) return undefined;
  const parts = fn[1]!
    .replace(/\s*\/\s*/, ",")
    .split(/[\s,]+/)
    .filter(Boolean);
  if (parts.length < 3) return undefined;
  const channel = (part: string) =>
    part.endsWith("%") ? (parseFloat(part) / 100) * 255 : parseFloat(part);
  const alpha =
    parts[3] == null ? 1 : parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : +parts[3];
  const out = { r: channel(parts[0]!), g: channel(parts[1]!), b: channel(parts[2]!), a: alpha };
  return [out.r, out.g, out.b, out.a].every(Number.isFinite) ? out : undefined;
}

/** Composite `top` over an opaque `bottom`. */
export function blendOver(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a;
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  };
}

export function rgbaLuminance(color: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(color.r) + 0.7152 * lin(color.g) + 0.0722 * lin(color.b);
}

/** WCAG contrast ratio, 1–21. */
export function contrastRatio(fg: Rgba, bg: Rgba): number {
  const a = rgbaLuminance(fg);
  const b = rgbaLuminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** Contrast of two CSS colours, or undefined when either does not parse. */
export function cssContrast(fg: string, bg: string): number | undefined {
  const f = parseCssColor(fg);
  const b = parseCssColor(bg);
  if (!f || !b) return undefined;
  const base = b.a < 1 ? blendOver(b, { r: 255, g: 255, b: 255, a: 1 }) : b;
  return contrastRatio(f.a < 1 ? blendOver(f, base) : f, base);
}

/** AA minimum for body text (4.5) or large text (3). */
export function contrastTarget(fontPx: number, fontWeight: number): number {
  const large = fontPx >= 24 || (fontPx >= 18.66 && fontWeight >= 700);
  return large ? 3 : 4.5;
}

export function formatContrast(ratio: number): string {
  return `${(Math.floor(ratio * 100) / 100).toFixed(2)}:1`;
}

/** In-page: a short, unique-enough CSS selector for an element (plain ES5). */
export const CANVAS_SELECTOR_FN = `function locusSelector(el){
  function esc(s){ return String(s).replace(/([^a-zA-Z0-9_-])/g, "\\\\$1"); }
  if (!el || el.nodeType !== 1) return "html";
  if (el === document.body) return "body";
  if (el.id && document.querySelectorAll("#" + esc(el.id)).length === 1) return "#" + esc(el.id);
  var parts = [];
  var node = el;
  while (node && node.nodeType === 1 && node !== document.body && node !== document.documentElement && parts.length < 6) {
    var tag = node.tagName.toLowerCase();
    if (node.id) { parts.unshift(tag + "#" + esc(node.id)); break; }
    var cls = typeof node.className === "string" ? node.className.trim().split(/\\s+/)[0] : "";
    var part = tag + (cls && !/^locus-/.test(cls) ? "." + esc(cls) : "");
    var parent = node.parentElement;
    if (parent) {
      var same = 0, index = 0;
      for (var i = 0; i < parent.children.length; i++) {
        var sib = parent.children[i];
        if (sib.tagName === node.tagName) { same++; if (sib === node) index = same; }
      }
      if (same > 1) part += ":nth-of-type(" + index + ")";
    }
    parts.unshift(part);
    node = parent;
  }
  return parts.join(" > ") || el.tagName.toLowerCase();
}`;

/**
 * The in-page audit. Plain ES5 so it runs inside any canvas page and through CDP
 * Runtime.evaluate. Takes `{ minTarget, perKind }`, returns DesignAuditIssue[].
 */
export const DESIGN_AUDIT_FN = `function locusDesignAudit(opts){
  opts = opts || {};
  var minTarget = Number(opts.minTarget) || 24;
  var perKind = Number(opts.perKind) || 12;
  var issues = [];
  var counts = {};
  function add(kind, severity, selector, message){
    counts[kind] = (counts[kind] || 0) + 1;
    if (counts[kind] > perKind) return;
    issues.push({ kind: kind, severity: severity, selector: selector, message: message });
  }
  ${CANVAS_SELECTOR_FN}
  var sel = locusSelector;
  function locusOwned(el){ return el.closest && el.closest("[data-locus-pin],[data-locus-tools-ui]"); }
  function visible(el){
    if (locusOwned(el)) return false;
    var cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function parse(c){
    var m = String(c || "").match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    var p = m[1].replace(/\\s*\\/\\s*/, ",").split(/[\\s,]+/).filter(Boolean).map(parseFloat);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  function over(t, b){ var a = t.a; return { r: t.r*a + b.r*(1-a), g: t.g*a + b.g*(1-a), b: t.b*a + b.b*(1-a), a: 1 }; }
  function lum(c){
    function l(v){ v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126*l(c.r) + 0.7152*l(c.g) + 0.0722*l(c.b);
  }
  function ratio(f, b){ var x = lum(f), y = lum(b); return (Math.max(x,y) + 0.05) / (Math.min(x,y) + 0.05); }
  function backdrop(el){
    var layers = [];
    var node = el;
    while (node && node.nodeType === 1) {
      var cs = getComputedStyle(node);
      if (cs.backgroundImage && cs.backgroundImage !== "none") return null;
      var c = parse(cs.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
      node = node.parentElement;
    }
    var base = { r: 255, g: 255, b: 255, a: 1 };
    for (var i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  }
  function ownText(el){
    var t = "";
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType === 3) t += n.nodeValue;
    }
    return t.replace(/\\s+/g, " ").trim();
  }
  function named(el){
    var label = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
    if (label) return true;
    var by = el.getAttribute("aria-labelledby");
    if (by && document.getElementById(by.split(/\\s+/)[0])) return true;
    if ((el.innerText || el.textContent || "").trim()) return true;
    var imgs = el.querySelectorAll("img[alt],svg title,[aria-label]");
    for (var i = 0; i < imgs.length; i++) {
      var v = imgs[i].getAttribute("alt") || imgs[i].getAttribute("aria-label") || imgs[i].textContent;
      if (v && v.trim()) return true;
    }
    return false;
  }

  var root = document.documentElement;
  if (!(root.getAttribute("lang") || "").trim()) add("lang", "warn", "html", "The <html> element has no lang attribute.");
  if (!(document.title || "").trim()) add("title", "warn", "html", "The page has no <title>.");

  var all = document.body ? document.body.querySelectorAll("*") : [];
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    var tag = el.tagName;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|META|LINK|BR|SVG|PATH)$/i.test(tag)) continue;
    if (!visible(el)) continue;
    var text = ownText(el);
    if (text) {
      var cs = getComputedStyle(el);
      var fg = parse(cs.color);
      var bg = backdrop(el);
      if (fg && bg) {
        var r = ratio(fg.a < 1 ? over(fg, bg) : fg, bg);
        var px = parseFloat(cs.fontSize) || 16;
        var weight = parseInt(cs.fontWeight, 10) || 400;
        var need = px >= 24 || (px >= 18.66 && weight >= 700) ? 3 : 4.5;
        if (r < need) {
          add("contrast", r < need - 1 ? "error" : "warn", sel(el),
            "Text contrast " + (Math.floor(r * 100) / 100).toFixed(2) + ":1 is under " + need + ":1 (\\"" + text.slice(0, 40) + "\\").");
        }
      }
    }
    if (tag === "IMG" && !el.hasAttribute("alt")) {
      add("alt", "error", sel(el), "Image has no alt attribute (use alt=\\"\\" if it is decorative).");
    }
    var control = /^(INPUT|SELECT|TEXTAREA)$/.test(tag);
    if (control) {
      var type = (el.getAttribute("type") || "").toLowerCase();
      if (!/^(hidden|submit|button|reset|image)$/.test(type)) {
        var hasLabel = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim() ||
          el.getAttribute("aria-labelledby") || el.closest("label") ||
          (el.id && document.querySelector("label[for=\\"" + el.id.replace(/"/g, "") + "\\"]"));
        if (!hasLabel) {
          add("label", "error", sel(el), "Form field has no label" + (el.getAttribute("placeholder") ? " (a placeholder is not a label)." : "."));
        }
      }
    }
    var interactive = tag === "BUTTON" || (tag === "A" && el.hasAttribute("href")) ||
      el.getAttribute("role") === "button" || (control && !/^(hidden)$/i.test(el.getAttribute("type") || ""));
    if ((tag === "BUTTON" || (tag === "A" && el.hasAttribute("href")) || el.getAttribute("role") === "button") && !named(el)) {
      add("name", "error", sel(el), (tag === "A" ? "Link" : "Button") + " has no accessible name.");
    }
    if (interactive) {
      var rect = el.getBoundingClientRect();
      var inline = false;
      if (tag === "A" && el.parentElement) {
        var parentText = (el.parentElement.innerText || "").trim();
        var own = (el.innerText || "").trim();
        inline = parentText.length > own.length + 8;
      }
      if (!inline && (rect.width < minTarget || rect.height < minTarget)) {
        add("target", "warn", sel(el), "Tap target is " + Math.round(rect.width) + "×" + Math.round(rect.height) + "px; aim for at least " + minTarget + "×" + minTarget + "px.");
      }
    }
  }

  var vw = window.innerWidth || root.clientWidth;
  if (root.scrollWidth > vw + 1) {
    var flagged = [];
    for (var j = 0; j < all.length; j++) {
      var node = all[j];
      if (!visible(node)) continue;
      var box = node.getBoundingClientRect();
      if (box.right <= vw + 1 || box.width === 0) continue;
      var inside = false;
      for (var k = 0; k < flagged.length; k++) { if (flagged[k].contains(node)) { inside = true; break; } }
      if (inside) continue;
      flagged.push(node);
      add("overflow", "error", sel(node), "Element extends " + Math.round(box.right - vw) + "px past the " + vw + "px viewport and causes horizontal scrolling.");
    }
    if (!flagged.length) add("overflow", "error", "html", "The page scrolls sideways (" + root.scrollWidth + "px wide in a " + vw + "px viewport).");
  }

  var heads = document.querySelectorAll("h1,h2,h3,h4,h5,h6");
  var last = 0, h1s = 0;
  for (var h = 0; h < heads.length; h++) {
    var level = Number(heads[h].tagName.slice(1));
    if (level === 1) h1s++;
    if (last && level > last + 1) add("headings", "warn", sel(heads[h]), "Heading jumps from h" + last + " to h" + level + ".");
    last = level;
  }
  if (heads.length && !h1s) add("headings", "warn", "html", "The page has headings but no h1.");
  if (h1s > 1) add("headings", "warn", "html", "The page has " + h1s + " h1 elements.");
  return issues;
}`;

/** CDP / Playwright expression: run the audit and return the issues. */
export function designAuditEval(opts: DesignAuditOptions = {}): string {
  return `(${DESIGN_AUDIT_FN})(${JSON.stringify(opts)})`;
}

export function parseDesignAuditIssues(raw: unknown): DesignAuditIssue[] {
  if (!Array.isArray(raw)) return [];
  const out: DesignAuditIssue[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    if (!DESIGN_AUDIT_KINDS.includes(value.kind as DesignAuditKind)) continue;
    const selector = typeof value.selector === "string" ? value.selector.slice(0, 300) : "";
    const message = typeof value.message === "string" ? value.message.slice(0, 300) : "";
    if (!selector || !message) continue;
    out.push({
      kind: value.kind as DesignAuditKind,
      severity: value.severity === "error" ? "error" : "warn",
      selector,
      message,
    });
    if (out.length >= 200) break;
  }
  return out;
}

export function summarizeDesignAudit(issues: DesignAuditIssue[]): {
  errors: number;
  warnings: number;
  byKind: Partial<Record<DesignAuditKind, number>>;
} {
  const byKind: Partial<Record<DesignAuditKind, number>> = {};
  let errors = 0;
  for (const issue of issues) {
    byKind[issue.kind] = (byKind[issue.kind] ?? 0) + 1;
    if (issue.severity === "error") errors += 1;
  }
  return { errors, warnings: issues.length - errors, byKind };
}

export const DESIGN_AUDIT_HEADER = "Design checks:";

/** Lines appended to the agent's playwright report. */
export function formatDesignAuditReport(issues: DesignAuditIssue[], limit = 12): string {
  if (!issues.length)
    return `${DESIGN_AUDIT_HEADER} no contrast, label, tap-target, or overflow issues found.`;
  const { errors, warnings } = summarizeDesignAudit(issues);
  const lines = [
    `${DESIGN_AUDIT_HEADER} ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}. Fix errors before you call the canvas done.`,
  ];
  const sorted = [...issues].sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1,
  );
  for (const issue of sorted.slice(0, limit)) {
    lines.push(
      `- [${issue.severity}] ${DESIGN_AUDIT_KIND_LABELS[issue.kind]} ${issue.selector}: ${issue.message}`,
    );
  }
  if (sorted.length > limit) lines.push(`- …and ${sorted.length - limit} more`);
  return lines.join("\n");
}
