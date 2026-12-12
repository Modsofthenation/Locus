/**
 * Coverage of changed lines (`coverage`): which lines a PR adds that the coverage report CI already
 * made for its head commit says no test runs. Pure: parsing lcov, Cobertura XML and Istanbul
 * (`coverage-final.json`, `coverage-summary.json`), mapping report paths to repo paths, counting
 * covered changed lines and branches, the fenced "Coverage of changed lines" section, the summary
 * line and the optional `tests` findings. The server finds and reads the report
 * (`apps/server/src/slack/reviewCoverage.ts`).
 */
import { wrapUntrusted } from "../untrusted.js";
import { reviewPathMatchesGlob } from "./slackReviewDiff.js";
import { reviewPlural } from "./slackReviewFormat.js";
import { slackAddedLines } from "./slackReviewLsp.js";
import { DEFAULT_REVIEW_IGNORE_GLOBS, type SlackReviewCoverage } from "./slackReviewerConfig.js";
import type { SlackReviewComment } from "./slackReviewResult.js";
import { isSlackTestPath } from "./slackReviewTools.js";
import type { PullFile } from "./repo.js";

export type SlackCoverageFormat = "lcov" | "cobertura" | "istanbul" | "istanbul-summary";

/** Characters of the section's fenced body. */
export const SLACK_REVIEW_COVERAGE_CHARS = 2_500;
/** Uncovered ranges listed per file in the section. */
export const SLACK_REVIEW_COVERAGE_RANGES_PER_FILE = 8;
/** Report files of one format merged from an artifact or folder. */
export const SLACK_REVIEW_COVERAGE_REPORT_FILES_MAX = 10;

/** One source file in a coverage report. */
export interface SlackCoverageFile {
  /** As the report names it (absolute CI paths and package-relative paths are common). */
  path: string;
  /** Other names for the same file (Cobertura `<source>` + filename). */
  altPaths?: string[];
  /** Instrumented line → hit count. */
  lines: Map<number, number>;
  /** Line → branches taken / branches there. */
  branches: Map<number, { covered: number; total: number }>;
  /** `coverage-summary.json`: line totals for the whole file, no per-line data. */
  totals?: { covered: number; total: number };
}

export interface SlackCoverageReport {
  format: SlackCoverageFormat;
  files: SlackCoverageFile[];
}

// ---------------------------------------------------------------------------------------------
// Parsers

function nonNegative(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function lineNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function setHits(file: SlackCoverageFile, line: number, hits: number): void {
  file.lines.set(line, Math.max(file.lines.get(line) ?? 0, hits));
}

function addBranch(file: SlackCoverageFile, line: number, covered: number, total: number): void {
  const row = file.branches.get(line);
  if (!row) file.branches.set(line, { covered, total });
  else
    file.branches.set(line, {
      covered: Math.max(row.covered, covered),
      total: Math.max(row.total, total),
    });
}

function newFile(path: string): SlackCoverageFile {
  return { path, lines: new Map(), branches: new Map() };
}

/** lcov tracefile (`lcov.info`): `SF:`, `DA:line,hits`, `BRDA:line,block,branch,taken`. */
export function parseSlackLcov(text: string): SlackCoverageReport {
  const files: SlackCoverageFile[] = [];
  let current: SlackCoverageFile | undefined;
  // Per file: line → [taken, total] while reading BRDA rows.
  let branchRows = new Map<number, { covered: number; total: number }>();
  const flush = () => {
    if (!current) return;
    for (const [line, row] of branchRows) addBranch(current, line, row.covered, row.total);
    branchRows = new Map();
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      flush();
      current = newFile(line.slice(3).trim());
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("DA:")) {
      const [n, hits] = line.slice(3).split(",");
      const at = lineNumber(n);
      if (at) setHits(current, at, nonNegative(hits));
    } else if (line.startsWith("BRDA:")) {
      const [n, , , taken] = line.slice(5).split(",");
      const at = lineNumber(n);
      if (!at) continue;
      const row = branchRows.get(at) ?? { covered: 0, total: 0 };
      row.total += 1;
      if (taken !== "-" && nonNegative(taken) > 0) row.covered += 1;
      branchRows.set(at, row);
    } else if (line === "end_of_record") {
      flush();
      current = undefined;
    }
  }
  flush();
  return { format: "lcov", files };
}

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function xmlText(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X"))
      return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
    return XML_ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function xmlAttrs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of text.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out[match[1]!] = xmlText(match[2] ?? match[3] ?? "");
  }
  return out;
}

