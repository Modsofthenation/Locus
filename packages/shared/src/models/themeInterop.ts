/**
 * Theme interop: reads colour themes from other tools (VS Code, TextMate,
 * iTerm2, Alacritty, Windows Terminal, base16) into a Locus theme spec, and
 * writes a Locus theme out as CSS variables, a Tailwind config, W3C design
 * tokens or a VS Code colour theme. The parsers are deliberately small and
 * only read colours; the result is loose spec data for customThemeFromInput.
 */
import {
  CUSTOM_THEME_ANSI_KEYS,
  CUSTOM_THEME_COLOR_KEYS,
  CUSTOM_THEME_EXTRA_COLOR_KEYS,
  CUSTOM_THEME_SYNTAX_KEYS,
  codeSurfaces,
  hexContrast,
  inkOn,
  mixHex,
  resolveCodeColors,
  type CustomTheme,
  type CustomThemeAnsiKey,
  type CustomThemeSyntaxKey,
} from "./customTheme.js";
import { MAX_THEME_PACK_BYTES } from "./themePack.js";

export const FOREIGN_THEME_FORMATS = [
  "vscode",
  "textmate",
  "iterm2",
  "alacritty",
  "windows-terminal",
  "base16",
] as const;
export type ForeignThemeFormat = (typeof FOREIGN_THEME_FORMATS)[number];

export const FOREIGN_THEME_FORMAT_LABELS: Record<ForeignThemeFormat, string> = {
  vscode: "VS Code theme",
  textmate: "TextMate theme",
  iterm2: "iTerm2 colours",
  alacritty: "Alacritty theme",
  "windows-terminal": "Windows Terminal scheme",
  base16: "base16 scheme",
};

/** File extensions the importer understands (for file pickers). */
export const FOREIGN_THEME_EXTENSIONS = [
  ".json",
  ".jsonc",
  ".tmTheme",
  ".itermcolors",
  ".toml",
  ".yaml",
  ".yml",
] as const;

type Row = Record<string, unknown>;
type AnsiColors = Partial<Record<CustomThemeAnsiKey, string>>;
type SyntaxColors = Partial<Record<CustomThemeSyntaxKey, string>>;

const MAX_DEPTH = 64;

function isPlain(value: unknown): value is Row {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Drops undefined values and empty nested objects. */
function compact<T extends Row>(row: T): T {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === undefined) continue;
    if (isPlain(value)) {
      const nested = compact(value);
      if (Object.keys(nested).length) out[key] = nested;
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

// ─────────────────────────── Colours ───────────────────────────

interface ParsedColor {
  hex: string;
  alpha: number;
}

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `0xrrggbb`, bare `rrggbb` or `rgb()`/`rgba()`. */
function parseColor(value: unknown): ParsedColor | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim().toLowerCase();
  const fn =
    /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(
      raw,
    );
  if (fn) {
    const [r, g, b] = [fn[1], fn[2], fn[3]].map((n) => Math.min(255, Number(n)));
    const a = fn[4] ? (fn[4].endsWith("%") ? parseFloat(fn[4]) / 100 : parseFloat(fn[4])) : 1;
    return { hex: rgbHex(r! / 255, g! / 255, b! / 255), alpha: clamp01(a) };
  }
  const digits = raw.replace(/^(#|0x)/, "");
  if (!/^[0-9a-f]+$/.test(digits)) return undefined;
  const hasPrefix = digits.length !== raw.length;
  if (digits.length === 3 || digits.length === 4) {
    if (!hasPrefix) return undefined;
    const full = [...digits].map((ch) => ch + ch).join("");
    return {
      hex: `#${full.slice(0, 6)}`,
      alpha: full.length === 8 ? parseInt(full.slice(6), 16) / 255 : 1,
    };
  }
  if (digits.length === 6) return { hex: `#${digits}`, alpha: 1 };
  if (digits.length === 8) {
    return { hex: `#${digits.slice(0, 6)}`, alpha: parseInt(digits.slice(6), 16) / 255 };
  }
  return undefined;
}

/** A colour as 6-digit hex, alpha dropped. */
function hex(value: unknown): string | undefined {
  return parseColor(value)?.hex;
}

function clamp01(n: number): number {
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
}

function rgbHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((c) =>
      Math.round(clamp01(c) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function isLight(bg: string): boolean {
  return hexContrast(bg, "#000000") > hexContrast(bg, "#ffffff");
}

/** The first candidate readable on the background, or the most readable one. */
function readableOn(
  bg: string | undefined,
  candidates: Array<string | undefined>,
): string | undefined {
  const list = candidates.filter((c): c is string => Boolean(c));
  if (!bg) return list[0];
  return (
    list.find((c) => hexContrast(c, bg) >= 3) ??
    [...list].sort((a, b) => hexContrast(b, bg) - hexContrast(a, bg))[0]
  );
}

function nameFromFile(filename: string | undefined): string | undefined {
  if (!filename) return undefined;
  const stem = filename
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[^.]+$/, "")
    .replace(/[-_.]+/g, " ")
    .trim();
  return stem ? stem[0]!.toUpperCase() + stem.slice(1) : undefined;
}

// ─────────────────────────── Parsers ───────────────────────────

/** Applies `edit` to the parts of JSON text outside strings; strings are copied as is. */
function mapOutsideStrings(text: string, edit: (chunk: string) => string): string {
  let out = "";
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '"') continue;
    out += edit(text.slice(start, i));
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    out += text.slice(i, j + 1);
    i = j;
    start = j + 1;
  }
  return out + edit(text.slice(start));
}

/** JSON with comments and trailing commas (VS Code's JSONC). */
export function stripJsonComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += ch;
      i += 1;
    }
  }
  return mapOutsideStrings(out, (chunk) => chunk.replace(/,(\s*[}\]])/g, "$1"));
}

