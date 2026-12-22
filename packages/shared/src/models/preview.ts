import { withAssetChromeHook } from "./assetCanvas.js";
import { withGameChromeHook, withGameFeelCss } from "./gameCanvas.js";
import { withPlayBooth } from "./gameStudio.js";
import type { DesignTune } from "./designTune.js";
import type { DesignComment } from "./designComment.js";
import { CANVAS_SELECTOR_FN, DESIGN_AUDIT_FN } from "./designAudit.js";
import { INSPECTOR_STYLE_PROPS } from "./designTokens.js";

export const PREFERRED_PREVIEW_PORTS = [
  5173, 4173, 3000, 3001, 8080, 8000, 5000, 4321, 4000, 80, 443,
];

/** SSH, Docker, the Locus control plane, and other non-HTTP listeners. */
export const BLOCKED_PREVIEW_PORTS = new Set([
  22, 53, 111, 139, 445, 2375, 2376, 3999, 5353, 5900, 5901, 7420, 9222,
]);

export interface SessionPreview {
  port: number;
  path?: string;
}

export interface SessionPreviewStatus {
  ports: number[];
  active?: {
    port: number;
    path: string;
    url: string;
  };
}

export function parsePreviewPort(value: unknown): number | undefined {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 65535) return undefined;
  if (BLOCKED_PREVIEW_PORTS.has(n)) return undefined;
  return n;
}

export function sanitizePreviewPath(raw?: string): string {
  let path = (raw ?? "/").trim() || "/";
  if (!path.startsWith("/")) path = `/${path}`;
  path = path.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (path.includes("..")) return "/";
  return path.slice(0, 512);
}

export function parseSessionPreview(value: unknown): SessionPreview | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const port = parsePreviewPort(raw.port);
  if (!port) return undefined;
  const path = typeof raw.path === "string" ? sanitizePreviewPath(raw.path) : undefined;
  return path && path !== "/" ? { port, path } : { port };
}

export function pickPreviewPort(ports: readonly number[], preferred?: number): number | undefined {
  if (preferred && ports.includes(preferred)) return preferred;
  for (const port of PREFERRED_PREVIEW_PORTS) {
    if (ports.includes(port)) return port;
  }
  return ports.slice().sort((a, b) => a - b)[0];
}

export function uniquePreviewPorts(ports: readonly number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const port of ports) {
    const parsed = parsePreviewPort(port);
    if (!parsed || seen.has(parsed)) continue;
    seen.add(parsed);
    out.push(parsed);
  }
  return out.sort((a, b) => a - b);
}

/** Parse `/proc/net/tcp` or `/proc/net/tcp6` and return LISTEN ports (state 0A). */
export function parseProcNetTcp(text: string): number[] {
  const ports: number[] = [];
  for (const line of text.split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4 || cols[0] === "sl") continue;
    if (cols[3] !== "0A") continue;
    const local = cols[1] ?? "";
    const hex = local.split(":")[1];
    if (!hex) continue;
    const port = Number.parseInt(hex, 16);
    if (Number.isInteger(port)) ports.push(port);
  }
  return uniquePreviewPorts(ports);
}

const PORT_FLAG = /(?:--port|-p|port)\s*=?\s*(\d{2,5})\b/i;
const HOST_PORT = /(?:https?:\/\/)?(?:0\.0\.0\.0|127\.0\.0\.1|localhost):(\d{2,5})\b/i;
const HTTP_SERVER = /http\.server(?:\s+(\d{2,5}))?/i;
const ENV_PORT = /\bPORT=(\d{2,5})\b/;

export function guessListenPorts(command: string): number[] {
  const text = command.trim();
  if (!text) return [];
  const found: number[] = [];
  const flag = text.match(PORT_FLAG);
  if (flag?.[1]) found.push(Number(flag[1]));
  const host = text.match(HOST_PORT);
  if (host?.[1]) found.push(Number(host[1]));
  const env = text.match(ENV_PORT);
  if (env?.[1]) found.push(Number(env[1]));
  const http = text.match(HTTP_SERVER);
  if (http) found.push(http[1] ? Number(http[1]) : 8000);
  if (/\bvite\b/.test(text) && !found.length) found.push(5173);
  if (/\bnext(\s+dev)?\b/.test(text) && !found.length) found.push(3000);
  return uniquePreviewPorts(found);
}

const INSPECT_PROPS_JSON = JSON.stringify(INSPECTOR_STYLE_PROPS);

