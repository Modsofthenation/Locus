/**
 * Docs drift (`docsDrift`): the public names a PR removes or renames (exports, routes, events,
 * schema fields and env keys from the cross-repo contract extractor, plus CLI flags, config keys
 * and `.env.example` keys read from removed lines here), a search pattern for each, which doc
 * lines that still mention an old name count (the PR doesn't update them), the "Docs that mention
 * changed names" section and one finding per mention. Pure: the search is in
 * `apps/server/src/slack/reviewDocsDrift.ts`.
 */
import { wrapUntrusted } from "../untrusted.js";
import type { PullFile } from "./repo.js";
import type { SlackReviewComment } from "./slackReviewResult.js";
import {
  slackReviewContractFile,
  slackReviewContractPattern,
  slackReviewContracts,
  slackReviewGenericName,
  type SlackReviewContractKind,
} from "./slackReviewCrossRepo.js";
import { reviewPathMatchesGlob } from "./slackReviewDiff.js";
import { slackAddedLines } from "./slackReviewLsp.js";
import type { SlackReviewDocsDrift, SlackReviewSeverity } from "./slackReviewerConfig.js";

export type SlackDocsDriftKind =
  "symbol" | "route" | "event" | "schema-field" | "env" | "config-key" | "cli-flag";

/** A public name the PR removes or renames, by the name the docs would use. */
export interface SlackDocsDriftName {
  kind: SlackDocsDriftKind;
  /** The old name: what stale docs still say. */
  name: string;
  /** A rename's new name. */
  newName?: string;
  /** File in this PR that changed it, and the line (head line of a rename, base line else). */
  path: string;
  line: number;
  change: "removed" | "renamed";
}

/** One doc line that still mentions an old name. */
export interface SlackDocsDriftMention {
  /** Index into the names searched for. */
  name: number;
  /** `owner/repo` for a mention in another linked repo; unset for the PR's own repo. */
  repo?: string;
  path: string;
  line: number;
  text: string;
}

/** A line a search found, before the doc and "already updated" filters. */
export interface SlackDocsDriftLine {
  repo?: string;
  path: string;
  line: number;
  text: string;
}

/** Characters of the fenced mentions (`buildSlackReviewDocsDrift`). */
export const SLACK_REVIEW_DOCS_DRIFT_MAX_CHARS = 3_000;
/** Mentions kept per name per doc file. */
const MAX_PER_NAME_FILE = 3;
/** A PR edit this close to a mention (in head lines) counts as updating it. */
const UPDATED_WITHIN = 2;
const TEXT_MAX = 160;

// ---------------------------------------------------------------------------------------------
// Doc files

/** A path matches one of `paths` and none of `ignore` (globs as `reviewPathMatchesGlob` reads them). */
export function slackDocsDriftIsDoc(
  path: string,
  settings: Pick<SlackReviewDocsDrift, "paths" | "ignore">,
): boolean {
  if (!settings.paths.some((glob) => reviewPathMatchesGlob(path, glob))) return false;
  return !settings.ignore.some((glob) => reviewPathMatchesGlob(path, glob));
}

/**
 * `git grep` pathspecs for the doc globs. A glob without `/` matches the file name anywhere, as
 * `reviewPathMatchesGlob` reads it, so it becomes `**\/<glob>`.
 */
export function slackDocsDriftPathspecs(settings: Pick<SlackReviewDocsDrift, "paths">): string[] {
  return settings.paths.map((glob) => `:(glob)${glob.includes("/") ? glob : `**/${glob}`}`);
}

// ---------------------------------------------------------------------------------------------
// Names from removed lines: CLI flags, config keys, `.env.example` keys

/** Flags every tool has, or too common to mean this one. Compared without the dashes. */
const COMMON_FLAGS = new Set([
  "help",
  "version",
  "verbose",
  "quiet",
  "silent",
  "debug",
  "force",
  "json",
  "yes",
  "all",
  "config",
  "output",
  "input",
  "port",
  "host",
  "name",
  "path",
  "file",
  "dir",
  "color",
  "no-color",
  "watch",
  "help-all",
  "save",
  "save-dev",
  "global",
  "dev",
  "prod",
  "production",
  "recursive",
  "list",
  "init",
  "test",
]);