function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(stripJsonComments(text));
  } catch {
    return undefined;
  }
}

const XML_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n =
        code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return XML_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

type PlistToken = { tag: string; close: boolean; empty: boolean } | { text: string };

/** A property list (XML plist) as plain JSON values. */
export function parsePlist(text: string): unknown {
  const body = text
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "");
  const tokens: PlistToken[] = [];
  const re = /<(\/?)([A-Za-z]+)\b[^>]*?(\/?)>|([^<]+)/g;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m[4] !== undefined) {
      if (m[4].trim()) tokens.push({ text: m[4] });
    } else {
      tokens.push({ tag: m[2]!, close: m[1] === "/", empty: m[3] === "/" });
    }
  }
  let pos = 0;
  const fail = (): never => {
    throw new Error("The property list is malformed");
  };
  const open = (): { tag: string; empty: boolean } => {
    const token = tokens[pos++];
    if (!token || "text" in token || token.close) return fail();
    return token;
  };
  const closeTag = (tag: string) => {
    const token = tokens[pos++];
    if (!token || "text" in token || !token.close || token.tag !== tag) fail();
  };
  const textUntil = (tag: string): string => {
    const token = tokens[pos];
    let value = "";
    if (token && "text" in token) {
      value = decodeXml(token.text);
      pos += 1;
    }
    closeTag(tag);
    return value;
  };
  const value = (depth: number): unknown => {
    if (depth > MAX_DEPTH) fail();
    const { tag, empty } = open();
    switch (tag) {
      case "plist": {
        if (empty) return undefined;
        const inner = value(depth + 1);
        closeTag("plist");
        return inner;
      }
      case "dict": {
        const out: Row = {};
        if (empty) return out;
        for (;;) {
          const next = tokens[pos];
          if (next && !("text" in next) && next.close && next.tag === "dict") {
            pos += 1;
            return out;
          }
          const key = open();
          if (key.tag !== "key") fail();
          const name = key.empty ? "" : textUntil("key");
          const item = value(depth + 1);
          if (name !== "__proto__") out[name] = item;
        }
      }
      case "array": {
        const out: unknown[] = [];
        if (empty) return out;
        for (;;) {
          const next = tokens[pos];
          if (next && !("text" in next) && next.close && next.tag === "array") {
            pos += 1;
            return out;
          }
          out.push(value(depth + 1));
        }
      }
      case "true":
      case "false":
        if (!empty) closeTag(tag);
        return tag === "true";
      case "real":
      case "integer": {
        const raw = empty ? "" : textUntil(tag);
        return Number(raw.trim());
      }
      case "string":
      case "date":
      case "data":
        return empty ? "" : textUntil(tag);
      default:
        return fail();
    }
  };
  return value(0);
}

/** Puts a value at a dotted path, creating tables on the way. */
function setPath(root: Row, path: readonly string[], value: unknown): void {
  let node = root;
  for (const part of path.slice(0, -1)) {
    if (part === "__proto__") return;
    if (!isPlain(node[part])) node[part] = {};
    node = node[part] as Row;
  }
  const last = path[path.length - 1];
  if (last !== undefined && last !== "__proto__") node[last] = value;
}

function ensureTable(root: Row, path: readonly string[]): void {
  let node = root;
  for (const part of path) {
    if (part === "__proto__") return;
    if (!isPlain(node[part])) node[part] = {};
    node = node[part] as Row;
  }
}

/** Splits on a separator that is outside quotes and braces. */
function splitOutside(text: string, sep: string): string[] {
  const parts: string[] = [];
  let quote = "";
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') i += 1;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") depth -= 1;
    else if (ch === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function stripHashComment(line: string): string {
  let quote = "";
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') i += 1;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]!))) return line.slice(0, i);
  }
  return line;
}

function unquote(raw: string): string {
  const text = raw.trim();
  if (text.length >= 2 && text[0] === '"' && text.endsWith('"')) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.length >= 2 && text[0] === "'" && text.endsWith("'")) return text.slice(1, -1);
  return text;
}

function tomlKey(raw: string): string[] {
  return splitOutside(raw.trim(), ".").map((part) => unquote(part));
}