/**
 * Comment / inspect mode. Click posts the element with its computed styles and box model;
 * shift-click (or Cmd/Ctrl-click) adds to a multi-selection. A hover outline shows the target.
 */
const PICK_HOOK = `<script data-locus-pick-hook>
(function(){
  ${CANVAS_SELECTOR_FN}
  var PROPS = ${INSPECT_PROPS_JSON};
  var selected = [];
  var layer = document.createElement("div");
  layer.setAttribute("data-locus-tools-ui", "");
  layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483645";
  var hover = document.createElement("div");
  hover.style.cssText = "position:fixed;pointer-events:none;border:1.5px dashed #e08a4c;border-radius:2px;display:none;box-sizing:border-box";
  layer.appendChild(hover);
  function mount(){ if (!layer.parentNode && document.body) document.body.appendChild(layer); }
  function place(box, el){
    var r = el.getBoundingClientRect();
    box.style.left = r.left + "px"; box.style.top = r.top + "px";
    box.style.width = r.width + "px"; box.style.height = r.height + "px";
    box.style.display = r.width || r.height ? "block" : "none";
  }
  var marks = [];
  function redraw(){
    mount();
    while (marks.length > selected.length) layer.removeChild(marks.pop());
    while (marks.length < selected.length) {
      var m = document.createElement("div");
      m.style.cssText = "position:fixed;pointer-events:none;border:2px solid #e08a4c;background:rgba(224,138,76,.12);border-radius:2px;box-sizing:border-box";
      layer.appendChild(m);
      marks.push(m);
    }
    for (var i = 0; i < selected.length; i++) place(marks[i], selected[i]);
  }
  function px(v){ var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function describe(el){
    var cs = getComputedStyle(el);
    var styles = {};
    for (var i = 0; i < PROPS.length; i++) {
      var p = PROPS[i];
      if (p === "padding" || p === "margin") {
        styles[p] = [cs[p + "Top"], cs[p + "Right"], cs[p + "Bottom"], cs[p + "Left"]].join(" ");
      } else if (p === "border") {
        styles[p] = cs.borderTopWidth + " " + cs.borderTopStyle + " " + cs.borderTopColor;
      } else if (p === "border-radius") {
        styles[p] = cs.borderTopLeftRadius;
      } else {
        styles[p] = cs.getPropertyValue(p);
      }
    }
    var r = el.getBoundingClientRect();
    return {
      styles: styles,
      box: {
        width: r.width, height: r.height,
        margin: [px(cs.marginTop), px(cs.marginRight), px(cs.marginBottom), px(cs.marginLeft)],
        padding: [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)],
        border: [px(cs.borderTopWidth), px(cs.borderRightWidth), px(cs.borderBottomWidth), px(cs.borderLeftWidth)]
      }
    };
  }
  function owned(el){ return el && el.closest && el.closest("[data-locus-tools-ui],[data-locus-pin]"); }
  document.addEventListener("mouseover", function(e){
    var el = e.target;
    if (!el || !el.tagName || owned(el) || el === document.documentElement) { hover.style.display = "none"; return; }
    mount(); place(hover, el);
  }, true);
  document.addEventListener("mouseleave", function(){ hover.style.display = "none"; });
  // Shift-click builds a selection: keep the browser from also selecting text.
  document.addEventListener("mousedown", function(e){ if (e.shiftKey || e.metaKey || e.ctrlKey) e.preventDefault(); }, true);
  window.addEventListener("scroll", redraw, { passive: true });
  window.addEventListener("resize", redraw);
  window.addEventListener("message", function(e){
    if (e.source !== parent || !e.data) return;
    if (e.data.type === "locus-tools-clear-selection") { selected = []; redraw(); }
  });
  document.addEventListener("click", function(e){
    e.preventDefault();
    e.stopPropagation();
    var el = e.target;
    if (!el || !el.tagName || owned(el)) return;
    var multi = Boolean(e.shiftKey || e.metaKey || e.ctrlKey);
    if (multi) {
      var at = selected.indexOf(el);
      if (at >= 0) selected.splice(at, 1); else selected.push(el);
    } else {
      selected = [el];
    }
    redraw();
    var info = describe(el);
    parent.postMessage({
      type: "locus-design-pick",
      tag: String(el.tagName).toLowerCase(),
      text: String(el.innerText || "").trim().slice(0, 80),
      id: el.id || "",
      className: typeof el.className === "string" ? el.className : "",
      path: locusSelector(el),
      styles: info.styles,
      box: info.box,
      multi: multi,
      selected: multi && selected.indexOf(el) < 0 ? false : true
    }, "*");
  }, true);
})();
</script>`;