/**
 * Cobertura XML (`coverage.xml`, `cobertura-coverage.xml`): each `<class filename>` and its
 * `<line number hits branch condition-coverage>` rows; `<source>` roots give other names.
 */
export function parseSlackCobertura(xml: string): SlackCoverageReport {
  const sources = [...xml.matchAll(/<source>([\s\S]*?)<\/source>/g)]
    .map((match) => xmlText(match[1]!).trim().replace(/\\/g, "/").replace(/\/+$/, ""))
    .filter(Boolean);
  const byPath = new Map<string, SlackCoverageFile>();
  for (const match of xml.matchAll(/<class\b([^>]*?)(?:\/>|>([\s\S]*?)<\/class>)/g)) {
    const attrs = xmlAttrs(match[1]!);
    const filename = attrs.filename?.trim();
    if (!filename) continue;
    let file = byPath.get(filename);
    if (!file) {
      file = newFile(filename);
      if (sources.length && !filename.startsWith("/")) {
        file.altPaths = sources.map((root) => `${root}/${filename}`);
      }
      byPath.set(filename, file);
    }
    for (const row of (match[2] ?? "").matchAll(/<line\b([^>]*?)\/?>/g)) {
      const line = xmlAttrs(row[1]!);
      const at = lineNumber(line.number);
      if (!at) continue;
      setHits(file, at, nonNegative(line.hits));
      if (line.branch === "true") {
        const cond = /\((\d+)\s*\/\s*(\d+)\)/.exec(line["condition-coverage"] ?? "");
        if (cond) addBranch(file, at, Number(cond[1]), Number(cond[2]));
      }
    }
  }
  return { format: "cobertura", files: [...byPath.values()] };
}

type IstanbulLoc = { start?: { line?: unknown } };
type IstanbulEntry = {
  path?: unknown;
  statementMap?: Record<string, IstanbulLoc>;
  s?: Record<string, unknown>;
  branchMap?: Record<string, { line?: unknown; locations?: IstanbulLoc[]; loc?: IstanbulLoc }>;
  b?: Record<string, unknown>;
  data?: IstanbulEntry;
};

/** Istanbul `coverage-final.json`: statements give line hits, branch locations give branches. */
export function parseSlackIstanbulFinal(json: unknown): SlackCoverageReport {
  const files: SlackCoverageFile[] = [];
  if (!json || typeof json !== "object" || Array.isArray(json))
    return { format: "istanbul", files };
  for (const [key, raw] of Object.entries(json as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = ((raw as IstanbulEntry).data ?? raw) as IstanbulEntry;
    const file = newFile(typeof entry.path === "string" && entry.path ? entry.path : key);
    for (const [id, loc] of Object.entries(entry.statementMap ?? {})) {
      const at = lineNumber(loc?.start?.line);
      if (at) setHits(file, at, nonNegative(entry.s?.[id]));
    }
    for (const [id, branch] of Object.entries(entry.branchMap ?? {})) {
      const counts = Array.isArray(entry.b?.[id]) ? (entry.b[id] as unknown[]) : [];
      const perLine = new Map<number, { covered: number; total: number }>();
      counts.forEach((count, i) => {
        const at =
          lineNumber(branch?.locations?.[i]?.start?.line) ??
          lineNumber(branch?.line) ??
          lineNumber(branch?.loc?.start?.line);
        if (!at) return;
        const row = perLine.get(at) ?? { covered: 0, total: 0 };
        row.total += 1;
        if (nonNegative(count) > 0) row.covered += 1;
        perLine.set(at, row);
      });
      for (const [at, row] of perLine) {
        const old = file.branches.get(at);
        file.branches.set(
          at,
          old ? { covered: old.covered + row.covered, total: old.total + row.total } : row,
        );
      }
    }
    files.push(file);
  }
  return { format: "istanbul", files };
}

/** Istanbul `coverage-summary.json`: line totals per file only. */
export function parseSlackIstanbulSummary(json: unknown): SlackCoverageReport {
  const files: SlackCoverageFile[] = [];
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    return { format: "istanbul-summary", files };
  }
  for (const [key, raw] of Object.entries(json as Record<string, unknown>)) {
    if (key === "total" || !raw || typeof raw !== "object") continue;
    const lines = (raw as { lines?: { total?: unknown; covered?: unknown } }).lines;
    if (!lines) continue;
    const file = newFile(key);
    file.totals = { covered: nonNegative(lines.covered), total: nonNegative(lines.total) };
    files.push(file);
  }
  return { format: "istanbul-summary", files };
}

