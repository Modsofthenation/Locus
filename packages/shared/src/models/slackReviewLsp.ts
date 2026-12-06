/**
 * Language servers for the Slack reviewer (`languageServers`): the `diagnostics` tool, the prompt
 * note, which language server answers which file, and how diagnostics are filtered and shown.
 * Pure; the servers themselves run in `apps/server/src/slack/reviewLanguageServers.ts`.
 */
import type { ExtraToolDef } from "./mcp.js";
import type { PullFile } from "./repo.js";
import type { SlackAnalyzerHit, SlackSymbolKind } from "./slackReviewTools.js";

/** Languages a review can start a language server for. Java is left out: jdtls runs the build. */
export type SlackReviewLspLanguage = "typescript" | "python" | "go" | "rust";

const LSP_EXTENSIONS: Array<[RegExp, SlackReviewLspLanguage]> = [
  [/\.(?:[cm]?tsx?|[cm]?jsx?)$/i, "typescript"],
  [/\.pyi?$/i, "python"],
  [/\.go$/i, "go"],
  [/\.rs$/i, "rust"],
];

/** The language server that answers for `path`, if any. */
export function slackReviewLspLanguage(path: string): SlackReviewLspLanguage | undefined {
  for (const [re, lang] of LSP_EXTENSIONS) if (re.test(path)) return lang;
  return undefined;
}

export const SLACK_REVIEW_DIAGNOSTICS_TOOL: ExtraToolDef = {
  name: "diagnostics",
  description:
    "Compiler and type-checker errors and warnings from the language server (TypeScript/JavaScript, Python, Go, Rust), for one file or, without path, for every changed file. Only lines the PR changed unless all_lines is true. Dependencies are not installed, so unresolved-import errors are left out.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "File relative to the repository root. Default: every changed file.",
      },
      all_lines: {
        type: "boolean",
        description: "Include diagnostics on lines the PR didn't change. Default false.",
      },
    },
  },
};

/** Descriptions of the symbol tools when a language server answers them. */
export const SLACK_REVIEW_LSP_DEFINITION_DESCRIPTION =
  "Where a function, method, class, type, interface, enum or constant is declared. Answered by the language server for TypeScript/JavaScript, Go and Rust (from a real parse), else by a heuristic index of the repository; fall back to grep when it finds nothing.";
export const SLACK_REVIEW_LSP_REFERENCES_DESCRIPTION =
  "Every use of a name, grouped by file, with declarations and comment lines left out and tests listed last. Answered by the language server where one runs for the declaration's language (real references, not same-named words), else by a whole-word search of tracked files.";

/** Appended to the checkout tools note when `languageServers` is on. Depends on nothing else. */
export const SLACK_REVIEW_LSP_NOTE = `- find_definition and find_references are answered by a language server where one runs for the language, so references are real uses, not same-named words. diagnostics lists compiler and type errors on the changed lines: a type error on a changed line is strong evidence, but confirm it in the code, since dependencies aren't installed.`;

export type SlackReviewDiagnosticSeverity = "error" | "warning" | "info";

export interface SlackReviewDiagnostic {
  path: string;
  /** 1-based. */
  line: number;
  endLine?: number;
  severity: SlackReviewDiagnosticSeverity;
  /** e.g. `TS2345`, `E0308`, `undefined-variable`. */
  code?: string;
  /** e.g. `typescript`, `pyflakes`, `compiler`. */
  source?: string;
  message: string;
}

/** LSP severity number to ours (1 error, 2 warning, else info). */
export function slackLspSeverity(value: unknown): SlackReviewDiagnosticSeverity {
  return value === 1 ? "error" : value === 2 ? "warning" : "info";
}

/**
 * TypeScript codes that only say a dependency or its types aren't installed: the clone has no
 * `node_modules`, so these are noise. Cannot find module (2307, 2792), no declaration file
 * (7016), type definitions (2688), install @types (2580–2593), JSX runtime (2875, 7026).
 */
const TS_UNRESOLVED_CODES = new Set([
  "2307",
  "2792",
  "7016",
  "2688",
  "2580",
  "2581",
  "2582",
  "2583",
  "2584",
  "2591",
  "2592",
  "2593",
  "2875",
  "7026",
]);

const UNRESOLVED_MESSAGE =
  /cannot find module|unresolved (?:import|module|extern crate)|could not import|could not be resolved|no module named|unable to import|import-error|no required module provides|failed to load workspace|not in (?:GOROOT|std)/i;

/** True when a diagnostic only says a dependency isn't installed. */
export function isSlackUnresolvedDiagnostic(
  diag: Pick<SlackReviewDiagnostic, "code" | "message">,
): boolean {
  const code = (diag.code ?? "").replace(/^TS/i, "");
  if (TS_UNRESOLVED_CODES.has(code)) return true;
  return UNRESOLVED_MESSAGE.test(diag.message);
}

/** Sources whose diagnostics are style, not defects. */
const STYLE_SOURCES = new Set(["pycodestyle", "pydocstyle", "mccabe", "autopep8", "yapf"]);

/** Lines each changed file adds (new-file numbers), from the forge patches. */
export function slackAddedLines(
  files: Array<Pick<PullFile, "path" | "patch" | "status">>,
): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const file of files) {
    if (file.status === "removed" || !file.patch) continue;
    // Own hunk walk (not slackReviewDiff's), so this module imports nothing that imports it.
    const lines = new Set<number>();
    let n = 0;
    let inHunk = false;
    for (const row of file.patch.split("\n")) {
      const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
      if (header) {
        n = Number(header[1]);
        inHunk = true;
        continue;
      }
      if (!inHunk || row.startsWith("\\")) continue;
      if (row.startsWith("+")) lines.add(n++);
      else if (!row.startsWith("-")) n++;
    }
    out.set(file.path, lines);
  }
  return out;
}