/**
 * Always on for web design canvases: design checks, focus an element, live style and token
 * previews, and scroll sync between viewports. Only the parent frame can drive it.
 */
const TOOLS_HOOK = `<script data-locus-tools-hook>
(function(){
  if (window.__locusTools) return;
  window.__locusTools = true;
  ${CANVAS_SELECTOR_FN}
  ${DESIGN_AUDIT_FN}
  var styled = null;
  var syncing = false, applying = false, queued = false;
  function find(s){ try { return s ? document.querySelector(s) : null; } catch (err) { return null; } }
  function reply(msg){ try { parent.postMessage(msg, "*"); } catch (err) {} }
  function restore(){
    if (!styled) return;
    if (styled.prev == null) styled.el.removeAttribute("style"); else styled.el.setAttribute("style", styled.prev);
    styled = null;
  }
  function flash(el){
    var r = el.getBoundingClientRect();
    var box = document.createElement("div");
    box.setAttribute("data-locus-tools-ui", "");
    box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #e5484d;border-radius:3px;box-shadow:0 0 0 4px rgba(229,72,77,.25);transition:opacity .4s";
    function at(){ var q = el.getBoundingClientRect(); box.style.left = q.left - 3 + "px"; box.style.top = q.top - 3 + "px"; box.style.width = q.width + 6 + "px"; box.style.height = q.height + 6 + "px"; }
    at();
    document.body.appendChild(box);
    var t = setInterval(at, 50);
    setTimeout(function(){ box.style.opacity = "0"; }, 1400);
    setTimeout(function(){ clearInterval(t); if (box.parentNode) box.parentNode.removeChild(box); }, 1900);
  }
  function tokens(){
    var names = {};
    function walk(rules){
      for (var i = 0; rules && i < rules.length; i++) {
        var rule = rules[i];
        if (rule.cssRules && !rule.selectorText) { walk(rule.cssRules); continue; }
        if (!rule.style || !/(^|,)\\s*(:root|html)\\s*(,|$)/.test(rule.selectorText || "")) continue;
        for (var j = 0; j < rule.style.length; j++) {
          var n = rule.style[j];
          if (n.indexOf("--") === 0) names[n] = true;
        }
      }
    }
    for (var s = 0; s < document.styleSheets.length; s++) {
      try { walk(document.styleSheets[s].cssRules); } catch (err) {}
    }
    var cs = getComputedStyle(document.documentElement);
    var out = [];
    for (var name in names) out.push({ name: name, value: cs.getPropertyValue(name).trim() });
    return out.slice(0, 120);
  }
  window.addEventListener("message", function(e){
    var d = e.data;
    if (e.source !== parent || !d || typeof d.type !== "string" || d.type.indexOf("locus-tools-") !== 0) return;
    if (d.type === "locus-tools-audit") {
      var issues = [];
      try { issues = locusDesignAudit(d.opts || {}); } catch (err) {}
      reply({ type: "locus-tools-audit-result", id: d.id, issues: issues });
    } else if (d.type === "locus-tools-focus") {
      var el = find(d.selector);
      if (!el) { reply({ type: "locus-tools-focus-missing", selector: d.selector }); return; }
      try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (err) { el.scrollIntoView(); }
      setTimeout(function(){ flash(el); }, 250);
    } else if (d.type === "locus-tools-style") {
      restore();
      var target = find(d.selector);
      if (!target || !d.styles) return;
      styled = { el: target, prev: target.getAttribute("style") };
      for (var k in d.styles) {
        if (d.styles[k]) target.style.setProperty(k, String(d.styles[k]), "important");
      }
    } else if (d.type === "locus-tools-style-reset") {
      restore();
    } else if (d.type === "locus-tools-tokens") {
      reply({ type: "locus-tools-tokens-result", id: d.id, tokens: tokens() });
    } else if (d.type === "locus-tools-token-preview") {
      if (typeof d.name === "string" && d.name.indexOf("--") === 0) {
        if (d.value) document.documentElement.style.setProperty(d.name, String(d.value));
        else document.documentElement.style.removeProperty(d.name);
      }
    } else if (d.type === "locus-tools-sync") {
      syncing = Boolean(d.on);
    } else if (d.type === "locus-tools-scroll") {
      var max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      applying = true;
      window.scrollTo(0, Math.max(0, Math.min(1, Number(d.ratio) || 0)) * max);
      setTimeout(function(){ applying = false; }, 120);
    }
  });
  window.addEventListener("scroll", function(){
    if (!syncing || applying || queued) return;
    queued = true;
    requestAnimationFrame(function(){
      queued = false;
      var max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      reply({ type: "locus-tools-scrolled", ratio: Math.max(0, Math.min(1, window.scrollY / max)) });
    });
  }, { passive: true });
})();
</script>`;