function tomlValue(raw: string): unknown {
  const text = raw.trim();
  if (text.startsWith("{") && text.endsWith("}")) {
    const table: Row = {};
    for (const pair of splitOutside(text.slice(1, -1), ",")) {
      const eq = splitOutside(pair, "=");
      if (eq.length < 2) continue;
      setPath(table, tomlKey(eq[0]!), tomlValue(eq.slice(1).join("=")));
    }
    return table;
  }
  if (text.startsWith('"') || text.startsWith("'")) return unquote(text);
  if (text === "true" || text === "false") return text === "true";
  const n = Number(text.replace(/_/g, ""));
  return Number.isFinite(n) && text ? n : text;
}

/** The tables and key/value pairs of a TOML file (no arrays of tables or multi-line values). */
export function parseToml(text: string): Row {
  const root: Row = {};
  let table: string[] = [];
  let skip = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripHashComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith("[[")) {
      skip = true;
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      table = tomlKey(line.slice(1, -1));
      skip = false;
      ensureTable(root, table);
      continue;
    }
    if (skip) continue;
    const eq = splitOutside(line, "=");
    if (eq.length < 2) continue;
    setPath(root, [...table, ...tomlKey(eq[0]!)], tomlValue(eq.slice(1).join("=")));
  }
  return root;
}

/** Nested maps of scalars from block YAML (no lists, anchors or multi-line strings). */
export function parseYaml(text: string): Row {
  const root: Row = {};
  const stack: Array<{ indent: number; node: Row }> = [{ indent: -1, node: root }];
  for (const rawLine of text.split(/\r?\n/)) {
    const content = stripHashComment(rawLine);
    if (!content.trim() || content.trim() === "---") continue;
    const indent = content.length - content.trimStart().length;
    const line = content.trim();
    if (line.startsWith("- ")) continue;
    const match = /^("[^"]*"|'[^']*'|[^:]+?)\s*:(?:\s+(.*))?$/.exec(line);
    if (!match) continue;
    while (stack.length > 1 && stack[stack.length - 1]!.indent >= indent) stack.pop();
    const parent = stack[stack.length - 1]!.node;
    const key = unquote(match[1]!);
    if (key === "__proto__") continue;
    const value = match[2]?.trim();
    if (value === undefined || value === "") {
      const child: Row = {};
      parent[key] = child;
      stack.push({ indent, node: child });
    } else {
      parent[key] = unquote(value);
    }
  }
  return root;
}

// ─────────────────────────── Syntax scopes ───────────────────────────

/** TextMate scope prefixes and the Locus syntax role they paint. Longest prefix wins. */
const SCOPE_ROLES: Array<[string, CustomThemeSyntaxKey]> = [
  ["keyword", "keyword"],
  ["storage", "keyword"],
  ["string", "string"],
  ["comment", "comment"],
  ["constant.numeric", "number"],
  ["entity.name.function", "function"],
  ["support.function", "function"],
  ["entity.name.type", "type"],
  ["entity.name.class", "type"],
  ["support.type", "type"],
  ["support.class", "type"],
  ["storage.type", "type"],
  ["meta.decorator", "decorator"],
  ["punctuation.decorator", "decorator"],
  ["entity.name.function.decorator", "decorator"],
  ["support", "builtin"],
  ["variable.language", "builtin"],
  ["support.function.builtin", "builtin"],
  ["entity.other.attribute-name", "attribute"],
];

function scopeMatches(scope: string, prefix: string): boolean {
  return scope === prefix || scope.startsWith(`${prefix}.`);
}

function scopeRole(scope: string): { role: CustomThemeSyntaxKey; extra: number } | undefined {
  let best: [string, CustomThemeSyntaxKey] | undefined;
  for (const entry of SCOPE_ROLES) {
    if (scopeMatches(scope, entry[0]) && (!best || entry[0].length > best[0].length)) best = entry;
  }
  return best ? { role: best[1], extra: scope.length - best[0].length } : undefined;
}

interface ScopeRule {
  scopes: string[];
  foreground?: string;
  background?: string;
}

function scopeList(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return parts
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.trim().split(/\s+/).pop() ?? "")
    .filter(Boolean);
}

/** Syntax and diff colours from TextMate-style rules; the most general matching scope wins. */
function syntaxFromRules(rules: readonly ScopeRule[]): {
  syntax: SyntaxColors;
  diffAdd?: string;
  diffDel?: string;
} {
  const chosen = new Map<CustomThemeSyntaxKey, { extra: number; color: string }>();
  let diffAdd: string | undefined;
  let diffDel: string | undefined;
  for (const rule of rules) {
    if (!rule.foreground) continue;
    for (const scope of rule.scopes) {
      if (scopeMatches(scope, "markup.inserted")) diffAdd ??= rule.foreground;
      if (scopeMatches(scope, "markup.deleted")) diffDel ??= rule.foreground;
      const hit = scopeRole(scope);
      if (!hit) continue;
      const prev = chosen.get(hit.role);
      if (!prev || hit.extra <= prev.extra) {
        chosen.set(hit.role, { extra: hit.extra, color: rule.foreground });
      }
    }
  }
  const syntax: SyntaxColors = {};
  for (const [role, { color }] of chosen) syntax[role] = color;
  return { syntax, diffAdd, diffDel };
}

// ─────────────────────────── Converters ───────────────────────────

const ANSI_ORDER = CUSTOM_THEME_ANSI_KEYS;