/**
 * Parse a report by its name and content: lcov, Cobertura XML, Istanbul final or summary JSON.
 * Undefined when it is none of these.
 */
export function parseSlackCoverageReport(
  name: string,
  text: string,
): SlackCoverageReport | undefined {
  const trimmed = text.trimStart();
  if (/\.(?:info|lcov)$/i.test(name) || /^(?:TN:|SF:)/m.test(text.slice(0, 4_096))) {
    const report = parseSlackLcov(text);
    return report.files.length ? report : undefined;
  }
  if (trimmed.startsWith("<")) {
    if (!/<coverage\b/.test(text.slice(0, 8_192))) return undefined;
    const report = parseSlackCobertura(text);
    return report.files.length ? report : undefined;
  }
  if (trimmed.startsWith("{")) {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return undefined;
    }
    const values = Object.values((json ?? {}) as Record<string, unknown>);
    const istanbul = values.some(
      (row) =>
        row !== null &&
        typeof row === "object" &&
        ("statementMap" in row || ("data" in row && typeof row.data === "object")),
    );
    const report = istanbul
      ? parseSlackIstanbulFinal(json)
      : /summary/i.test(name) || (json as Record<string, unknown>).total
        ? parseSlackIstanbulSummary(json)
        : undefined;
    return report?.files.length ? report : undefined;
  }
  return undefined;
}

/**
 * How good a file name is as a coverage report: 1 lcov, 2 Istanbul final, 3 Cobertura, 4
 * Istanbul summary, 0 not a report. Lower is better (more detail).
 */
export function slackCoverageReportRank(name: string): number {
  const base = name.replace(/\\/g, "/").split("/").at(-1)?.toLowerCase() ?? "";
  if (base === "lcov.info" || base.endsWith(".lcov") || /^lcov.*\.info$/.test(base)) return 1;
  if (base === "coverage-final.json") return 2;
  if (/cobertura.*\.xml$/.test(base) || base === "coverage.xml") return 3;
  if (base === "coverage-summary.json") return 4;
  return 0;
}

/** The best-ranked report files among `names`, at most `SLACK_REVIEW_COVERAGE_REPORT_FILES_MAX`. */
export function pickSlackCoverageReportFiles(names: readonly string[]): string[] {
  const ranked = names
    .map((name) => ({ name, rank: slackCoverageReportRank(name) }))
    .filter((row) => row.rank > 0);
  if (!ranked.length) return [];
  const best = Math.min(...ranked.map((row) => row.rank));
  return ranked
    .filter((row) => row.rank === best)
    .map((row) => row.name)
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, SLACK_REVIEW_COVERAGE_REPORT_FILES_MAX);
}

/** Several reports (shards, packages) as one: files by path, the higher hit count wins. */
export function mergeSlackCoverageReports(
  reports: readonly SlackCoverageReport[],
): SlackCoverageReport | undefined {
  if (!reports.length) return undefined;
  const byPath = new Map<string, SlackCoverageFile>();
  for (const report of reports) {
    for (const file of report.files) {
      const old = byPath.get(file.path);
      if (!old) {
        byPath.set(file.path, {
          ...file,
          lines: new Map(file.lines),
          branches: new Map(file.branches),
        });
        continue;
      }
      for (const [line, hits] of file.lines) setHits(old, line, hits);
      for (const [line, row] of file.branches) addBranch(old, line, row.covered, row.total);
      if (file.totals && !old.totals) old.totals = file.totals;
    }
  }
  return { format: reports[0]!.format, files: [...byPath.values()] };
}