export interface SlackDiagnosticsFilter {
  /** Lines the PR added per file. A file not in the map keeps none unless `allLines`. */
  changed?: Map<string, Set<number>>;
  allLines?: boolean;
}

export interface SlackDiagnosticsFiltered {
  kept: SlackReviewDiagnostic[];
  unresolved: number;
  unchanged: number;
  style: number;
}

/**
 * Drop unresolved-import noise, style checkers and infos, and (unless `allLines`) diagnostics on
 * lines the PR didn't add. Errors first, then by path and line; duplicates once.
 */
export function filterSlackDiagnostics(
  diags: SlackReviewDiagnostic[],
  opts: SlackDiagnosticsFilter = {},
): SlackDiagnosticsFiltered {
  let unresolved = 0;
  let unchanged = 0;
  let style = 0;
  const seen = new Set<string>();
  const kept: SlackReviewDiagnostic[] = [];
  for (const diag of diags) {
    if (diag.severity === "info" || (diag.source && STYLE_SOURCES.has(diag.source))) {
      style++;
      continue;
    }
    if (isSlackUnresolvedDiagnostic(diag)) {
      unresolved++;
      continue;
    }
    if (!opts.allLines) {
      const lines = opts.changed?.get(diag.path);
      let hit = false;
      if (lines) {
        for (let n = diag.line; n <= (diag.endLine ?? diag.line); n++) {
          if (lines.has(n)) {
            hit = true;
            break;
          }
        }
      }
      if (!hit) {
        unchanged++;
        continue;
      }
    }
    const key = `${diag.path}:${diag.line}:${diag.code ?? ""}:${diag.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(diag);
  }
  kept.sort(
    (a, b) =>
      Number(b.severity === "error") - Number(a.severity === "error") ||
      a.path.localeCompare(b.path) ||
      a.line - b.line,
  );
  return { kept, unresolved, unchanged, style };
}

/** Diagnostics rows and characters a `diagnostics` call returns at most. */
export const SLACK_REVIEW_DIAGNOSTICS_MAX = 60;
export const SLACK_REVIEW_DIAGNOSTICS_CHARS_MAX = 8_000;
const MESSAGE_MAX = 300;

function oneLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

function diagnosticLine(diag: SlackReviewDiagnostic): string {
  const where = `${diag.path}:${diag.line}${diag.endLine && diag.endLine > diag.line ? `-${diag.endLine}` : ""}`;
  const tag = [diag.severity, diag.code].filter(Boolean).join(" ");
  return `${where} [${tag}] ${oneLine(diag.message, MESSAGE_MAX)}`;
}

/** `diagnostics` tool output: the kept rows, capped, and what was left out and why. */
export function formatSlackDiagnostics(
  filtered: SlackDiagnosticsFiltered,
  opts: { files: number; allLines?: boolean; notes?: string[] },
): string {
  const rows: string[] = [];
  let used = 0;
  for (const diag of filtered.kept.slice(0, SLACK_REVIEW_DIAGNOSTICS_MAX)) {
    const row = diagnosticLine(diag);
    if (used + row.length + 1 > SLACK_REVIEW_DIAGNOSTICS_CHARS_MAX) break;
    rows.push(row);
    used += row.length + 1;
  }
  const more = filtered.kept.length - rows.length;
  const left: string[] = [];
  if (filtered.unresolved) {
    left.push(`${filtered.unresolved} about dependencies that aren't installed`);
  }
  if (filtered.unchanged) left.push(`${filtered.unchanged} on lines the PR didn't change`);
  if (filtered.style) left.push(`${filtered.style} style or info`);
  const head = rows.length
    ? `${filtered.kept.length} diagnostic(s) in ${opts.files} file(s)${opts.allLines ? "" : " on changed lines"}:`
    : `No diagnostics in ${opts.files} file(s)${opts.allLines ? "" : " on changed lines"}.`;
  return [
    head,
    ...rows,
    ...(more > 0 ? [`… ${more} more not shown`] : []),
    ...(left.length ? [`Left out: ${left.join(", ")}.`] : []),
    ...(opts.notes ?? []),
  ].join("\n");
}

/** Diagnostics on changed lines as analyzer-style hits, for the double-check's evidence. */
export function slackDiagnosticsAsHits(
  diags: SlackReviewDiagnostic[],
  max = 200,
): SlackAnalyzerHit[] {
  return diags.slice(0, max).map((diag) => ({
    tool: "diagnostics",
    rule: diag.code ?? diag.source ?? "diagnostic",
    path: diag.path,
    line: diag.line,
    ...(diag.endLine && diag.endLine > diag.line ? { endLine: diag.endLine } : {}),
    severity: diag.severity,
    message: oneLine(diag.message, MESSAGE_MAX),
  }));
}

/** LSP `SymbolKind` to the symbol index's kind. */
export function slackLspSymbolKind(kind: unknown): SlackSymbolKind {
  switch (kind) {
    case 2:
    case 3:
    case 4:
      return "module";
    case 5:
      return "class";
    case 6:
    case 9:
      return "method";
    case 10:
      return "enum";
    case 11:
      return "interface";
    case 12:
      return "function";
    case 14:
      return "const";
    case 23:
      return "struct";
    case 26:
      return "type";
    default:
      return "variable";
  }
}