interface TerminalColors {
  name?: string;
  bg?: string;
  fg?: string;
  cursor?: string;
  selection?: string;
  ansi: AnsiColors;
  syntax?: SyntaxColors;
}

/** A spec from terminal colours: the page is the terminal, the accent its blue (or magenta). */
function terminalSpec(t: TerminalColors): Row {
  const { bg, fg, ansi } = t;
  const accent = readableOn(bg, [ansi.blue, ansi.brightBlue, ansi.magenta, ansi.brightMagenta]);
  const accent2 =
    accent === ansi.magenta || accent === ansi.brightMagenta
      ? readableOn(bg, [ansi.cyan, ansi.brightCyan])
      : readableOn(bg, [ansi.magenta, ansi.brightMagenta, ansi.cyan]);
  return compact({
    name: t.name,
    scheme: bg ? (isLight(bg) ? "light" : "dark") : undefined,
    colors: {
      bg,
      text: fg,
      accent,
      accent2,
      accentInk: accent ? inkOn(accent, bg ?? "#111111") : undefined,
      danger: readableOn(bg, [ansi.red, ansi.brightRed]),
      ok: readableOn(bg, [ansi.green, ansi.brightGreen]),
      warn: readableOn(bg, [ansi.yellow, ansi.brightYellow]),
    },
    extraColors: {
      terminal: bg,
      terminalText: fg,
      terminalCursor: t.cursor,
      caret: t.cursor,
      selection: t.selection,
    },
    code: {
      syntax: t.syntax,
      ansi: Object.keys(ansi).length ? ansi : undefined,
      diffAdd: ansi.green,
      diffDel: ansi.red,
    },
  });
}

const VSCODE_ANSI: Record<CustomThemeAnsiKey, string> = Object.fromEntries(
  ANSI_ORDER.map((key) => [key, `terminal.ansi${key[0]!.toUpperCase()}${key.slice(1)}`]),
) as Record<CustomThemeAnsiKey, string>;

function fromVsCode(json: Row, filename?: string): Row {
  const colors = isPlain(json.colors) ? json.colors : {};
  const rules: ScopeRule[] = [];
  let globalFg: string | undefined;
  let globalBg: string | undefined;
  if (Array.isArray(json.tokenColors)) {
    for (const item of json.tokenColors) {
      if (!isPlain(item) || !isPlain(item.settings)) continue;
      const scopes = scopeList(item.scope);
      const foreground = hex(item.settings.foreground);
      const background = hex(item.settings.background);
      if (!scopes.length) {
        globalFg ??= foreground;
        globalBg ??= background;
      } else {
        rules.push({ scopes, foreground, background });
      }
    }
  }
  const bg = hex(colors["editor.background"]) ?? globalBg;
  /** Translucent colours are laid over the editor background. */
  const get = (key: string): string | undefined => {
    const parsed = parseColor(colors[key]);
    if (!parsed) return undefined;
    return parsed.alpha < 1 && bg ? mixHex(bg, parsed.hex, parsed.alpha) : parsed.hex;
  };
  const opaque = (key: string): string | undefined => {
    const parsed = parseColor(colors[key]);
    return parsed && parsed.alpha >= 0.5 ? get(key) : undefined;
  };
  const type = typeof json.type === "string" ? json.type.toLowerCase() : "";
  const scheme =
    type === "light" || type === "hclight"
      ? "light"
      : type === "dark" || type === "hc" || type === "hcdark"
        ? "dark"
        : bg
          ? isLight(bg)
            ? "light"
            : "dark"
          : undefined;
  const { syntax, diffAdd, diffDel } = syntaxFromRules(rules);
  const ansi: AnsiColors = {};
  for (const key of ANSI_ORDER) {
    const value = hex(colors[VSCODE_ANSI[key]]);
    if (value) ansi[key] = value;
  }
  const accent =
    opaque("button.background") ??
    opaque("focusBorder") ??
    opaque("activityBarBadge.background") ??
    get("textLink.foreground") ??
    syntax.function;
  return compact({
    name: typeof json.name === "string" ? json.name : nameFromFile(filename),
    scheme,
    colors: {
      bg,
      surface: get("sideBar.background"),
      raised: get("editorWidget.background") ?? get("input.background"),
      overlay: get("menu.background") ?? get("quickInput.background"),
      text: hex(colors["editor.foreground"]) ?? hex(colors.foreground) ?? globalFg,
      muted: get("descriptionForeground"),
      faint: get("editorLineNumber.foreground"),
      accent,
      accent2:
        get("activityBarBadge.background") === accent
          ? undefined
          : get("activityBarBadge.background"),
      accentInk: get("button.foreground"),
      danger: get("editorError.foreground") ?? get("errorForeground"),
      ok: get("gitDecoration.addedResourceForeground") ?? ansi.green,
      warn: get("editorWarning.foreground") ?? ansi.yellow,
    },
    extraColors: {
      border: get("panel.border") ?? get("contrastBorder"),
      link: get("textLink.foreground"),
      selection: get("editor.selectionBackground"),
      focus: opaque("focusBorder"),
      rail: get("activityBar.background"),
      sidebar: get("sideBar.background"),
      sidebarText: get("sideBar.foreground"),
      topbar: get("titleBar.activeBackground"),
      caret: get("editorCursor.foreground"),
      terminal: get("terminal.background"),
      terminalText: get("terminal.foreground"),
      terminalCursor: get("terminalCursor.foreground"),
    },
    code: {
      syntax,
      ansi,
      diffAdd:
        get("editorGutter.addedBackground") ??
        diffAdd ??
        get("gitDecoration.addedResourceForeground"),
      diffDel:
        get("editorGutter.deletedBackground") ??
        diffDel ??
        get("gitDecoration.deletedResourceForeground"),
    },
  });
}