const EDIT_HOOK = `<script data-locus-edit-hook>
(function(){
  var allow = /^(H[1-6]|P|SPAN|A|BUTTON|LABEL|LI|TD|TH|FIGCAPTION|DT|DD|STRONG|EM|SMALL|LEGEND)$/;
  document.addEventListener("click", function(e){
    e.preventDefault();
    e.stopPropagation();
    var el = e.target;
    if (!el || !el.tagName || el.isContentEditable) return;
    if (!allow.test(el.tagName)) return;
    if (el.closest("script,style,textarea")) return;
    el.contentEditable = "true";
    el.focus();
    function done(){
      el.removeEventListener("blur", done);
      el.contentEditable = "false";
      parent.postMessage({
        type: "locus-design-edit",
        tag: String(el.tagName).toLowerCase(),
        text: String(el.innerText || "").trim().slice(0, 4000),
        id: el.id || "",
        className: typeof el.className === "string" ? el.className : ""
      }, "*");
    }
    el.addEventListener("blur", done);
  }, true);
})();
</script>`;

export function withPickHook(html: string): string {
  if (html.includes("data-locus-pick-hook")) return html;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${PICK_HOOK}</body>`);
  return `${html}${PICK_HOOK}`;
}

export function withCanvasToolsHook(html: string): string {
  if (html.includes("data-locus-tools-hook")) return html;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${TOOLS_HOOK}</body>`);
  return `${html}${TOOLS_HOOK}`;
}