// ---------------------------------------------------------------------------------------------
// Paths

/** A report path in repo form: forward slashes, no `file://`, drive letter or `./`. */
export function normalizeSlackCoveragePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/^file:\/\//i, "")
    .replace(/^[A-Za-z]:\//, "/")
    .replace(/\/\.\//g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

/**
 * The report file for each repo path. A report path matches when it is the repo path, ends with
 * it (an absolute CI path such as `/home/runner/work/api/api/src/a.ts`), or is a relative path the
 * repo path ends with (a report made inside a package). The last only counts when it points at
 * one of `repoPaths`, so `index.ts` can't stand for every `index.ts`.
 */
export function mapSlackCoverageFiles(
  report: SlackCoverageReport,
  repoPaths: readonly string[],
): Map<string, SlackCoverageFile> {
  const out = new Map<string, SlackCoverageFile>();
  const names = report.files.map((file) => ({
    file,
    names: [file.path, ...(file.altPaths ?? [])].map(normalizeSlackCoveragePath),
  }));
  for (const repoPath of repoPaths) {
    let best: { file: SlackCoverageFile; score: number } | undefined;
    for (const row of names) {
      for (const name of row.names) {
        let score = 0;
        if (name === repoPath) score = 10_000;
        else if (name.endsWith(`/${repoPath}`)) score = 5_000;
        else if (
          !name.startsWith("/") &&
          repoPath.endsWith(`/${name}`) &&
          repoPaths.filter((other) => other === name || other.endsWith(`/${name}`)).length === 1
        ) {
          score = name.split("/").length;
        }
        if (score > (best?.score ?? 0)) best = { file: row.file, score };
      }
    }
    if (best) out.set(repoPath, best.file);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Changed lines

const SOURCE_EXT =
  /\.(?:[cm]?[jt]sx?|py|go|rb|java|kts?|swift|rs|php|cs|scala|exs?|c|cc|cpp|h|hpp|m|mm|dart|vue|svelte|erl|clj|lua)$/i;

export interface SlackCoverageRange {
  start: number;
  end: number;
  /** Uncovered instrumented lines in the range. */
  lines: number;
}

/** Coverage of one changed file's added lines. */
export interface SlackCoverageFileResult {
  path: string;
  /** Lines the PR adds. */
  added: number;
  /** Of those, lines the report instruments. */
  instrumented: number;
  covered: number;
  /** Runs of added lines with no covered line in them, largest first. */
  uncovered: SlackCoverageRange[];
  /** Branches on added lines, and lines where only some were taken. */
  branches?: { covered: number; total: number; partial: number[] };
  /** A changed source file the report doesn't name (no test loaded it, or it is excluded). */
  missing?: boolean;
  /** `coverage-summary.json` only: the whole file's line coverage, not just changed lines. */
  filePercent?: number;
}

/** What the run records and the summary line say. */
export interface SlackCoverageSummary {
  /** Where the report came from: `artifact coverage`, `coverage/lcov.info`. */
  source: string;
  format: SlackCoverageFormat;
  /** Instrumented changed lines covered / instrumented (whole-file lines for a summary report). */
  covered: number;
  instrumented: number;
  /** Rounded percent; absent with nothing instrumented. */
  percent?: number;
  branches?: { covered: number; total: number };
  /** Changed source files counted. */
  files: number;
  /** Changed source files the report doesn't name. */
  missing: number;
  /** Uncovered ranges across files. */
  uncoveredRanges: number;
  /** `minPercent`, when the percent is below it. */
  belowTarget?: number;
}

type ChangedFile = Pick<PullFile, "path" | "patch" | "status">;

/** Changed source files worth counting: not removed, tests, docs, generated or ignored. */
export function slackCoverageChangedFiles(
  files: readonly ChangedFile[],
  ignorePaths: readonly string[] = [],
): ChangedFile[] {
  const ignore = [...DEFAULT_REVIEW_IGNORE_GLOBS, ...ignorePaths];
  return files.filter(
    (file) =>
      file.status !== "removed" &&
      Boolean(file.patch) &&
      SOURCE_EXT.test(file.path) &&
      !/\.d\.ts$/i.test(file.path) &&
      !isSlackTestPath(file.path) &&
      !ignore.some((glob) => reviewPathMatchesGlob(file.path, glob)),
  );
}

function uncoveredRanges(added: number[], lines: Map<number, number>): SlackCoverageRange[] {
  const out: SlackCoverageRange[] = [];
  let open: { start: number; end: number; lines: number } | undefined;
  let prev = -1;
  const close = () => {
    if (open?.lines) out.push(open);
    open = undefined;
  };
  for (const line of added) {
    const hits = lines.get(line);
    // A gap in the added lines, or a covered line, ends a range.
    if (open && line !== prev + 1) close();
    prev = line;
    if (hits === undefined) continue; // not instrumented: blank, comment, type-only
    if (hits > 0) {
      close();
      continue;
    }
    if (!open) open = { start: line, end: line, lines: 0 };
    open.end = line;
    open.lines += 1;
  }
  close();
  return out.sort((a, b) => b.lines - a.lines || a.start - b.start);
}

/** Coverage of the PR's added lines, per changed source file. */
export function slackCoverageOfChanges(
  report: SlackCoverageReport,
  files: readonly ChangedFile[],
  opts: { ignorePaths?: readonly string[] } = {},
): SlackCoverageFileResult[] {
  const changed = slackCoverageChangedFiles(files, opts.ignorePaths);
  const added = slackAddedLines(changed);
  const mapped = mapSlackCoverageFiles(
    report,
    changed.map((file) => file.path),
  );
  const out: SlackCoverageFileResult[] = [];
  for (const file of changed) {
    const lines = [...(added.get(file.path) ?? [])].sort((a, b) => a - b);
    if (!lines.length) continue;
    const found = mapped.get(file.path);
    if (!found) {
      out.push({
        path: file.path,
        added: lines.length,
        instrumented: 0,
        covered: 0,
        uncovered: [],
        missing: true,
      });
      continue;
    }
    if (found.totals) {
      out.push({
        path: file.path,
        added: lines.length,
        instrumented: found.totals.total,
        covered: found.totals.covered,
        uncovered: [],
        ...(found.totals.total
          ? { filePercent: Math.round((found.totals.covered / found.totals.total) * 100) }
          : {}),
      });
      continue;
    }
    let instrumented = 0;
    let covered = 0;
    let branchCovered = 0;
    let branchTotal = 0;
    const partial: number[] = [];
    for (const line of lines) {
      const hits = found.lines.get(line);
      if (hits !== undefined) {
        instrumented += 1;
        if (hits > 0) covered += 1;
      }
      const branch = found.branches.get(line);
      if (branch?.total) {
        branchCovered += branch.covered;
        branchTotal += branch.total;
        if (branch.covered < branch.total) partial.push(line);
      }
    }
    out.push({
      path: file.path,
      added: lines.length,
      instrumented,
      covered,
      uncovered: uncoveredRanges(lines, found.lines),
      ...(branchTotal ? { branches: { covered: branchCovered, total: branchTotal, partial } } : {}),
    });
  }
  return out;
}

function percent(covered: number, total: number): number | undefined {
  return total ? Math.floor((covered / total) * 1000) / 10 : undefined;
}

function percentText(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

/** Totals for the run record and the summary line. */
export function summarizeSlackCoverage(
  results: readonly SlackCoverageFileResult[],
  opts: { source: string; format: SlackCoverageFormat; minPercent?: number },
): SlackCoverageSummary {
  const counted = results.filter((row) => !row.missing);
  const covered = counted.reduce((sum, row) => sum + row.covered, 0);
  const instrumented = counted.reduce((sum, row) => sum + row.instrumented, 0);
  const branchTotal = counted.reduce((sum, row) => sum + (row.branches?.total ?? 0), 0);
  const branchCovered = counted.reduce((sum, row) => sum + (row.branches?.covered ?? 0), 0);
  const pct = percent(covered, instrumented);
  return {
    source: opts.source,
    format: opts.format,
    covered,
    instrumented,
    ...(pct !== undefined ? { percent: pct } : {}),
    ...(branchTotal ? { branches: { covered: branchCovered, total: branchTotal } } : {}),
    files: counted.length,
    missing: results.length - counted.length,
    uncoveredRanges: counted.reduce((sum, row) => sum + row.uncovered.length, 0),
    ...(opts.minPercent && pct !== undefined && pct < opts.minPercent
      ? { belowTarget: opts.minPercent }
      : {}),
  };
}

/**
 * "Changed lines covered: 72% (36/50), branches 3/6. Below the team's 80% target." A summary-only
 * report says "Changed files covered" (whole-file lines). Empty when nothing was counted.
 */
export function formatSlackCoverageLine(summary: SlackCoverageSummary | undefined): string {
  if (!summary || (!summary.files && !summary.missing)) return "";
  const label =
    summary.format === "istanbul-summary" ? "Changed files covered" : "Changed lines covered";
  if (summary.percent === undefined) {
    return summary.missing && !summary.files
      ? `${label}: none of the changed files are in the coverage report`
      : `${label}: no changed line is instrumented in the coverage report`;
  }
  const branches = summary.branches
    ? `, branches ${summary.branches.covered}/${summary.branches.total}`
    : "";
  const below = summary.belowTarget ? `. Below the team's ${summary.belowTarget}% target` : "";
  return `${label}: ${percentText(summary.percent)} (${summary.covered}/${summary.instrumented})${branches}${below}`;
}

/** For the final Slack reply, under the risk line: "\n🧪 Changed lines covered: …", or "". */
export function formatSlackCoverageVar(summary: SlackCoverageSummary | undefined): string {
  const line = formatSlackCoverageLine(summary);
  return line ? `\n:test_tube: ${line}` : "";
}

function rangeText(range: SlackCoverageRange): string {
  return range.start === range.end ? String(range.start) : `${range.start}-${range.end}`;
}

function fileLine(row: SlackCoverageFileResult): string {
  if (row.missing) {
    return `- ${row.path}: not in the report (no test loaded it, or it is excluded from coverage)`;
  }
  if (row.filePercent !== undefined) {
    return `- ${row.path}: ${row.filePercent}% of the file's lines covered (the report has no per-line data)`;
  }
  const bits = [`${row.covered}/${row.instrumented} changed lines covered`];
  if (row.uncovered.length) {
    const shown = [...row.uncovered]
      .slice(0, SLACK_REVIEW_COVERAGE_RANGES_PER_FILE)
      .sort((a, b) => a.start - b.start)
      .map(rangeText);
    const more = row.uncovered.length - shown.length;
    bits.push(
      `not run by any test: lines ${shown.join(", ")}${more > 0 ? ` (+${more} more)` : ""}`,
    );
  }
  if (row.branches) {
    const partial = row.branches.partial.slice(0, SLACK_REVIEW_COVERAGE_RANGES_PER_FILE);
    bits.push(
      `branches ${row.branches.covered}/${row.branches.total}${partial.length ? `, not every branch taken at ${partial.join(", ")}` : ""}`,
    );
  }
  return `- ${row.path}: ${bits.join("; ")}`;
}

/**
 * The fenced "Coverage of changed lines" section: the summary, then one line per file with
 * uncovered ranges (most uncovered first), files missing from the report, and the fully covered
 * files on one line. Empty when no changed source file was counted.
 */
export function buildSlackReviewCoverage(
  results: readonly SlackCoverageFileResult[],
  summary: SlackCoverageSummary,
  opts: { maxChars?: number } = {},
): string {
  if (!results.length) return "";
  const max = opts.maxChars ?? SLACK_REVIEW_COVERAGE_CHARS;
  const gaps = results
    .filter(
      (row) =>
        !row.missing &&
        (row.uncovered.length || row.branches?.partial.length || row.filePercent !== undefined),
    )
    .sort(
      (a, b) =>
        b.uncovered.reduce((sum, r) => sum + r.lines, 0) -
          a.uncovered.reduce((sum, r) => sum + r.lines, 0) || a.path.localeCompare(b.path),
    );
  const missing = results.filter((row) => row.missing);
  const full = results.filter(
    (row) =>
      !row.missing &&
      row.filePercent === undefined &&
      !row.uncovered.length &&
      !row.branches?.partial.length &&
      row.instrumented > 0,
  );
  const lines = [
    `${formatSlackCoverageLine(summary)} (${summary.format} report, ${summary.source}).`,
    ...gaps.map(fileLine),
    ...missing.map(fileLine),
    ...(full.length
      ? [`Every instrumented changed line covered: ${full.map((row) => row.path).join(", ")}`]
      : []),
  ];
  let body = lines.join("\n");
  while (body.length > max && lines.length > 2) {
    lines.splice(lines.length - 1, 1);
    body = `${lines.join("\n")}\n…`;
  }
  if (body.length > max) body = `${body.slice(0, max - 1)}…`;
  return [
    "Coverage of changed lines, from the coverage report CI made for this head commit. Base `tests` findings on it: a range listed as not run is added code no test in CI executes. Don't raise a missing-test finding for lines shown covered, but a covered line can still lack a meaningful assertion. Lines not listed weren't instrumented (blank, comments, types).",
    wrapUntrusted({ kind: "tool-output", source: "coverage", text: body, maxBytes: max + 200 }),
  ].join("\n");
}

/**
 * Minor `tests` findings for the largest uncovered ranges of at least `minLines` lines, at most
 * `maxFindings`. Test files are never counted, so never flagged.
 */
export function slackCoverageFindings(
  results: readonly SlackCoverageFileResult[],
  settings: Pick<SlackReviewCoverage, "minLines" | "maxFindings">,
  source: string,
): SlackReviewComment[] {
  return results
    .flatMap((row) => row.uncovered.map((range) => ({ path: row.path, range })))
    .filter((row) => row.range.lines >= settings.minLines)
    .sort((a, b) => b.range.lines - a.range.lines || a.path.localeCompare(b.path))
    .slice(0, settings.maxFindings)
    .map(({ path, range }) => ({
      path,
      line: range.end,
      ...(range.end > range.start ? { startLine: range.start } : {}),
      severity: "minor" as const,
      confidence: "high" as const,
      category: "tests" as const,
      source: "coverage" as const,
      body: `${range.end > range.start ? `Lines ${range.start}-${range.end}` : `Line ${range.start}`} (${reviewPlural(range.lines, "changed line")}) aren't run by any test in CI, per the coverage report (${source}). Add a test that exercises this code.`,
    }));
}

/**
 * Add coverage findings to the model's, leaving out one where the model already raised a `tests`
 * finding on an overlapping range of the same file.
 */
export function mergeSlackCoverageFindings(
  comments: SlackReviewComment[],
  coverage: SlackReviewComment[],
): SlackReviewComment[] {
  if (!coverage.length) return comments;
  const overlaps = (a: SlackReviewComment, b: SlackReviewComment) =>
    a.path === b.path && (a.startLine ?? a.line) <= b.line && (b.startLine ?? b.line) <= a.line;
  const kept = coverage.filter(
    (row) => !comments.some((other) => other.category === "tests" && overlaps(row, other)),
  );
  return [...comments, ...kept];
}

/** Trace note: "Coverage: artifact coverage (lcov): changed lines covered 72% (36/50), 3 uncovered ranges". */
export function formatSlackCoverageNote(summary: SlackCoverageSummary): string {
  const line = formatSlackCoverageLine(summary) || "no changed source file to count";
  const extra = [
    summary.uncoveredRanges ? reviewPlural(summary.uncoveredRanges, "uncovered range") : "",
    summary.missing ? `${reviewPlural(summary.missing, "file")} not in the report` : "",
  ].filter(Boolean);
  return `Coverage: ${summary.source} (${summary.format}): ${line}${extra.length ? `; ${extra.join(", ")}` : ""}`;
}