function fromTextMate(plist: Row, filename?: string): Row {
  const items = Array.isArray(plist.settings) ? plist.settings.filter(isPlain) : [];
  const first = items[0];
  const global = first && !first.scope && isPlain(first.settings) ? first.settings : {};
  const rules: ScopeRule[] = [];
  for (const item of items) {
    if (item === first && !item.scope) continue;
    if (!isPlain(item.settings)) continue;
    rules.push({
      scopes: scopeList(item.scope),
      foreground: hex(item.settings.foreground),
      background: hex(item.settings.background),
    });
  }
  const bg = hex(global.background);
  const sel = parseColor(global.selection);
  const { syntax, diffAdd, diffDel } = syntaxFromRules(rules);
  const accent = readableOn(bg, [syntax.function, syntax.keyword, hex(global.caret)]);
  return compact({
    name: typeof plist.name === "string" ? plist.name : nameFromFile(filename),
    scheme: bg ? (isLight(bg) ? "light" : "dark") : undefined,
    colors: {
      bg,
      text: hex(global.foreground),
      accent,
      accent2: syntax.keyword !== accent ? syntax.keyword : syntax.type,
    },
    extraColors: {
      caret: hex(global.caret),
      selection: sel ? (sel.alpha < 1 && bg ? mixHex(bg, sel.hex, sel.alpha) : sel.hex) : undefined,
      codeBlock: bg,
      codeText: hex(global.foreground),
    },
    code: { syntax, diffAdd, diffDel },
  });
}

function itermComponent(value: unknown): string | undefined {
  if (!isPlain(value)) return undefined;
  const r = Number(value["Red Component"]);
  const g = Number(value["Green Component"]);
  const b = Number(value["Blue Component"]);
  if (![r, g, b].every(Number.isFinite)) return undefined;
  return rgbHex(r, g, b);
}

function fromIterm(plist: Row, filename?: string): Row {
  const ansi: AnsiColors = {};
  ANSI_ORDER.forEach((key, i) => {
    const value = itermComponent(plist[`Ansi ${i} Color`]);
    if (value) ansi[key] = value;
  });
  return terminalSpec({
    name: nameFromFile(filename),
    bg: itermComponent(plist["Background Color"]),
    fg: itermComponent(plist["Foreground Color"]),
    cursor: itermComponent(plist["Cursor Color"]),
    selection: itermComponent(plist["Selection Color"]),
    ansi,
  });
}

function ansiFrom(normal: unknown, bright: unknown): AnsiColors {
  const ansi: AnsiColors = {};
  for (const key of ANSI_ORDER) {
    const isBright = key.startsWith("bright");
    const base = isBright ? key[6]!.toLowerCase() + key.slice(7) : key;
    const table = isBright ? bright : normal;
    const value = isPlain(table) ? hex(table[base]) : undefined;
    if (value) ansi[key] = value;
  }
  return ansi;
}

function fromAlacritty(colors: Row, name: string | undefined): Row {
  const primary = isPlain(colors.primary) ? colors.primary : {};
  const cursor = isPlain(colors.cursor) ? colors.cursor : {};
  const selection = isPlain(colors.selection) ? colors.selection : {};
  return terminalSpec({
    name,
    bg: hex(primary.background),
    fg: hex(primary.foreground),
    cursor: hex(cursor.cursor),
    selection: hex(selection.background),
    ansi: ansiFrom(colors.normal, colors.bright),
  });
}

function fromWindowsTerminal(scheme: Row, filename?: string): Row {
  const ansi: AnsiColors = {};
  for (const key of ANSI_ORDER) {
    // Windows Terminal calls magenta "purple".
    const alias = key === "magenta" ? "purple" : key === "brightMagenta" ? "brightPurple" : key;
    const value = hex(scheme[key]) ?? hex(scheme[alias]);
    if (value) ansi[key] = value;
  }
  return terminalSpec({
    name: typeof scheme.name === "string" ? scheme.name : nameFromFile(filename),
    bg: hex(scheme.background),
    fg: hex(scheme.foreground),
    cursor: hex(scheme.cursorColor),
    selection: hex(scheme.selectionBackground),
    ansi,
  });
}