export function withEditHook(html: string): string {
  if (html.includes("data-locus-edit-hook")) return html;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${EDIT_HOOK}</body>`);
  return `${html}${EDIT_HOOK}`;
}

export function withPinHook(html: string, pins: DesignComment[] = []): string {
  const rows = pins
    .filter((pin) => pin.selector.trim() && pin.status !== "resolved")
    .slice(0, 24)
    .map((pin, index) => ({
      id: pin.id || String(index + 1),
      selector: pin.selector.slice(0, 200),
      text: (pin.text ?? "").slice(0, 80),
      n: index + 1,
    }));
  if (!rows.length) return html;
  if (html.includes("data-locus-pin-hook")) return html;
  const payload = JSON.stringify(rows).replace(/</g, "\\u003c");
  const hook = `<script data-locus-pin-hook>
(function(){
  var pins = ${payload};
  function place(){
    pins.forEach(function(pin){
      try {
        var el = document.querySelector(pin.selector);
        if (!el || el.querySelector("[data-locus-pin]")) return;
        var cs = window.getComputedStyle(el);
        if (cs.position === "static") el.style.position = "relative";
        var mark = document.createElement("span");
        mark.setAttribute("data-locus-pin", pin.id);
        mark.textContent = String(pin.n);
        mark.title = pin.text || pin.selector;
        mark.style.cssText = "position:absolute;top:-8px;right:-8px;z-index:2147483646;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#e08a4c;color:#1a120c;font:600 11px/18px ui-sans-serif,system-ui,sans-serif;text-align:center;pointer-events:none;box-shadow:0 0 0 2px #fff";
        el.appendChild(mark);
      } catch (err) {}
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", place);
  else place();
})();
</script>`;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${hook}</body>`);
  return `${html}${hook}`;
}

export const CANVAS_SEQ_ATTR = "data-locus-canvas-seq";

const PREVIEW_GUARD = `<script data-locus-preview-guard>
(function(){
  var tag = document.currentScript;
  var live = tag && tag.getAttribute("data-locus-live-pointers") === "1";
  if (!live) {
    function stop(e){ e.stopImmediatePropagation(); }
    var types = ["mousemove", "pointermove", "touchmove", "deviceorientation"];
    for (var i = 0; i < types.length; i++) {
      window.addEventListener(types[i], stop, true);
      document.addEventListener(types[i], stop, true);
    }
  }
  try { void window.localStorage.getItem("locus-probe"); }
  catch (err) {
    function storage(){
      var mem = {};
      return {
        getItem: function(k){ return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
        setItem: function(k, v){ mem[k] = String(v); },
        removeItem: function(k){ delete mem[k]; },
        clear: function(){ mem = {}; },
        key: function(i){ return Object.keys(mem)[i] || null; },
        get length(){ return Object.keys(mem).length; }
      };
    }
    try {
      Object.defineProperty(window, "localStorage", { value: storage(), configurable: true });
      Object.defineProperty(window, "sessionStorage", { value: storage(), configurable: true });
    } catch (e2) {}
  }
  var seq = tag && tag.getAttribute("${CANVAS_SEQ_ATTR}");
  function ping(){
    try {
      parent.postMessage({ type: "locus-canvas-ready", seq: seq ? Number(seq) : 0 }, "*");
    } catch (err) {}
  }
  ping();
  setTimeout(ping, 0);
  setTimeout(ping, 32);
})();
</script>`;

function insertAfterOpenTag(html: string, tag: RegExp, snippet: string): string | undefined {
  const match = html.match(tag);
  if (!match || match.index == null) return undefined;
  const at = match.index + match[0].length;
  return `${html.slice(0, at)}${snippet}${html.slice(at)}`;
}

function stampCanvasSeqAttr(html: string, seq: number): string {
  const stamped = `data-locus-preview-guard ${CANVAS_SEQ_ATTR}="${seq}"`;
  if (html.includes(`${CANVAS_SEQ_ATTR}=`)) {
    return html.replace(new RegExp(`${CANVAS_SEQ_ATTR}="\\d+"`), `${CANVAS_SEQ_ATTR}="${seq}"`);
  }
  if (html.includes("data-locus-preview-guard")) {
    return html.replace("data-locus-preview-guard", stamped);
  }
  return html;
}

/** Stop mouse-follow scripts and post locus-canvas-ready. Injected on srcdoc and HTTP canvas-files. */
export function withCanvasPreviewGuard(
  html: string,
  seq?: number,
  opts?: { livePointers?: boolean },
): string {
  if (!html.trim()) return html;
  let out = html;
  if (!out.includes("data-locus-preview-guard")) {
    out =
      insertAfterOpenTag(out, /<html\b[^>]*>/i, PREVIEW_GUARD) ??
      insertAfterOpenTag(out, /<head\b[^>]*>/i, PREVIEW_GUARD) ??
      `${PREVIEW_GUARD}${out}`;
  }
  if (opts?.livePointers && !out.includes("data-locus-live-pointers=")) {
    out = out.replace(
      "data-locus-preview-guard",
      'data-locus-preview-guard data-locus-live-pointers="1"',
    );
  }
  if (seq != null && Number.isFinite(seq))
    out = stampCanvasSeqAttr(out, Math.max(0, Math.floor(seq)));
  return out;
}

export type CanvasFileDecorate = {
  pick?: boolean;
  edit?: boolean;
  seq?: number;
  /** Inject the mousemove guard (default true). Coding preview-http should pass false. */
  guard?: boolean;
  game?: boolean;
  assets?: boolean;
  tune?: DesignTune;
  pins?: DesignComment[];
  /** When set, the play-link page gets a note form that posts back to /play/:token/booth. */
  playToken?: string;
};

export function decorateCanvasHtml(html: string, opts?: CanvasFileDecorate): string {
  let out =
    opts?.guard === false
      ? html
      : withCanvasPreviewGuard(html, opts?.seq, {
          livePointers: Boolean(opts?.game || opts?.assets),
        });
  if (opts?.game) {
    out = withGameFeelCss(out, opts.tune);
    out = withGameChromeHook(out);
  }
  if (opts?.playToken) out = withPlayBooth(out, opts.playToken);
  if (opts?.assets) out = withAssetChromeHook(out);
  if (!opts?.game && !opts?.assets && opts?.guard !== false) out = withCanvasToolsHook(out);
  if (opts?.pins?.length) out = withPinHook(out, opts.pins);
  if (opts?.edit) return withEditHook(out);
  if (opts?.pick) return withPickHook(out);
  return out;
}

export function isPreviewTargetHost(host: string): boolean {
  const hostname = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!hostname) return false;
  if (hostname === "localhost" || hostname === "::1") return true;
  const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return false;
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return false;
  }
  if (hostname.startsWith("fd") || hostname.startsWith("fe80:")) return true;
  return false;
}

export function previewProxyPath(sessionId: string, port: number, path = "/"): string {
  const suffix = sanitizePreviewPath(path);
  return `/api/sessions/${encodeURIComponent(sessionId)}/preview-http/${port}${suffix === "/" ? "/" : suffix}`;
}
