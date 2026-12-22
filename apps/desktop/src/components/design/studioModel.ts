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
export const locks = ["layout", "content", "styling", "everything"];
export type Change = {
  id: string;
  reason: string;
  styles?: Record<string, string>;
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
export function manifest(doc: Document, scope: string[]) {
  const roots = scope.map((id) => find(doc, id));
  return layers(doc)
    .filter((el) => !roots.length || roots.some((root) => root?.contains(el)))
    .map((el) => ({
      id: el.getAttribute(key),
      tag: el.localName,
      name: label(el),
      parent: el.parentElement?.getAttribute(key),
      lock: el.closest("[data-locus-lock]")?.getAttribute("data-locus-lock"),
      style: el.style.cssText.slice(0, 180),
      text: el.childElementCount ? undefined : el.textContent?.slice(0, 140),
    }));
}
export function proposals(doc: Document, scope: string[], raw: string): Change[] {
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
    const styles: Record<string, string> = {};
    for (const [prop, v] of Object.entries(row.styles ?? {})) {
      if (typeof v !== "string") throw Error("Invalid style");
      setStyle(doc.createElement("div"), prop, v);
      styles[prop] = v;
      kinds.add(category(prop));
    }
    change.styles = styles;
    if (!kinds.size) change.blocked = "No editable properties";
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
  }
  return identify(doc);
}
export function preview(html: string, theme: string, stress: string) {
  const doc = read(html);
  doc
    .querySelectorAll("script,iframe,frame,object,embed,base,meta,link,portal")
    .forEach((el) => el.remove());
  for (const el of doc.querySelectorAll("*")) {
    for (const a of Array.from(el.attributes))
      if (/^on|href$|^action$|^formaction$|^autofocus$|^contenteditable$/i.test(a.name))
        el.removeAttribute(a.name);
  }
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:; base-uri 'none'; form-action 'none'";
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