function fromBase16(yaml: Row, filename?: string): Row {
  const lower = Object.fromEntries(Object.entries(yaml).map(([k, v]) => [k.toLowerCase(), v]));
  // tinted-theming's newer layout nests the colours under `palette`.
  const source = isPlain(lower.palette)
    ? Object.fromEntries(Object.entries(lower.palette).map(([k, v]) => [k.toLowerCase(), v]))
    : lower;
  const b = (n: string) => hex(source[`base0${n}`]);
  const name =
    typeof lower.scheme === "string"
      ? lower.scheme
      : typeof lower.name === "string"
        ? lower.name
        : nameFromFile(filename);
  const spec = terminalSpec({
    name,
    bg: b("0"),
    fg: b("5"),
    cursor: b("5"),
    selection: b("2"),
    ansi: compact({
      black: b("0"),
      red: b("8"),
      green: b("b"),
      yellow: b("a"),
      blue: b("d"),
      magenta: b("e"),
      cyan: b("c"),
      white: b("5"),
      brightBlack: b("3"),
      brightRed: b("8"),
      brightGreen: b("b"),
      brightYellow: b("a"),
      brightBlue: b("d"),
      brightMagenta: b("e"),
      brightCyan: b("c"),
      brightWhite: b("7"),
    }),
    syntax: compact({
      keyword: b("e"),
      string: b("b"),
      comment: b("3"),
      number: b("9"),
      function: b("d"),
      type: b("a"),
      decorator: b("f"),
      builtin: b("c"),
      attribute: b("9"),
    }),
  });
  const colors = spec.colors as Row;
  const accent = b("d") ?? (colors.accent as string | undefined);
  const bg = b("0");
  return compact({
    ...spec,
    colors: {
      ...colors,
      surface: b("1"),
      raised: b("2"),
      muted: b("4"),
      accent,
      accent2: b("e") ?? colors.accent2,
      accentInk: accent ? inkOn(accent, bg ?? "#111111") : undefined,
    },
  });
}

// ─────────────────────────── Detection ───────────────────────────

interface Classified {
  format: ForeignThemeFormat;
  convert: () => Row;
}

function isVsCodeTheme(json: Row): boolean {
  if (Array.isArray(json.tokenColors)) return true;
  if (typeof json.$schema === "string" && json.$schema.includes("vscode")) return true;
  return isPlain(json.colors) && Object.keys(json.colors).some((key) => key.includes("."));
}

function isWindowsTerminalScheme(value: unknown): value is Row {
  return (
    isPlain(value) &&
    typeof value.background === "string" &&
    typeof value.foreground === "string" &&
    ("black" in value || "brightBlack" in value || "purple" in value || "red" in value)
  );
}

function alacrittyColors(root: Row): Row | undefined {
  const colors = root.colors;
  return isPlain(colors) && (isPlain(colors.primary) || isPlain(colors.normal))
    ? colors
    : undefined;
}

function isBase16(root: Row): boolean {
  const lower = new Set(Object.keys(root).map((k) => k.toLowerCase()));
  if (isPlain(root.palette)) {
    for (const key of Object.keys(root.palette)) lower.add(key.toLowerCase());
  }
  return ["base00", "base05", "base0d"].every((key) => lower.has(key));
}