/** A line that defines or reads a command-line flag (not one that passes a flag to another tool). */
const FLAG_CONTEXT =
  /(?:\.(?:option|requiredOption|addOption|add_argument|add_option|argument|includes|indexOf|startsWith|flag|arg|long)\s*\(|\b(?:new\s+Option|Option|Flag|Arg|click\.option|typer\.Option)\s*\(|\blong\s*[:=]|\bcase\s+["'`]--|[=!]==?\s*["'`]--|["'`]--[\w-]+["'`]\s*:)/;
const FLAG = /(?<![\w-])--([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?![\w-])/gi;

function flagNames(text: string): string[] {
  if (!FLAG_CONTEXT.test(text) || !/["'`]/.test(text)) return [];
  const out: string[] = [];
  for (const m of text.matchAll(FLAG)) {
    const bare = m[1]!.toLowerCase();
    if (bare.length < 3 || COMMON_FLAGS.has(bare)) continue;
    out.push(`--${m[1]!}`);
  }
  return out;
}

type FileSort = "env-file" | "config-file" | "code" | "other";

function fileSort(path: string): FileSort {
  const lower = path.toLowerCase();
  const base = lower.split("/").at(-1) ?? lower;
  if (/^\.?env\.(?:example|sample|template|dist|defaults?)$/.test(base)) return "env-file";
  if (/^\.env\.[\w-]+\.(?:example|sample|template)$/.test(base)) return "env-file";
  const configExt = /\.(?:json|ya?ml|toml|ini|properties)$/.test(base);
  if (configExt) {
    // Tool configs (tsconfig, package.json, lint, CI) aren't a product's settings.
    if (
      /^(?:package|package-lock|composer|tsconfig|jsconfig|renovate|turbo|lerna|nx|vercel)[\w.-]*$/.test(
        base,
      ) ||
      /^\.(?:eslintrc|prettierrc|babelrc|stylelintrc|markdownlint)/.test(base) ||
      /(?:^|\/)\.(?:github|gitlab|circleci|vscode|idea)\//.test(lower) ||
      /\.lock$/.test(base)
    ) {
      return "other";
    }
    if (
      /^(?:config|settings|defaults?|application|app|values)(?:[.-][\w-]+)?\.[a-z]+$/.test(base) ||
      /\.(?:example|sample|defaults?)\.[a-z]+$/.test(base) ||
      /(?:^|\/)(?:config|configs|settings)\//.test(lower)
    ) {
      return "config-file";
    }
    return "other";
  }
  return "code";
}

/** A config key distinctive enough to search docs for: `maxRetries`, `max_retries`, `log-level`. */
function distinctiveKey(name: string): boolean {
  if (name.length < 6 || name.length > 80) return false;
  if (!/[A-Z_.-]/.test(name.slice(1))) return false;
  return !slackReviewGenericName("config-key", name);
}

function configKeys(text: string): string[] {
  const m =
    /^\s*"([A-Za-z_][\w.-]*)"\s*:/.exec(text) ??
    /^\s*([A-Za-z_][\w.-]*)\s*:(?:\s|$)/.exec(text) ??
    /^\s*([A-Za-z_][\w.-]*)\s*=/.exec(text);
  return m && distinctiveKey(m[1]!) ? [m[1]!] : [];
}

function envFileKeys(text: string): string[] {
  const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/.exec(text);
  if (!m) return [];
  const name = m[1]!;
  if (name.length < 4 || slackReviewGenericName("config-key", name)) return [];
  return [name];
}

interface Extracted {
  kind: SlackDocsDriftKind;
  name: string;
  line: number;
}

function namesOn(sort: FileSort, text: string, line: number): Extracted[] {
  if (sort === "env-file") return envFileKeys(text).map((name) => ({ kind: "env", name, line }));
  if (sort === "config-file") {
    return configKeys(text).map((name) => ({ kind: "config-key", name, line }));
  }
  if (sort === "code") return flagNames(text).map((name) => ({ kind: "cli-flag", name, line }));
  return [];
}

interface Hunk {
  removed: Extracted[];
  added: Extracted[];
}

function hunks(path: string, patch: string): Hunk[] {
  const sort = fileSort(path);
  const out: Hunk[] = [];
  let current: Hunk | undefined;
  let oldN = 0;
  let newN = 0;
  for (const raw of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      oldN = Number(header[1]);
      newN = Number(header[2]);
      current = { removed: [], added: [] };
      out.push(current);
      continue;
    }
    if (!current || raw.startsWith("\\")) continue;
    const text = raw.slice(1);
    if (raw.startsWith("-")) current.removed.push(...namesOn(sort, text, oldN++));
    else if (raw.startsWith("+")) current.added.push(...namesOn(sort, text, newN++));
    else {
      oldN++;
      newN++;
    }
  }
  return out;
}

/** Characters two names share at the start and at the end. */
function likeness(a: string, b: string): number {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  return prefix + suffix;
}

/** The text of every added line in a non-doc file: a name still there was moved, not removed. */
function addedText(files: PullFile[], isDoc: (path: string) => boolean): string {
  const out: string[] = [];
  for (const file of files) {
    if (!file.patch || isDoc(file.path)) continue;
    for (const raw of file.patch.split("\n")) {
      if (raw.startsWith("+") && !raw.startsWith("+++")) out.push(raw.slice(1));
    }
  }
  return out.join("\n");
}

/** CLI flags, config keys and `.env.example` keys the PR removes or renames. */
function removedLineNames(
  files: PullFile[],
  isDoc: (path: string) => boolean,
): SlackDocsDriftName[] {
  const still = addedText(files, isDoc);
  const out: SlackDocsDriftName[] = [];
  for (const file of files) {
    if (!file.patch || isDoc(file.path) || !slackReviewContractFile(file.path)) continue;
    for (const hunk of hunks(file.path, file.patch)) {
      const removedKeys = new Set(hunk.removed.map((row) => `${row.kind}:${row.name}`));
      const addedKeys = new Set(hunk.added.map((row) => `${row.kind}:${row.name}`));
      const fresh = hunk.added.filter((row) => !removedKeys.has(`${row.kind}:${row.name}`));
      const used = new Set<Extracted>();
      const seen = new Set<string>();
      for (const old of hunk.removed) {
        const key = `${old.kind}:${old.name}`;
        if (seen.has(key) || addedKeys.has(key)) continue;
        seen.add(key);
        if (new RegExp(slackDocsDriftPattern({ kind: old.kind, name: old.name })).test(still))
          continue;
        let best: Extracted | undefined;
        let bestScore = 2;
        for (const neu of fresh) {
          if (neu.kind !== old.kind || used.has(neu)) continue;
          const score = likeness(old.name, neu.name) - (old.kind === "cli-flag" ? 2 : 0);
          if (score > bestScore) {
            best = neu;
            bestScore = score;
          }
        }
        if (best) {
          used.add(best);
          out.push({
            kind: old.kind,
            name: old.name,
            newName: best.name,
            path: file.path,
            line: best.line,
            change: "renamed",
          });
        } else {
          out.push({
            kind: old.kind,
            name: old.name,
            path: file.path,
            line: old.line,
            change: "removed",
          });
        }
      }
    }
  }
  return out;
}

const KIND_FROM_CONTRACT: Record<SlackReviewContractKind, SlackDocsDriftKind> = {
  symbol: "symbol",
  route: "route",
  event: "event",
  "schema-field": "schema-field",
  "config-key": "env",
};

/**
 * The public names a PR removes or renames, removed first, then renamed, at most `max` (default
 * 10). Exports, routes, events, schema fields and env keys come from `slackReviewContracts` (a
 * changed signature keeps its name, so it isn't drift); CLI flags (on a line that defines or reads
 * one), config keys (in config and sample config files, distinctive ones only) and `.env.example`
 * keys come from removed lines here. A name the PR still writes on an added line is moved, not
 * removed. Changes in doc files, tests, fixtures, generated and vendored files don't count.
 */
export function slackDocsDriftNames(
  files: PullFile[],
  opts: { max?: number; isDoc?: (path: string) => boolean } = {},
): SlackDocsDriftName[] {
  const isDoc = opts.isDoc ?? (() => false);
  const code = files.filter((file) => !isDoc(file.path));
  const fromContracts: SlackDocsDriftName[] = slackReviewContracts(code, { max: 40 })
    .filter((row) => row.change !== "signature")
    .map((row) =>
      row.change === "renamed" && row.oldName
        ? {
            kind: KIND_FROM_CONTRACT[row.kind],
            name: row.oldName,
            newName: row.name,
            path: row.path,
            line: row.line,
            change: "renamed" as const,
          }
        : {
            kind: KIND_FROM_CONTRACT[row.kind],
            name: row.name,
            path: row.path,
            line: row.line,
            change: "removed" as const,
          },
    );
  const all = [...fromContracts, ...removedLineNames(code, isDoc)];
  const unique = new Map<string, SlackDocsDriftName>();
  for (const row of all) {
    if (!unique.has(row.name)) unique.set(row.name, row);
  }
  const rank = (row: SlackDocsDriftName) => (row.change === "removed" ? 0 : 1);
  return [...unique.values()]
    .map((row, i) => ({ row, i }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.i - b.i)
    .map(({ row }) => row)
    .slice(0, Math.max(0, opts.max ?? 10));
}

// ---------------------------------------------------------------------------------------------
// Search patterns

function escapeEre(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A `git grep -E` pattern (also a JavaScript RegExp) for a name in docs. Routes match as the
 * cross-repo search matches them (any value in a parameter, any mount prefix). A flag or a name
 * with a `-` also needs no `-` on either side, so `--retries` doesn't match `--retries-max`.
 */
export function slackDocsDriftPattern(row: Pick<SlackDocsDriftName, "kind" | "name">): string {
  if (row.kind === "route") {
    return slackReviewContractPattern({
      kind: "route",
      name: row.name,
      path: "",
      line: 0,
      change: "removed",
    });
  }
  const word = row.kind === "cli-flag" || row.name.includes("-") ? "A-Za-z0-9_$-" : "A-Za-z0-9_$";
  return `(^|[^${word}])${escapeEre(row.name)}([^${word}]|$)`;
}

// ---------------------------------------------------------------------------------------------
// Which mentions count

/** A doc line that names the old thing on purpose: a deprecation or migration note. */
const ON_PURPOSE =
  /\b(?:deprecated|deprecation|renamed|formerly|previously|no longer|was called|legacy|obsolete|removed in|migrat\w*)\b/i;

/**
 * Doc lines that still mention an old name and that the PR leaves as they were: each line found
 * must be in a doc file (`paths`, not `ignore`); in the PR's own repo, a doc file the PR changes
 * counts only when its patch is known and no added line is within 2 lines of the mention (the PR
 * updated it there). A line that also names the new name, or reads as a deprecation or migration
 * note, is left out. At most 3 per name per file and `maxMentions` in all, in name order.
 */
export function slackDocsDriftMentions(
  lines: SlackDocsDriftLine[],
  names: SlackDocsDriftName[],
  opts: {
    settings: Pick<SlackReviewDocsDrift, "paths" | "ignore" | "maxMentions">;
    /** The PR's files, for the "already updated" rule in its own repo. */
    files: PullFile[];
  },
): SlackDocsDriftMention[] {
  if (!names.length) return [];
  const matchers = names.map((row) => new RegExp(slackDocsDriftPattern(row)));
  const newMatchers = names.map((row) =>
    row.newName ? new RegExp(slackDocsDriftPattern({ kind: row.kind, name: row.newName })) : null,
  );
  const changed = new Map(opts.files.map((file) => [file.path, file]));
  const added = slackAddedLines(opts.files);
  const updated = (row: SlackDocsDriftLine): boolean => {
    if (row.repo) return false;
    const file = changed.get(row.path);
    if (!file) return false;
    if (file.status === "removed") return true;
    // A changed doc whose patch we don't have: can't tell, so don't report it.
    if (!file.patch) return true;
    const lines = added.get(row.path);
    if (!lines) return false;
    for (let n = row.line - UPDATED_WITHIN; n <= row.line + UPDATED_WITHIN; n++) {
      if (lines.has(n)) return true;
    }
    return false;
  };
  const found: SlackDocsDriftMention[] = [];
  const perFile = new Map<string, number>();
  const seen = new Set<string>();
  for (const row of lines) {
    if (!slackDocsDriftIsDoc(row.path, opts.settings)) continue;
    if (ON_PURPOSE.test(row.text) || updated(row)) continue;
    matchers.forEach((re, index) => {
      if (!re.test(row.text)) return;
      if (newMatchers[index]?.test(row.text)) return;
      const where = `${row.repo ?? ""}:${row.path}:${row.line}`;
      if (seen.has(`${index}@${where}`)) return;
      const fileKey = `${index}@${row.repo ?? ""}:${row.path}`;
      const n = perFile.get(fileKey) ?? 0;
      if (n >= MAX_PER_NAME_FILE) return;
      perFile.set(fileKey, n + 1);
      seen.add(`${index}@${where}`);
      found.push({
        name: index,
        ...(row.repo ? { repo: row.repo } : {}),
        path: row.path,
        line: row.line,
        text: row.text,
      });
    });
  }
  return found
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        a.row.name - b.row.name ||
        Number(Boolean(a.row.repo)) - Number(Boolean(b.row.repo)) ||
        a.i - b.i,
    )
    .map(({ row }) => row)
    .slice(0, Math.max(0, opts.settings.maxMentions));
}

// ---------------------------------------------------------------------------------------------
// Section, findings, notes

const KIND_LABEL: Record<SlackDocsDriftKind, string> = {
  symbol: "",
  route: "route ",
  event: "event ",
  "schema-field": "field ",
  env: "env var ",
  "config-key": "config key ",
  "cli-flag": "flag ",
};

function where(row: Pick<SlackDocsDriftMention, "repo" | "path" | "line">): string {
  return `${row.repo ? `${row.repo}:` : ""}${row.path}:${row.line}`;
}

function shortText(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ").replace(/`/g, "'");
  return trimmed.length > TEXT_MAX ? `${trimmed.slice(0, TEXT_MAX - 1)}…` : trimmed;
}

function nameHeading(row: SlackDocsDriftName): string {
  const label = KIND_LABEL[row.kind];
  return row.change === "renamed"
    ? `${label}\`${row.name}\` → \`${row.newName}\` (renamed in ${row.path}:${row.line})`
    : `${label}\`${row.name}\` (removed in ${row.path}:${row.line})`;
}

/**
 * The "Docs that mention changed names" section: each name, then the doc lines that still
 * mention it, fenced as untrusted data. Empty with no mentions.
 */
export function buildSlackReviewDocsDrift(
  mentions: SlackDocsDriftMention[],
  names: SlackDocsDriftName[],
  opts: { maxChars?: number } = {},
): string {
  const valid = mentions.filter((row) => names[row.name]);
  if (!valid.length) return "";
  const maxChars = opts.maxChars ?? SLACK_REVIEW_DOCS_DRIFT_MAX_CHARS;
  const lines: string[] = [];
  let used = 0;
  let shown = 0;
  outer: for (const index of [...new Set(valid.map((row) => row.name))]) {
    const heading = nameHeading(names[index]!);
    if (used + heading.length + 1 > maxChars) break;
    lines.push(heading);
    used += heading.length + 1;
    for (const row of valid.filter((mention) => mention.name === index)) {
      const line = `- ${where(row)} \`${shortText(row.text)}\``;
      if (used + line.length + 1 > maxChars) break outer;
      lines.push(line);
      used += line.length + 1;
      shown++;
    }
  }
  const left = valid.length - shown;
  if (left > 0) lines.push(`… ${left} more not shown`);
  return [
    "Docs that mention changed names: doc lines that still name something this PR removes or renames, found without a model. Each is already reported as a finding; don't repeat them. Use them to check the PR's own doc and migration changes are complete.",
    wrapUntrusted({
      kind: "tool-output",
      source: "docs-drift",
      text: lines.join("\n"),
      maxBytes: maxChars + 400,
    }),
  ].join("\n");
}

/**
 * One finding per mention, tagged `docs-drift`, on the doc line (`owner/repo:path` for a doc in
 * another linked repo, which goes in the review body). Category `style`: the code is fine, its
 * docs are stale.
 */
export function slackDocsDriftFindings(
  mentions: SlackDocsDriftMention[],
  names: SlackDocsDriftName[],
  severity: SlackReviewSeverity,
): SlackReviewComment[] {
  return mentions.flatMap((row) => {
    const name = names[row.name];
    if (!name) return [];
    const label = KIND_LABEL[name.kind];
    const change =
      name.change === "renamed"
        ? `which this PR renamed to \`${name.newName}\``
        : "which this PR removes";
    return [
      {
        path: row.repo ? `${row.repo}:${row.path}` : row.path,
        line: row.line,
        severity,
        confidence: "high" as const,
        category: "style" as const,
        source: "docs-drift" as const,
        body: `\`${where(row)}\` still documents ${label}\`${name.name}\`, ${change} (${name.path}:${name.line}). Update the doc${name.change === "renamed" ? ` to \`${name.newName}\`` : ""}.`,
      },
    ];
  });
}

/** For the run record. */
export interface SlackDocsDriftRecord {
  /** Removed or renamed names searched for. */
  names: number;
  /** Doc lines reported. */
  mentions: number;
  /** Other linked repos whose docs were searched (`linkedRepos`). */
  linkedRepos?: number;
}

/** The usage-line note: `docs drift: 3 stale mentions`. Empty with none. */
export function formatSlackDocsDriftNote(mentions: number): string {
  return mentions ? `docs drift: ${mentions} stale mention${mentions === 1 ? "" : "s"}` : "";
}
