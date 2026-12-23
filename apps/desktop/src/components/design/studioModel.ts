import { INSPECTOR_STYLE_PROPS, safeCssValue } from "@locus/shared";

export const properties = [
  ...INSPECTOR_STYLE_PROPS,
  "flex-direction",
  "align-items",
  "justify-content",
  "grid-template-columns",
  "max-width",
  "min-width",
  "margin-left",
  "margin-top",
  "padding-left",
  "padding-top",
  "box-shadow",
  "opacity",
  "object-fit",
  "object-position",
  "cursor",
  "transition",
  "flex-wrap",
  "align-self",
  "order",
];
export const sizes = [390, 768, 1440];
export const breakpoints = { phone: 390, tablet: 768, desktop: 1440 } as const;
type Breakpoint = keyof typeof breakpoints;
/** Boards are laid out as if in a window this tall, then grow to show the whole page. */
export const VIEW_HEIGHT = 860;
export const MAX_BOARD_HEIGHT = 12000;
export const locks = ["layout", "content", "styling", "everything"];
export type Change = {
  id: string;
  reason: string;
  styles?: Record<string, string>;
  /** Styles for one screen size only. */
  responsive?: Partial<Record<Breakpoint, Record<string, string>>>;
  text?: string;
  blocked?: string;
  replacement?: HTMLElement;
};
export const key = "data-locus-layer";
export function read(html: string) {
  // Parse off the live document so scripts and resource loads stay inert.
  const doc = document.implementation.createHTMLDocument("");
  doc.documentElement.innerHTML = html;
  const original = html.match(/<html\s[^>]*>/i)?.[0];
  if (original) {
    const t = doc.createElement("template");
    t.innerHTML = original.replace(/^<html/i, "<div") + "</div>";
    for (const attr of t.content.firstElementChild?.attributes ?? [])
      doc.documentElement.setAttribute(attr.name, attr.value);
  }
  return doc;
}
export function write(doc: Document) {
  return "<!doctype html>\n" + doc.documentElement.outerHTML;
}
export function layers(doc: Document) {
  return Array.from(doc.body.querySelectorAll<HTMLElement>("[" + key + "]"));
}
export function identify(doc: Document) {
  let i = 0;
  const seen = new Set<string>();
  const reserved = new Set(layers(doc).map((node) => node.getAttribute(key)));
  for (const el of doc.body.querySelectorAll("*")) {
    if (
      el.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
      el.matches("script,style,link,meta,base,template,noscript,title,source,br,option")
    )
      continue;
    let id = el.getAttribute(key) ?? "";
    if (!/^l\d+$/.test(id) || seen.has(id)) {
      do {
        id = "l" + ++i;
      } while (reserved.has(id));
      el.setAttribute(key, id);
    }
    seen.add(id);
  }
  return write(doc);
}
export function find(doc: Document, id: string) {
  return /^l\d+$/.test(id) ? doc.body.querySelector<HTMLElement>("[" + key + "=" + id + "]") : null;
}
export function label(el: Element) {
  return (
    el.getAttribute("aria-label") ||
    el.id ||
    el.getAttribute("alt") ||
    el.classList[0] ||
    (!el.childElementCount && el.textContent?.trim()) ||
    el.localName
  ).slice(0, 45);
}
export function suggestions(el: Element) {
  if (el.matches("img,picture")) return ["Improve crop", "Round corners"];
  if (el.matches("nav,header")) return ["Make responsive", "Simplify navigation"];
  if (el.matches("button,a")) return ["Improve contrast", "Emphasise action"];
  if (!el.childElementCount) return ["Shorten copy", "Improve typography"];
  return ["Improve hierarchy", "Simplify spacing", "Make more premium"];
}
export function setStyle(el: HTMLElement, prop: string, value: string, width = 0) {
  if (!properties.includes(prop as (typeof properties)[number]))
    throw Error("Unsupported property");
  if (value && typeof value !== "string") throw Error("Expected a CSS string");
  if (value && (!safeCssValue(value) || /url\s*\(|\\|@/i.test(value)))
    throw Error("Invalid CSS value");
  if (!width) {
    if (!value) el.style.removeProperty(prop);
    else el.style.setProperty(prop, value);
    return;
  }
  const doc = el.ownerDocument;
  const id = el.getAttribute(key);
  const name = id + "-" + width + "-" + prop;
  let style = doc.head.querySelector('style[data-locus-rule="' + name + '"]');
  if (!value) {
    style?.remove();
    return;
  }
  if (!style) {
    style = doc.createElement("style");
    style.setAttribute("data-locus-rule", name);
    doc.head.append(style);
  }
  const condition =
    width === 390
      ? "(max-width:599px)"
      : width === 768
        ? "(min-width:600px) and (max-width:1023px)"
        : "(min-width:1024px)";
  style.textContent =
    "@media " + condition + "{[" + key + '="' + id + '"]{' + prop + ":" + value + " !important}}";
}
function category(prop: string) {
  return /^(color|background-color|font-|text-|line-height|letter-spacing|border|box-shadow|opacity|cursor|transition|object-)/.test(
    prop,
  )
    ? "styling"
    : "layout";
}
const inherited = [
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
];
const defaults =
  /^(none|normal|auto|0|1|0px|0px none .*|rgba\(0, 0, 0, 0\)|all|all 0s.*|none 0s.*|fill|50% 50%|row|nowrap|block)$/;
/** Resolved values from a rendered frame, for the properties Studio can edit. */
export function computed(el: Element): Record<string, string> {
  const css = el.ownerDocument.defaultView?.getComputedStyle(el);
  return Object.fromEntries(properties.map((p) => [p, css?.getPropertyValue(p) ?? ""]));
}
/** Only what sets this element apart, so a page of layers still fits in one request. */
function rendered(el: HTMLElement) {
  const own = computed(el);
  // Top-level layers keep inherited values: the page body is not a layer the model can see.
  const parent = el.parentElement?.hasAttribute(key) ? computed(el.parentElement) : {};
  const css: Record<string, string> = {};
  for (const [p, v] of Object.entries(own)) {
    if (!v || p === "width" || p === "height") continue;
    if (inherited.includes(p) ? v !== parent[p] : !defaults.test(v)) css[p] = v.slice(0, 120);
  }
  const box = el.getBoundingClientRect();
  return { css, box: [box.x, box.y, box.width, box.height].map(Math.round) };
}
export function parentLayer(doc: Document, id: string) {
  return (
    find(doc, id)
      ?.parentElement?.closest("[" + key + "]")
      ?.getAttribute(key) ?? undefined
  );
}
/** Pass the rendered frame as `live` to include stylesheet values and positions. */
export function manifest(doc: Document, scope: string[], live?: Document | null) {
  const roots = scope.map((id) => find(doc, id));
  return layers(doc)
    .filter((el) => !roots.length || roots.some((root) => root?.contains(el)))
    .map((el) => ({
      ...(live ? renderedLayer(live, el.getAttribute(key)!) : {}),
      id: el.getAttribute(key),
      tag: el.localName,
      name: label(el),
      parent: el.parentElement?.getAttribute(key),
      lock: el.closest("[data-locus-lock]")?.getAttribute("data-locus-lock"),
      style: el.style.cssText.slice(0, 180),
      text: el.childElementCount ? undefined : el.textContent?.slice(0, 140),
    }));
}
function renderedLayer(live: Document, id: string) {
  const node = live.body && find(live, id);
  return node ? rendered(node) : {};
}
export function proposals(
  doc: Document,
  scope: string[],
  raw: string,
  breakpointsOnly = false,
): Change[] {
  const changes = JSON.parse(raw);
  if (!Array.isArray(changes)) throw Error("Expected a list of changes");
  const allowed = new Set(manifest(doc, scope).map((row) => row.id));
  return changes.slice(0, 60).map((row) => {
    if (!row || typeof row.id !== "string" || typeof row.reason !== "string")
      throw Error("Invalid suggestion");
    const el = find(doc, row.id);
    const change: Change = { id: row.id, reason: row.reason.slice(0, 240) };
    if (!el || !allowed.has(row.id)) return { ...change, blocked: "Outside selection" };
    const kinds = new Set<string>();
    if (typeof row.text === "string") {
      if (
        el.childElementCount ||
        !el.matches(
          "p,span,a,button,label,li,h1,h2,h3,h4,h5,h6,div,small,strong,em,td,th,figcaption",
        )
      )
        return { ...change, blocked: "Not a text layer" };
      change.text = row.text.slice(0, 3000);
      kinds.add("content");
    }
    const checked = (raw: unknown) => {
      const styles: Record<string, string> = {};
      for (const [prop, v] of Object.entries(raw ?? {})) {
        if (typeof v !== "string") throw Error("Invalid style");
        setStyle(doc.createElement("div"), prop, v);
        styles[prop] = v;
        kinds.add(category(prop));
      }
      return styles;
    };
    change.styles = checked(row.styles);
    for (const name of Object.keys(breakpoints) as Breakpoint[]) {
      const styles = checked(row.responsive?.[name]);
      if (Object.keys(styles).length) change.responsive = { ...change.responsive, [name]: styles };
    }
    if (!kinds.size) change.blocked = "No editable properties";
    if (breakpointsOnly && (Object.keys(change.styles).length || change.text !== undefined))
      change.blocked = "Would change every screen size";
    // Ancestor styles may affect the layout or inherited styles of a locked child.
    for (const node of doc.querySelectorAll("[data-locus-lock]")) {
      const lock = node.getAttribute("data-locus-lock")!;
      if ((node.contains(el) || el.contains(node)) && (lock === "everything" || kinds.has(lock)))
        change.blocked = label(node) + " · " + lock + " locked";
    }
    return change;
  });
}
export function apply(doc: Document, changes: Change[], width = 0) {
  for (const change of changes) {
    const el = find(doc, change.id);
    if (!el || change.blocked) continue;
    if (change.replacement) {
      if (el.closest("[data-locus-lock]") || el.querySelector("[data-locus-lock]")) continue;
      const next = doc.importNode(change.replacement, true);
      for (const nested of next.querySelectorAll("[" + key + "]")) nested.removeAttribute(key);
      next.setAttribute(key, change.id);
      if (el.id) next.id = el.id;
      el.replaceWith(next);
      continue;
    }
    if (change.text !== undefined) el.textContent = change.text;
    for (const [p, v] of Object.entries(change.styles ?? {})) setStyle(el, p, v, width);
    for (const [name, styles] of Object.entries(change.responsive ?? {}))
      for (const [p, v] of Object.entries(styles))
        setStyle(el, p, v, breakpoints[name as Breakpoint]);
  }
  return identify(doc);
}
// Boards grow to the page's full height, so vh must not grow with them.
export function fixViewportHeight(css: string) {
  return css.replace(
    /(?<=[\s:(,+*/-])(?<!\w-)(\d*\.?\d+)[dsl]?vh\b/g,
    (_, n: string) => Math.round(parseFloat(n) * VIEW_HEIGHT) / 100 + "px",
  );
}
function localFile(href: string | null) {
  return !!href?.trim() && !/^([a-z][a-z\d+.-]*:|\/|\\|#)/i.test(href.trim());
}
/**
 * The script-free document an editing frame shows. `files` is the absolute URL of this design's
 * canvas-files folder: images, fonts and stylesheets may load from there and nowhere else local.
 */
export function preview(html: string, theme: string, stress: string, files = "") {
  const doc = read(html);
  doc.querySelectorAll("script,iframe,frame,object,embed,base,meta,portal").forEach((el) => {
    el.remove();
  });
  for (const link of doc.querySelectorAll("link"))
    if (!files || !link.relList.contains("stylesheet") || !localFile(link.getAttribute("href")))
      link.remove();
  for (const style of doc.querySelectorAll("style"))
    style.textContent = fixViewportHeight(style.textContent ?? "");
  for (const el of doc.querySelectorAll("*")) {
    const inline = el.getAttribute("style");
    if (inline && /vh/.test(inline)) el.setAttribute("style", fixViewportHeight(inline));
    if (el.localName === "link") {
      for (const a of Array.from(el.attributes))
        if (!["rel", "href", "media"].includes(a.name)) el.removeAttribute(a.name);
      continue;
    }
    for (const a of Array.from(el.attributes))
      if (el.localName === "use" && /href$/.test(a.name) && a.value.startsWith("#")) continue;
      else if (/^on|href$|^action$|^formaction$|^autofocus$|^contenteditable$/i.test(a.name))
        el.removeAttribute(a.name);
  }
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  const local = files ? " " + files : "";
  policy.content =
    "default-src 'none'; style-src 'unsafe-inline'" +
    local +
    "; img-src data: https:" +
    local +
    "; font-src data:" +
    local +
    "; base-uri " +
    (files || "'none'") +
    "; form-action 'none'";
  if (files) {
    const base = doc.createElement("base");
    base.href = files;
    doc.head.prepend(base);
  }
  doc.head.prepend(policy);
  if (theme !== "auto") {
    doc.documentElement.dataset.theme = theme;
    doc.documentElement.classList.toggle("dark", theme === "dark");
    doc.documentElement.style.colorScheme = theme;
  }
  if (stress !== "Normal")
    for (const el of doc.querySelectorAll("p,h1,h2,h3,li,td,button,span")) {
      if (!el.childElementCount && el.textContent?.trim())
        el.textContent = stress === "Empty" ? "" : el.textContent.repeat(4);
    }
  if (stress === "Large list")
    for (const list of doc.querySelectorAll("ul,tbody")) {
      const item = list.firstElementChild;
      if (item) for (let i = 0; i < 25; i++) list.append(item.cloneNode(true));
    }
  return write(doc);
}

// Compare the recorded source before identifying new nodes. Reassigning missing
// IDs first could make a replacement look like the original locked layer.
export function changedLocks(previous: string, current: string) {
  if (previous === current || !previous.includes("data-locus-lock")) return [];
  const before = read(previous),
    after = read(current);
  return layers(before)
    .filter((node) => {
      const lock = node.dataset.locusLock;
      if (!lock) return false;
      const target = find(after, node.getAttribute(key)!);
      if (!target || target.dataset.locusLock !== lock) return true;
      // Flag the entire subtree conservatively, including indirect edits to children.
      return node.outerHTML !== target.outerHTML;
    })
    .map(label);
}