function classify(text: string, filename?: string): Classified | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(filename ?? "")?.[1]?.toLowerCase() ?? "";
  const body = text.replace(/^\uFEFF/, "").trim();
  if (body.startsWith("<")) {
    const plist = parsePlist(body);
    if (!isPlain(plist)) return undefined;
    if (Object.keys(plist).some((key) => /^Ansi \d+ Color$/.test(key))) {
      return { format: "iterm2", convert: () => fromIterm(plist, filename) };
    }
    if (Array.isArray(plist.settings)) {
      return { format: "textmate", convert: () => fromTextMate(plist, filename) };
    }
    return undefined;
  }
  if (/^[[{/]/.test(body)) {
    const json = parseJsonc(body);
    if (!isPlain(json)) return undefined;
    if (isVsCodeTheme(json)) return { format: "vscode", convert: () => fromVsCode(json, filename) };
    const scheme = Array.isArray(json.schemes)
      ? (json.schemes as unknown[]).find(isWindowsTerminalScheme)
      : json;
    if (isWindowsTerminalScheme(scheme)) {
      return { format: "windows-terminal", convert: () => fromWindowsTerminal(scheme, filename) };
    }
    return undefined;
  }
  if (ext === "toml" || /^\s*\[colors[.\]]/m.test(body)) {
    const colors = alacrittyColors(parseToml(body));
    if (colors) {
      return { format: "alacritty", convert: () => fromAlacritty(colors, nameFromFile(filename)) };
    }
  }
  if (
    ext === "yaml" ||
    ext === "yml" ||
    /^\s*(base0[0-9a-f]|colors|palette|scheme)\s*:/im.test(body)
  ) {
    const yaml = parseYaml(body);
    if (isBase16(yaml)) return { format: "base16", convert: () => fromBase16(yaml, filename) };
    const colors = alacrittyColors(yaml);
    if (colors) {
      return { format: "alacritty", convert: () => fromAlacritty(colors, nameFromFile(filename)) };
    }
  }
  return undefined;
}

/**
 * Which foreign format the text is, or undefined (a Locus theme or pack, or
 * something unknown). Never throws.
 */
export function detectForeignTheme(
  text: string,
  filename?: string,
): ForeignThemeFormat | undefined {
  if (typeof text !== "string" || text.length > MAX_THEME_PACK_BYTES) return undefined;
  try {
    return classify(text, filename)?.format;
  } catch {
    return undefined;
  }
}

/**
 * Converts a VS Code, TextMate, iTerm2, Alacritty, Windows Terminal or base16
 * theme into a loose Locus theme spec. Run the result through
 * customThemeFromInput to validate it.
 */
export function importForeignTheme(
  text: string,
  filename?: string,
): { spec: Record<string, unknown>; format: ForeignThemeFormat } {
  if (typeof text !== "string" || !text.trim()) throw new Error("The theme file is empty");
  if (text.length > MAX_THEME_PACK_BYTES) throw new Error("The theme file is too large");
  let found: Classified | undefined;
  try {
    found = classify(text, filename);
  } catch {
    found = undefined;
  }
  if (!found) {
    throw new Error(
      "Not a theme Locus can read. Use a Locus theme, or a VS Code, TextMate, iTerm2, Alacritty, Windows Terminal or base16 theme.",
    );
  }
  const spec = found.convert();
  const colors = isPlain(spec.colors) ? spec.colors : {};
  if (!colors.bg && !colors.text && !colors.accent) {
    throw new Error(
      `That ${FOREIGN_THEME_FORMAT_LABELS[found.format]} has no colours Locus can use`,
    );
  }
  if (typeof spec.name !== "string" || !spec.name.trim()) spec.name = "Imported theme";
  if (typeof spec.summary !== "string") {
    spec.summary = `Imported from a ${FOREIGN_THEME_FORMAT_LABELS[found.format]}`;
  }
  return { spec, format: found.format };
}

// ─────────────────────────── Exports ───────────────────────────

function kebab(key: string): string {
  return key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function resolved(theme: CustomTheme) {
  const extra = theme.extraColors ?? {};
  return {
    extra,
    code: resolveCodeColors(theme.colors, extra, theme.scheme, theme.code),
    surfaces: codeSurfaces(theme.colors, extra, theme.scheme),
  };
}

function setExtras(theme: CustomTheme): Array<[string, string]> {
  const extra = theme.extraColors ?? {};
  return CUSTOM_THEME_EXTRA_COLOR_KEYS.flatMap((key) => (extra[key] ? [[key, extra[key]!]] : []));
}

function commentSafe(text: string): string {
  return text.replace(/\*\//g, "* /").replace(/[\r\n]+/g, " ");
}

/** `:root { --locus-bg: …; }` with the palette, set surface colours, syntax, ANSI and diffs. */
export function themeToCssVariables(theme: CustomTheme, prefix = "locus"): string {
  const name =
    prefix
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "locus";
  const { code } = resolved(theme);
  const lines: string[] = [`  color-scheme: ${theme.scheme};`];
  const add = (key: string, value: string) => lines.push(`  --${name}-${key}: ${value};`);
  for (const key of CUSTOM_THEME_COLOR_KEYS) add(kebab(key), theme.colors[key]);
  for (const [key, value] of setExtras(theme)) add(kebab(key), value);
  for (const key of CUSTOM_THEME_SYNTAX_KEYS) add(`syntax-${key}`, code.syntax[key]);
  for (const key of CUSTOM_THEME_ANSI_KEYS) add(`ansi-${kebab(key)}`, code.ansi[key]);
  add("diff-add", code.diffAdd);
  add("diff-del", code.diffDel);
  return `/* ${commentSafe(theme.name)} (Locus theme) */\n:root {\n${lines.join("\n")}\n}\n`;
}

/** Colours as one nested object, shared by the Tailwind and design-token exports. */
function colorTree(theme: CustomTheme): Record<string, string | Record<string, string>> {
  const { code } = resolved(theme);
  const c = theme.colors;
  const tree: Record<string, string | Record<string, string>> = {
    bg: c.bg,
    surface: c.surface,
    raised: c.raised,
    overlay: c.overlay,
    text: { DEFAULT: c.text, muted: c.muted, faint: c.faint },
    accent: { DEFAULT: c.accent, ink: c.accentInk, 2: c.accent2 },
    danger: c.danger,
    ok: c.ok,
    warn: c.warn,
  };
  for (const [key, value] of setExtras(theme)) tree[kebab(key)] = value;
  tree.syntax = { ...code.syntax };
  tree.ansi = Object.fromEntries(CUSTOM_THEME_ANSI_KEYS.map((key) => [kebab(key), code.ansi[key]]));
  tree.diff = { add: code.diffAdd, del: code.diffDel };
  return tree;
}

/** A Tailwind config module: `export default { theme: { extend: { colors } } }`. */
export function themeToTailwind(theme: CustomTheme): string {
  const config = { theme: { extend: { colors: colorTree(theme) } } };
  return `// ${commentSafe(theme.name)} (Locus theme)\n/** @type {import('tailwindcss').Config} */\nexport default ${JSON.stringify(config, null, 2)};\n`;
}

/** W3C design tokens (DTCG): `{ "color": { "bg": { "$type": "color", "$value": "#…" } } }`. */
export function themeToDesignTokens(theme: CustomTheme): string {
  const token = (value: string) => ({ $type: "color", $value: value });
  const { code } = resolved(theme);
  const color: Row = {};
  for (const key of CUSTOM_THEME_COLOR_KEYS) color[key] = token(theme.colors[key]);
  for (const [key, value] of setExtras(theme)) color[key] = token(value);
  color.syntax = Object.fromEntries(
    CUSTOM_THEME_SYNTAX_KEYS.map((key) => [key, token(code.syntax[key])]),
  );
  color.ansi = Object.fromEntries(
    CUSTOM_THEME_ANSI_KEYS.map((key) => [key, token(code.ansi[key])]),
  );
  color.diff = { add: token(code.diffAdd), del: token(code.diffDel) };
  return `${JSON.stringify(
    { $description: `${theme.name} (Locus theme, ${theme.scheme})`, color },
    null,
    2,
  )}\n`;
}

const VSCODE_SCOPES: Record<CustomThemeSyntaxKey, string[]> = {
  keyword: ["keyword", "storage", "keyword.control"],
  string: ["string"],
  comment: ["comment", "punctuation.definition.comment"],
  number: ["constant.numeric"],
  function: ["entity.name.function", "support.function"],
  type: ["entity.name.type", "entity.name.class", "support.type", "support.class", "storage.type"],
  decorator: ["meta.decorator", "punctuation.decorator"],
  builtin: ["support", "variable.language", "support.function.builtin"],
  attribute: ["entity.other.attribute-name"],
};

/** A VS Code colour theme (JSON) with workbench colours, terminal ANSI and tokenColors. */
export function themeToVsCode(theme: CustomTheme): string {
  const { extra, code, surfaces } = resolved(theme);
  const c = theme.colors;
  const selection = extra.selection ?? mixHex(c.bg, c.accent, 0.3);
  const colors: Record<string, string> = {
    foreground: c.text,
    descriptionForeground: c.muted,
    errorForeground: c.danger,
    focusBorder: extra.focus ?? c.accent,
    "editor.background": c.bg,
    "editor.foreground": c.text,
    "editor.selectionBackground": selection,
    "editorCursor.foreground": extra.caret ?? c.accent,
    "editorLineNumber.foreground": c.faint,
    "editorLineNumber.activeForeground": c.muted,
    "editorWidget.background": c.raised,
    "editorError.foreground": c.danger,
    "editorWarning.foreground": c.warn,
    "editorGutter.addedBackground": code.diffAdd,
    "editorGutter.deletedBackground": code.diffDel,
    "input.background": c.raised,
    "input.foreground": c.text,
    "dropdown.background": c.raised,
    "menu.background": c.overlay,
    "menu.foreground": c.text,
    "quickInput.background": c.overlay,
    "button.background": c.accent,
    "button.foreground": c.accentInk,
    "badge.background": c.accent,
    "badge.foreground": c.accentInk,
    "activityBarBadge.background": c.accent2,
    "activityBarBadge.foreground": inkOn(c.accent2, c.accentInk),
    "textLink.foreground": extra.link ?? c.accent,
    "activityBar.background": extra.rail ?? c.surface,
    "activityBar.foreground": c.text,
    "sideBar.background": extra.sidebar ?? c.surface,
    "sideBar.foreground": extra.sidebarText ?? c.text,
    "titleBar.activeBackground": extra.topbar ?? c.surface,
    "titleBar.activeForeground": c.text,
    "statusBar.background": extra.topbar ?? c.surface,
    "statusBar.foreground": c.text,
    "panel.background": c.surface,
    "panel.border": extra.border ?? mixHex(c.bg, c.text, 0.15),
    "gitDecoration.addedResourceForeground": c.ok,
    "gitDecoration.deletedResourceForeground": c.danger,
    "gitDecoration.modifiedResourceForeground": c.warn,
    "terminal.background": surfaces.terminal,
    "terminal.foreground": surfaces.terminalText,
    "terminalCursor.foreground": extra.terminalCursor ?? extra.caret ?? c.accent,
  };
  for (const key of CUSTOM_THEME_ANSI_KEYS) colors[VSCODE_ANSI[key]] = code.ansi[key];
  const tokenColors: Row[] = [
    { settings: { background: c.bg, foreground: c.text } },
    ...CUSTOM_THEME_SYNTAX_KEYS.map((key) => ({
      name: key[0]!.toUpperCase() + key.slice(1),
      scope: VSCODE_SCOPES[key],
      settings: {
        foreground: code.syntax[key],
        ...(key === "comment" ? { fontStyle: "italic" } : {}),
      },
    })),
    { name: "Inserted", scope: ["markup.inserted"], settings: { foreground: code.diffAdd } },
    { name: "Deleted", scope: ["markup.deleted"], settings: { foreground: code.diffDel } },
  ];
  return `${JSON.stringify(
    {
      $schema: "vscode://schemas/color-theme",
      name: theme.name,
      type: theme.scheme,
      semanticHighlighting: true,
      colors,
      tokenColors,
    },
    null,
    2,
  )}\n`;
}
