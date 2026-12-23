export type EditResult = { text: string; start: number; end: number };

export function indentUnitForLanguage(lang: string): string {
  return lang === "python" || lang === "django" ? "    " : "  ";
}

export function detectIndent(text: string, lang: string): string {
  const fallback = indentUnitForLanguage(lang);
  let tabs = 0;
  let two = 0;
  let four = 0;
  let from = 0;
  for (let n = 0; n < 80 && from <= text.length; n += 1) {
    const nl = text.indexOf("\n", from);
    const to = nl < 0 ? text.length : nl;
    const line = text.slice(from, to);
    if (line.startsWith("\t")) tabs += 1;
    else if (/^ {2}[^ ]/.test(line)) two += 1;
    else if (/^ {4}/.test(line)) four += 1;
    if (nl < 0) break;
    from = nl + 1;
  }
  if (tabs > two + four) return "\t";
  if (four > two) return "    ";
  if (two > 0) return "  ";
  return fallback;
}

export function lineCommentPrefix(lang: string): string | undefined {
  if (
    lang === "python" ||
    lang === "bash" ||
    lang === "yaml" ||
    lang === "toml" ||
    lang === "docker" ||
    lang === "ini" ||
    lang === "gitignore" ||
    lang === "graphql" ||
    lang === "hcl" ||
    lang === "powershell" ||
    lang === "cmake" ||
    lang === "elixir"
  )
    return "# ";
  if (lang === "sql" || lang === "lua") return "-- ";
  if (lang === "html" || lang === "xml" || lang === "markdown") return undefined;
  if (lang === "css" || lang === "django") return undefined;
  if (lang === "scss" || lang === "less") return "// ";
  if (!lang) return "// ";
  return "// ";
}

export function blockComment(lang: string): [string, string] | undefined {
  if (lang === "html" || lang === "xml" || lang === "markdown") return ["<!-- ", " -->"];
  if (lang === "django") return ["{# ", " #}"];
  if (lang === "css" || lang === "scss" || lang === "less") return ["/* ", " */"];
  return undefined;
}

export function offsetToLineCol(text: string, offset: number): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let last = 0;
  for (let i = 0; i < clamped; i += 1) {
    if (text[i] === "\n") {
      line += 1;
      last = i + 1;
    }
  }
  return { line, col: clamped - last + 1 };
}

export function offsetAtLine(text: string, line: number): number {
  if (line <= 1) return 0;
  let current = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      current += 1;
      if (current === line) return i + 1;
    }
  }
  return text.length;
}

export type FindOptions = { caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean };
export type FindMatch = { from: number; to: number; groups: string[] };

export const FIND_MAX_MATCHES = 5_000;

/** Matches in order. A regex the user is still typing comes back as `error`, not a throw. */
export function findMatches(
  text: string,
  query: string,
  opts: FindOptions = {},
  limit = FIND_MAX_MATCHES,
): { matches: FindMatch[]; error?: string } {
  if (!query) return { matches: [] };
  const body = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let pattern: RegExp;
  try {
    pattern = new RegExp(
      opts.wholeWord ? `(?<!\\w)(?:${body})(?!\\w)` : body,
      opts.caseSensitive ? "gm" : "gim",
    );
  } catch {
    return { matches: [], error: "Invalid regex" };
  }
  const matches: FindMatch[] = [];
  for (const hit of text.matchAll(pattern)) {
    if (!hit[0]) continue;
    matches.push({
      from: hit.index,
      to: hit.index + hit[0].length,
      groups: hit.map((group) => group ?? ""),
    });
    if (matches.length >= limit) break;
  }
  return { matches };
}

/** Text that replaces one match. A regex search can use `$1` and `$&`; plain text is literal. */
export function replacementFor(match: FindMatch, replacement: string, regex = false): string {
  if (!regex) return replacement;
  return replacement.replace(/\$(\$|&|\d)/g, (raw, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return match.groups[0] ?? "";
    return match.groups[Number(key)] ?? raw;
  });
}

/** Text with every match replaced. Unlike the on-screen matches, this has no cap. */
export function replaceEvery(
  text: string,
  query: string,
  replacement: string,
  opts: FindOptions = {},
): string {
  let out = "";
  let from = 0;
  for (const match of findMatches(text, query, opts, Infinity).matches) {
    out += text.slice(from, match.from) + replacementFor(match, replacement, opts.regex);
    from = match.to;
  }
  return out + text.slice(from);
}

/** Smallest single replacement that turns `before` into `after`. */
export function minimalChange(
  before: string,
  after: string,
): { from: number; to: number; insert: string } {
  const shared = Math.min(before.length, after.length);
  let from = 0;
  while (from < shared && before[from] === after[from]) from += 1;
  let tail = 0;
  while (
    tail < shared - from &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  return { from, to: before.length - tail, insert: after.slice(from, after.length - tail) };
}

export function offsetAtLineCol(text: string, line: number, character: number): number {
  let lineNo = 0;
  let i = 0;
  while (i < text.length && lineNo < line) {
    if (text[i] === "\n") lineNo += 1;
    i += 1;
  }
  return Math.min(text.length, i + Math.max(0, character));
}

export function applyOffsetEdits(
  text: string,
  edits: Array<{ start: number; end: number; newText: string }>,
  caret: number,
): EditResult {
  const ordered = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let next = text;
  let at = caret;
  for (const edit of ordered) {
    next = next.slice(0, edit.start) + edit.newText + next.slice(edit.end);
    const delta = edit.newText.length - (edit.end - edit.start);
    if (edit.end <= caret) at += delta;
    else if (edit.start < caret) at = edit.start + edit.newText.length;
  }
  return { text: next, start: at, end: at };
}

export function suggestedChildPath(parent: string, name: string): string {
  const cleanName = name
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\.\.\//g, "")
    .trim();
  if (!cleanName) return "";
  if (!parent) return cleanName;
  return `${parent.replace(/\/+$/, "")}/${cleanName}`;
}
