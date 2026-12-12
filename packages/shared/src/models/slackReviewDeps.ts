/**
 * Dependency check (`dependencyCheck`): what a PR changes in manifests and lockfiles, which the
 * review diff leaves out. Packages added, removed, upgraded or downgraded, major bumps, new
 * install scripts and names close to popular packages, read from the forge patches with no model
 * call; plus the OSV request and response shapes for `dependencyAdvisories`. Pure: the lookup
 * itself is in `apps/server/src/slack/reviewDeps.ts`. Re-exported from `./slackReviewer.ts`.
 */
import { wrapUntrusted } from "../untrusted.js";
import type { PullFile } from "./repo.js";
import type { SlackReviewComment } from "./slackReviewResult.js";
import type { SlackReviewSeverity } from "./slackReviewerConfig.js";
import { parseHunks } from "./slackReviewDiff.js";
import type { SlackDependencyLicenseSummary } from "./slackReviewLicenses.js";

/** OSV ecosystem names. */
export type SlackDependencyEcosystem = "npm" | "PyPI" | "Go" | "crates.io" | "RubyGems";

export type SlackDependencyChangeKind = "added" | "removed" | "upgraded" | "downgraded";

export interface SlackDependencyChange {
  ecosystem: SlackDependencyEcosystem;
  name: string;
  kind: SlackDependencyChangeKind;
  /** Version (or spec, when `exact` is false) before the PR. */
  from?: string;
  /** Version (or spec) after the PR. */
  to?: string;
  /** `to` is a resolved version (lockfile or a pin), not a range. Only those go to OSV. */
  exact: boolean;
  /** Upgraded or downgraded across a major version (a minor one under 1.0). */
  major?: boolean;
  /** A popular package this new name is one or two edits away from. */
  typosquatOf?: string;
  /** The lockfile says the package runs an install script, and that line is new. */
  installScript?: boolean;
  /** The licence the lockfile gives for the new version (npm v7+ `package-lock.json`). */
  license?: string;
  /** Where the change shows: a manifest line when there is one, else the lockfile's. */
  path: string;
  line?: number;
}

/** A lifecycle script a manifest adds (`postinstall`, `prepare`, …). */
export interface SlackDependencyScript {
  path: string;
  line: number;
  script: string;
}

export interface SlackDependencyReport {
  /** Manifests and lockfiles the PR changes. */
  files: string[];
  changes: SlackDependencyChange[];
  scripts: SlackDependencyScript[];
}

/** A known vulnerability in a version this PR adds. */
export interface SlackDependencyAdvisory {
  ecosystem: SlackDependencyEcosystem;
  name: string;
  version: string;
  /** `GHSA-…`, `PYSEC-…`, `CVE-…`. */
  id: string;
  summary?: string;
  severity: SlackReviewSeverity;
  /** The first fixed version OSV lists, when it lists one. */
  fixed?: string;
  path: string;
  line?: number;
}

/** Changes listed in the model's context and the forge section. */
export const SLACK_DEPENDENCY_CHANGES_MAX = 60;
/** Versions sent to OSV per review. */
export const SLACK_DEPENDENCY_OSV_QUERIES_MAX = 50;
/** Advisories read in full (for severity and the fixed version) per review. */
export const SLACK_DEPENDENCY_OSV_DETAILS_MAX = 10;
/** Characters of the context section. */
export const SLACK_DEPENDENCY_CONTEXT_MAX = 5_000;

type FileKind =
  | "package.json"
  | "package-lock"
  | "yarn.lock"
  | "pnpm-lock"
  | "requirements"
  | "pyproject"
  | "toml-lock"
  | "go.mod"
  | "go.sum"
  | "Cargo.toml"
  | "Gemfile.lock";

const FILE_KINDS: Array<{ re: RegExp; kind: FileKind; ecosystem: SlackDependencyEcosystem }> = [
  { re: /(?:^|\/)package\.json$/, kind: "package.json", ecosystem: "npm" },
  { re: /(?:^|\/)(?:package-lock|npm-shrinkwrap)\.json$/, kind: "package-lock", ecosystem: "npm" },
  { re: /(?:^|\/)yarn\.lock$/, kind: "yarn.lock", ecosystem: "npm" },
  { re: /(?:^|\/)pnpm-lock\.ya?ml$/, kind: "pnpm-lock", ecosystem: "npm" },
  { re: /(?:^|\/)requirements[^/]*\.(?:txt|in)$/, kind: "requirements", ecosystem: "PyPI" },
  { re: /(?:^|\/)pyproject\.toml$/, kind: "pyproject", ecosystem: "PyPI" },
  { re: /(?:^|\/)poetry\.lock$/, kind: "toml-lock", ecosystem: "PyPI" },
  { re: /(?:^|\/)go\.mod$/, kind: "go.mod", ecosystem: "Go" },
  { re: /(?:^|\/)go\.sum$/, kind: "go.sum", ecosystem: "Go" },
  { re: /(?:^|\/)Cargo\.toml$/, kind: "Cargo.toml", ecosystem: "crates.io" },
  { re: /(?:^|\/)Cargo\.lock$/, kind: "toml-lock", ecosystem: "crates.io" },
  { re: /(?:^|\/)Gemfile\.lock$/, kind: "Gemfile.lock", ecosystem: "RubyGems" },
];

/** The manifest or lockfile kind of a path, or undefined. */
export function slackDependencyFileKind(
  path: string,
): { kind: FileKind; ecosystem: SlackDependencyEcosystem; lock: boolean } | undefined {
  const row = FILE_KINDS.find((item) => item.re.test(path));
  if (!row) return undefined;
  const lock = !["package.json", "requirements", "pyproject", "go.mod", "Cargo.toml"].includes(
    row.kind,
  );
  return { kind: row.kind, ecosystem: row.ecosystem, lock };
}

/** One package version seen on a removed (`-`) or added (`+`) line. */
interface Seen {
  name: string;
  version: string;
  side: "-" | "+";
  line?: number;
  exact: boolean;
  installScript?: boolean;
  /** A `"license"` line of the package's lockfile entry (added or unchanged). */
  license?: string;
}

/** A diff line with its side and new-file line number (added and context lines). */
interface Row {
  side: "-" | "+" | " ";
  text: string;
  line?: number;
}

function rows(patch: string): Row[] {
  const out: Row[] = [];
  for (const hunk of parseHunks(patch)) {
    let n = hunk.newStart;
    for (const raw of hunk.lines) {
      const side = raw[0] === "+" ? "+" : raw[0] === "-" ? "-" : " ";
      const text = raw.slice(1);
      if (side === "-") out.push({ side, text });
      else out.push({ side, text, line: n++ });
    }
  }
  return out;
}

const LIFECYCLE = new Set(["preinstall", "install", "postinstall", "prepare", "prepublish"]);
const NOT_PACKAGES = new Set(["version", "name", "node", "npm", "yarn", "pnpm", "python"]);
/** A version spec, not a script or a path. */
const NPM_SPEC = /^(?:[\^~<>=*]|\d|v\d|workspace:|npm:|latest$|next$|x$)/;
const EXACT = /^v?\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?$/;

function exactVersion(spec: string): boolean {
  return EXACT.test(spec.trim());
}

function parsePackageJson(
  list: Row[],
  seen: Seen[],
  scripts: Omit<SlackDependencyScript, "path">[],
) {
  // Track which object a line is in from the keys that open one, on any side.
  let section: "deps" | "scripts" | "other" | undefined;
  for (const row of list) {
    const open = /^\s*"([^"]+)"\s*:\s*\{\s*$/.exec(row.text);
    if (open) {
      const key = open[1]!;
      section = /dependencies$/i.test(key) ? "deps" : key === "scripts" ? "scripts" : "other";
      continue;
    }
    if (/^\s*\}/.test(row.text)) {
      section = undefined;
      continue;
    }
    const pair = /^\s*"([^"]+)"\s*:\s*"([^"]*)"\s*,?\s*$/.exec(row.text);
    if (!pair) continue;
    const [, key, value] = pair as unknown as [string, string, string];
    if (row.side === "+" && LIFECYCLE.has(key) && section !== "deps") {
      scripts.push({ line: row.line ?? 0, script: key });
      continue;
    }
    if (row.side === " ") continue;
    if (section === "scripts" || section === "other") continue;
    if (section === undefined && (NOT_PACKAGES.has(key) || !NPM_SPEC.test(value))) continue;
    if (!NPM_SPEC.test(value) && !/^(?:file:|link:|git|https?:)/.test(value)) continue;
    seen.push({
      name: key,
      version: value,
      side: row.side,
      ...(row.line ? { line: row.line } : {}),
      exact: exactVersion(value),
    });
  }
}

function parsePackageLock(list: Row[], seen: Seen[]) {
  let current: string | undefined;
  for (const row of list) {
    const key = /^\s*"((?:[^"]*\/)?node_modules\/((?:@[^/"]+\/)?[^/"]+))"\s*:\s*\{/.exec(row.text);
    if (key) {
      current = key[2];
      continue;
    }
    if (!current) continue;
    // Context lines only matter for the licence: a version bump often leaves it unchanged.
    if (row.side === " " && !/^\s*"license"\s*:/.test(row.text)) continue;
    const version = /^\s*"version"\s*:\s*"([^"]+)"/.exec(row.text);
    if (version && row.side !== " ") {
      seen.push({
        name: current,
        version: version[1]!,
        side: row.side,
        ...(row.line ? { line: row.line } : {}),
        exact: true,
      });
      continue;
    }
    if (row.side === "+" && /^\s*"hasInstallScript"\s*:\s*true/.test(row.text)) {
      seen.push({ name: current, version: "", side: "+", exact: true, installScript: true });
      continue;
    }
    const license = /^\s*"license"\s*:\s*"([^"]{1,200})"/.exec(row.text);
    if (license && row.side !== "-") {
      seen.push({ name: current, version: "", side: "+", exact: true, license: license[1]! });
    }
  }
}

/** `"@a/b@^1", @a/b@npm:^1:` → `@a/b`. */
function yarnName(header: string): string | undefined {
  const first = header.replace(/:\s*$/, "").split(",")[0]!.trim().replace(/^"|"$/g, "");
  const at = first.lastIndexOf("@");
  if (at <= 0) return undefined;
  const name = first.slice(0, at).replace(/@npm$/, "");
  return name.includes("@", 1) ? name.slice(0, name.indexOf("@", 1)) : name;
}

function parseYarnLock(list: Row[], seen: Seen[]) {
  let current: string | undefined;
  for (const row of list) {
    if (/^\S/.test(row.text) && row.text.trim().endsWith(":") && !row.text.startsWith("#")) {
      current = yarnName(row.text);
      continue;
    }
    if (!current || row.side === " ") continue;
    const version = /^\s{2}version:?\s+"?([^"\s]+)"?\s*$/.exec(row.text);
    if (version) {
      seen.push({
        name: current,
        version: version[1]!,
        side: row.side,
        ...(row.line ? { line: row.line } : {}),
        exact: true,
      });
    }
  }
}

function parsePnpmLock(list: Row[], seen: Seen[]) {
  for (const row of list) {
    if (row.side === " ") continue;
    // v6+: `  /name@1.2.3:` or `  name@1.2.3(peer@1):`; v5: `  /name/1.2.3:`.
    const at = /^ {2}'?\/?((?:@[^/@\s']+\/)?[^/@\s'(]+)@(\d[^:'\s(]*)/.exec(row.text);
    const slash = at
      ? undefined
      : /^ {2}'?\/((?:@[^/\s']+\/)?[^/\s']+)\/(\d[^:'\s(_]*)/.exec(row.text);
    const match = at ?? slash;
    if (!match) continue;
    seen.push({
      name: match[1]!,
      version: match[2]!,
      side: row.side,
      ...(row.line ? { line: row.line } : {}),
      exact: true,
    });
  }
}

function parseRequirements(list: Row[], seen: Seen[]) {
  for (const row of list) {
    if (row.side === " ") continue;
    const text = row.text.replace(/#.*$/, "").trim();
    if (!text || text.startsWith("-")) continue;
    const match =
      /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*((?:===?|>=|<=|~=|!=|>|<)\s*[^;\s,]+)?/.exec(
        text,
      );
    if (!match) continue;
    const spec = (match[2] ?? "").replace(/\s+/g, "");
    const pinned = /^===?(.+)$/.exec(spec);
    seen.push({
      name: match[1]!,
      version: pinned ? pinned[1]! : spec,
      side: row.side,
      ...(row.line ? { line: row.line } : {}),
      exact: Boolean(pinned && exactVersion(pinned[1]!)),
    });
  }
}

/** pyproject.toml and Cargo.toml: `[…dependencies]` tables and PEP 508 strings in lists. */
function parseTomlManifest(list: Row[], seen: Seen[], cargo: boolean) {
  let inDeps = false;
  let inList = false;
  for (const row of list) {
    const text = row.text.trim();
    const table = /^\[([^\]]+)\]$/.exec(text);
    if (table) {
      inDeps = /(?:^|\.)(?:dev-|build-)?dependencies$|\.dependencies$/.test(table[1]!);
      inList = false;
      continue;
    }
    if (!cargo && /^(?:dependencies|optional-dependencies|[\w-]+)\s*=\s*\[/.test(text)) {
      inList = /^dependencies\s*=\s*\[/.test(text) || inList;
    }
    if (row.side === " ") continue;
    if (inDeps) {
      const pair =
        /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/.exec(
          text,
        );
      if (pair && !NOT_PACKAGES.has(pair[1]!)) {
        const spec = (pair[2] ?? pair[3] ?? "").trim();
        seen.push({
          name: pair[1]!,
          version: spec,
          side: row.side,
          ...(row.line ? { line: row.line } : {}),
          // Cargo's "1.2.3" is a caret range; only "=1.2.3" pins.
          exact: cargo ? /^=\s*\d/.test(spec) : exactVersion(spec),
        });
        continue;
      }
    }
    if (!cargo) {
      const item =
        /^"([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*([<>=!~]=?[^";,]*)?[^"]*",?$/.exec(text);
      if (item && (inList || !inDeps)) {
        const spec = (item[2] ?? "").replace(/\s+/g, "");
        const pinned = /^==(.+)$/.exec(spec);
        seen.push({
          name: item[1]!,
          version: pinned ? pinned[1]! : spec,
          side: row.side,
          ...(row.line ? { line: row.line } : {}),
          exact: Boolean(pinned && exactVersion(pinned[1]!)),
        });
      }
    }
  }
}

/** poetry.lock and Cargo.lock: `[[package]]` tables with `name` and `version`. */
function parseTomlLock(list: Row[], seen: Seen[]) {
  let current: string | undefined;
  for (const row of list) {
    const text = row.text.trim();
    if (text === "[[package]]") {
      current = undefined;
      continue;
    }
    const name = /^name\s*=\s*"([^"]+)"/.exec(text);
    if (name) {
      current = name[1];
      continue;
    }
    if (!current || row.side === " ") continue;
    const version = /^version\s*=\s*"([^"]+)"/.exec(text);
    if (version) {
      seen.push({
        name: current,
        version: version[1]!,
        side: row.side,
        ...(row.line ? { line: row.line } : {}),
        exact: true,
      });
    }
  }
}

function parseGoMod(list: Row[], seen: Seen[]) {
  let inRequire = false;
  for (const row of list) {
    const text = row.text.replace(/\/\/.*$/, "").trim();
    if (/^require\s*\($/.test(text)) {
      inRequire = true;
      continue;
    }
    if (text === ")") {
      inRequire = false;
      continue;
    }
    if (row.side === " ") continue;
    const match = (inRequire ? /^(\S+)\s+(v\S+)$/ : /^require\s+(\S+)\s+(v\S+)$/).exec(text);
    if (!match) continue;
    seen.push({
      name: match[1]!,
      version: match[2]!,
      side: row.side,
      ...(row.line ? { line: row.line } : {}),
      exact: true,
    });
  }
}

function parseGoSum(list: Row[], seen: Seen[]) {
  for (const row of list) {
    if (row.side === " ") continue;
    const match = /^(\S+)\s+(v[^/\s]+)\s+h1:/.exec(row.text.trim());
    if (!match) continue;
    seen.push({
      name: match[1]!,
      version: match[2]!,
      side: row.side,
      ...(row.line ? { line: row.line } : {}),
      exact: true,
    });
  }
}

function parseGemfileLock(list: Row[], seen: Seen[]) {
  for (const row of list) {
    if (row.side === " ") continue;
    const match = /^ {4}([A-Za-z0-9][A-Za-z0-9._-]*) \(([^)]+)\)\s*$/.exec(row.text);
    if (!match) continue;
    seen.push({
      name: match[1]!,
      version: match[2]!.split("-")[0]!,
      side: row.side,
      ...(row.line ? { line: row.line } : {}),
      exact: exactVersion(match[2]!.split("-")[0]!),
    });
  }
}

function parseFile(
  kind: FileKind,
  patch: string,
): { seen: Seen[]; scripts: Omit<SlackDependencyScript, "path">[] } {
  const list = rows(patch);
  const seen: Seen[] = [];
  const scripts: Omit<SlackDependencyScript, "path">[] = [];
  switch (kind) {
    case "package.json":
      parsePackageJson(list, seen, scripts);
      break;
    case "package-lock":
      parsePackageLock(list, seen);
      break;
    case "yarn.lock":
      parseYarnLock(list, seen);
      break;
    case "pnpm-lock":
      parsePnpmLock(list, seen);
      break;
    case "requirements":
      parseRequirements(list, seen);
      break;
    case "pyproject":
      parseTomlManifest(list, seen, false);
      break;
    case "Cargo.toml":
      parseTomlManifest(list, seen, true);
      break;
    case "toml-lock":
      parseTomlLock(list, seen);
      break;
    case "go.mod":
      parseGoMod(list, seen);
      break;
    case "go.sum":
      parseGoSum(list, seen);
      break;
    case "Gemfile.lock":
      parseGemfileLock(list, seen);
      break;
  }
  return { seen, scripts };
}

/** Numeric parts of a version (`^1.2.3-rc` → [1, 2, 3]), or undefined when there are none. */
function versionParts(version: string): number[] | undefined {
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** -1, 0 or 1; 0 when either has no number. */
export function compareSlackVersions(a: string, b: string): number {
  const x = versionParts(a);
  const y = versionParts(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) {
    if (x[i]! !== y[i]!) return x[i]! < y[i]! ? -1 : 1;
  }
  return 0;
}

/** A major step: the first number changes, or under 1.0 the second. */
function majorStep(a: string, b: string): boolean {
  const x = versionParts(a);
  const y = versionParts(b);
  if (!x || !y) return false;
  if (x[0] !== y[0]) return true;
  return x[0] === 0 && x[1] !== y[1];
}

function highest(versions: string[]): string | undefined {
  return [...versions].sort(compareSlackVersions).at(-1);
}

/** Popular packages, for the typosquat check. Short and stable on purpose. */
const POPULAR: Record<"npm" | "PyPI", string[]> = {
  npm: [
    "react",
    "react-dom",
    "vue",
    "angular",
    "svelte",
    "next",
    "express",
    "lodash",
    "axios",
    "moment",
    "dayjs",
    "chalk",
    "commander",
    "yargs",
    "debug",
    "dotenv",
    "uuid",
    "webpack",
    "typescript",
    "eslint",
    "prettier",
    "jest",
    "mocha",
    "vitest",
    "babel-core",
    "rollup",
    "vite",
    "esbuild",
    "jquery",
    "underscore",
    "request",
    "async",
    "bluebird",
    "redux",
    "mongoose",
    "mysql",
    "mysql2",
    "sequelize",
    "socket.io",
    "body-parser",
    "cors",
    "helmet",
    "jsonwebtoken",
    "bcrypt",
    "bcryptjs",
    "passport",
    "nodemailer",
    "cross-env",
    "rimraf",
    "glob",
    "minimist",
    "semver",
    "colors",
    "inquirer",
    "ws",
    "node-fetch",
    "zod",
    "tslib",
    "electron",
    "puppeteer",
    "playwright",
    "classnames",
    "core-js",
    "rxjs",
    "graphql",
    "preact",
    "chai",
    "ora",
    "pino",
    "koa",
    "hapi",
    "nuxt",
    "remix",
    "astro",
  ],
  PyPI: [
    "requests",
    "numpy",
    "pandas",
    "django",
    "flask",
    "fastapi",
    "urllib3",
    "boto3",
    "botocore",
    "setuptools",
    "pip",
    "wheel",
    "six",
    "certifi",
    "idna",
    "pyyaml",
    "cryptography",
    "pytest",
    "sqlalchemy",
    "jinja2",
    "click",
    "pillow",
    "scipy",
    "matplotlib",
    "tensorflow",
    "torch",
    "scikit-learn",
    "beautifulsoup4",
    "selenium",
    "pydantic",
    "aiohttp",
    "httpx",
    "openai",
    "anthropic",
    "colorama",
    "python-dateutil",
    "pytz",
    "psycopg2",
    "redis",
    "celery",
  ],
};

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_v, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      // Transposition counts as one edit ("lodahs").
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cur[j] = Math.min(cur[j]!, (prev[j - 2] ?? 0) + 1);
      }
      best = Math.min(best, cur[j]!);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** A popular package `name` is one edit (two for longer names) away from, or undefined. */
export function slackTyposquatOf(
  ecosystem: SlackDependencyEcosystem,
  name: string,
): string | undefined {
  if (ecosystem !== "npm" && ecosystem !== "PyPI") return undefined;
  if (name.startsWith("@")) return undefined;
  const list = POPULAR[ecosystem];
  const lower =
    ecosystem === "PyPI" ? name.toLowerCase().replace(/[._]/g, "-") : name.toLowerCase();
  if (list.includes(lower)) return undefined;
  const max = lower.length <= 5 ? 1 : 2;
  // Popular packages close to each other (react / preact) aren't squats of one another.
  if (lower.length < 4) return undefined;
  for (const popular of list) {
    if (Math.min(popular.length, lower.length) < 4) continue;
    if (editDistance(lower, popular, max) <= max) return popular;
  }
  return undefined;
}

/**
 * Read the dependency changes from the PR's manifest and lockfile patches (which the review
 * diff leaves out). A package's change comes from its lockfile when the PR changes one, so the
 * versions are resolved ones; its line is the manifest's when the manifest changes too.
 */
export function analyzeSlackDependencyChanges(files: PullFile[]): SlackDependencyReport {
  const changed: string[] = [];
  const scripts: SlackDependencyScript[] = [];
  type Key = string;
  const byKey = new Map<
    Key,
    {
      ecosystem: SlackDependencyEcosystem;
      name: string;
      lock?: { before: Seen[]; after: Seen[]; path: string };
      manifest?: { before: Seen[]; after: Seen[]; path: string };
      installScript?: boolean;
      license?: string;
    }
  >();
  for (const file of files) {
    const kind = slackDependencyFileKind(file.path);
    if (!kind || !file.patch) continue;
    changed.push(file.path);
    const parsed = parseFile(kind.kind, file.patch);
    for (const row of parsed.scripts) scripts.push({ path: file.path, ...row });
    for (const seen of parsed.seen) {
      const norm =
        kind.ecosystem === "PyPI" ? seen.name.toLowerCase().replace(/[._]/g, "-") : seen.name;
      const key = `${kind.ecosystem}:${norm}`;
      const entry = byKey.get(key) ?? { ecosystem: kind.ecosystem, name: seen.name };
      byKey.set(key, entry);
      if (seen.installScript) {
        entry.installScript = true;
        continue;
      }
      if (seen.license !== undefined) {
        entry.license ??= seen.license;
        continue;
      }
      const slot = kind.lock ? "lock" : "manifest";
      const side = (entry[slot] ??= { before: [], after: [], path: file.path });
      (seen.side === "-" ? side.before : side.after).push(seen);
    }
  }
  const changes: SlackDependencyChange[] = [];
  for (const entry of byKey.values()) {
    const source =
      entry.lock && (entry.lock.before.length || entry.lock.after.length)
        ? entry.lock
        : entry.manifest;
    if (!source) continue;
    const beforeVersions = source.before.map((row) => row.version);
    const afterVersions = source.after.map((row) => row.version);
    const added = afterVersions.filter((v) => !beforeVersions.includes(v));
    const removed = beforeVersions.filter((v) => !afterVersions.includes(v));
    if (!added.length && !removed.length) continue;
    const from = highest(removed);
    const to = highest(added);
    let kind: SlackDependencyChangeKind;
    if (to && from) kind = compareSlackVersions(to, from) < 0 ? "downgraded" : "upgraded";
    else kind = to ? "added" : "removed";
    // Anchor on the manifest's added line when there is one: it is in the review diff.
    const anchor =
      entry.manifest?.after.find((row) => row.line) ??
      source.after.find((row) => row.line && row.version === to) ??
      source.after.find((row) => row.line);
    const exactTo = source.after.find((row) => row.version === to)?.exact ?? false;
    const typosquatOf =
      kind === "added" ? slackTyposquatOf(entry.ecosystem, entry.name) : undefined;
    changes.push({
      ecosystem: entry.ecosystem,
      name: entry.name,
      kind,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      exact: Boolean(to) && exactTo,
      ...(from && to && majorStep(from, to) ? { major: true } : {}),
      ...(typosquatOf ? { typosquatOf } : {}),
      ...(entry.installScript ? { installScript: true } : {}),
      ...(entry.license && to ? { license: entry.license } : {}),
      path: anchor
        ? entry.manifest?.after.includes(anchor)
          ? entry.manifest.path
          : source.path
        : source.path,
      ...(anchor?.line ? { line: anchor.line } : {}),
    });
  }
  const rank = (row: SlackDependencyChange) =>
    (row.typosquatOf ? 0 : 10) +
    (row.installScript ? 0 : 5) +
    (row.major ? 0 : 2) +
    (row.kind === "added" ? 0 : 1);
  changes.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return { files: changed, changes, scripts };
}

/** True when the report has anything to say. */
export function slackDependencyReportHasNews(report: SlackDependencyReport | undefined): boolean {
  return Boolean(report && (report.changes.length || report.scripts.length));
}

// ---------------------------------------------------------------------------------------------
// OSV

export interface SlackOsvQuery {
  package: { name: string; ecosystem: SlackDependencyEcosystem };
  version: string;
}

/** Added and upgraded or downgraded packages with a resolved version, for `POST /v1/querybatch`. */
export function slackDependencyOsvQueries(report: SlackDependencyReport): SlackOsvQuery[] {
  const out: SlackOsvQuery[] = [];
  for (const row of report.changes) {
    if (row.kind === "removed" || !row.to || !row.exact) continue;
    const version = row.ecosystem === "Go" ? row.to : row.to.replace(/^\s*=?\s*v?/, "");
    out.push({ package: { name: row.name, ecosystem: row.ecosystem }, version });
    if (out.length >= SLACK_DEPENDENCY_OSV_QUERIES_MAX) break;
  }
  return out;
}

/** Vulnerability ids per query, from a `querybatch` response (same order as the queries). */
export function parseSlackOsvBatch(raw: unknown, count: number): string[][] {
  const results =
    raw && typeof raw === "object" && Array.isArray((raw as { results?: unknown }).results)
      ? ((raw as { results: unknown[] }).results as unknown[])
      : [];
  const out: string[][] = [];
  for (let i = 0; i < count; i++) {
    const row = results[i] as { vulns?: Array<{ id?: unknown }> } | undefined;
    const ids = Array.isArray(row?.vulns)
      ? row.vulns.map((v) => (typeof v?.id === "string" ? v.id : "")).filter(Boolean)
      : [];
    out.push(ids);
  }
  return out;
}

/** Severity from an OSV advisory: the GitHub label, else a CVSS base score, else `major`. */
export function slackOsvSeverity(raw: unknown): SlackReviewSeverity {
  const value = (raw && typeof raw === "object" ? raw : {}) as {
    database_specific?: { severity?: unknown };
    severity?: Array<{ type?: unknown; score?: unknown }>;
  };
  const label = String(value.database_specific?.severity ?? "").toUpperCase();
  if (label === "CRITICAL") return "blocker";
  if (label === "HIGH") return "major";
  if (label === "MODERATE" || label === "MEDIUM") return "minor";
  if (label === "LOW") return "nit";
  for (const row of value.severity ?? []) {
    const score = Number(row?.score);
    if (Number.isFinite(score)) {
      return score >= 9 ? "blocker" : score >= 7 ? "major" : score >= 4 ? "minor" : "nit";
    }
  }
  return "major";
}

/** Summary and the first fixed version for `name` from an OSV advisory. */
export function slackOsvDetail(
  raw: unknown,
  name: string,
): { summary?: string; fixed?: string; severity: SlackReviewSeverity } {
  const value = (raw && typeof raw === "object" ? raw : {}) as {
    summary?: unknown;
    affected?: Array<{
      package?: { name?: unknown };
      ranges?: Array<{ events?: Array<{ fixed?: unknown }> }>;
    }>;
  };
  let fixed: string | undefined;
  for (const affected of value.affected ?? []) {
    if (affected?.package?.name !== name) continue;
    for (const range of affected.ranges ?? []) {
      for (const event of range?.events ?? []) {
        if (typeof event?.fixed === "string") fixed ??= event.fixed;
      }
    }
  }
  const summary = typeof value.summary === "string" ? value.summary.trim().slice(0, 200) : "";
  return {
    ...(summary ? { summary } : {}),
    ...(fixed ? { fixed } : {}),
    severity: slackOsvSeverity(raw),
  };
}

// ---------------------------------------------------------------------------------------------
// Output

function changeLabel(row: SlackDependencyChange): string {
  const ver =
    row.kind === "added"
      ? row.to
        ? ` ${row.to}`
        : ""
      : row.kind === "removed"
        ? row.from
          ? ` ${row.from}`
          : ""
        : ` ${row.from ?? "?"} → ${row.to ?? "?"}`;
  const flags = [
    row.major ? "major version" : "",
    row.installScript ? "runs an install script" : "",
    row.typosquatOf
      ? `name is close to the popular \`${row.typosquatOf}\`: check it is the intended package`
      : "",
  ].filter(Boolean);
  return `${row.kind} ${row.name}${ver} (${row.ecosystem}, ${row.path}${row.line ? `:${row.line}` : ""})${flags.length ? `: ${flags.join("; ")}` : ""}`;
}

function advisoryLabel(row: SlackDependencyAdvisory): string {
  return `${row.name} ${row.version}: ${row.id}${row.summary ? ` ${row.summary}` : ""}${row.fixed ? ` (fixed in ${row.fixed})` : ""}`;
}

/**
 * The context section for the model, fenced: package names and scripts come from the PR. Empty
 * when nothing changed.
 */
export function buildSlackDependencyContext(
  report: SlackDependencyReport | undefined,
  advisories: SlackDependencyAdvisory[] = [],
  note = "",
  /** More `- …` lines (the licence check's). */
  extra: string[] = [],
): string {
  if (!report || !slackDependencyReportHasNews(report)) return "";
  const lines = [
    ...report.changes.slice(0, SLACK_DEPENDENCY_CHANGES_MAX).map((row) => `- ${changeLabel(row)}`),
    ...(report.changes.length > SLACK_DEPENDENCY_CHANGES_MAX
      ? [`- … ${report.changes.length - SLACK_DEPENDENCY_CHANGES_MAX} more`]
      : []),
    ...report.scripts.map(
      (row) =>
        `- new \`${row.script}\` script in ${row.path}:${row.line}: it runs on every install`,
    ),
    ...advisories.map((row) => `- known vulnerability: ${advisoryLabel(row)}`),
    ...(note ? [`- ${note}`] : []),
    ...extra,
  ];
  return [
    `Dependency changes from the manifests and lockfiles (read without a model; lockfiles are not in the diff). Check the code uses new and upgraded packages correctly, that a major upgrade's breaking changes are handled, and that new install scripts are needed. Known vulnerabilities${extra.length ? " and licence issues" : ""} are already reported; don't repeat them.`,
    wrapUntrusted({
      kind: "pr-text",
      source: "dependencies",
      text: lines.join("\n"),
      maxBytes: SLACK_DEPENDENCY_CONTEXT_MAX,
    }),
  ].join("\n");
}

/** One finding per known vulnerability, tagged `dependency-check`. */
export function slackDependencyFindings(
  advisories: SlackDependencyAdvisory[],
): SlackReviewComment[] {
  return advisories.map((row) => ({
    path: row.path,
    line: row.line ?? 0,
    severity: row.severity,
    confidence: "high",
    category: "security",
    source: "dependency-check",
    body: `${row.name} ${row.version} has a known vulnerability, ${row.id}${row.summary ? `: ${row.summary}` : ""}. ${row.fixed ? `Upgrade to ${row.fixed} or later.` : "No fixed version is listed; consider another package or version."}`,
  }));
}

/** Counts for the run record. */
export interface SlackDependencySummary {
  added: number;
  removed: number;
  upgraded: number;
  downgraded: number;
  major: number;
  installScripts: number;
  typosquats: number;
  advisories: number;
  /** The OSV lookup ran (it is skipped with no resolved versions, or when it fails). */
  advisoriesChecked?: boolean;
  /** The licence check (`dependencyLicenses`), when it ran. */
  licenses?: SlackDependencyLicenseSummary;
}

export function summarizeSlackDependencies(
  report: SlackDependencyReport,
  advisories: SlackDependencyAdvisory[],
  advisoriesChecked: boolean,
): SlackDependencySummary {
  const count = (kind: SlackDependencyChangeKind) =>
    report.changes.filter((row) => row.kind === kind).length;
  return {
    added: count("added"),
    removed: count("removed"),
    upgraded: count("upgraded"),
    downgraded: count("downgraded"),
    major: report.changes.filter((row) => row.major).length,
    installScripts:
      report.scripts.length + report.changes.filter((row) => row.installScript).length,
    typosquats: report.changes.filter((row) => row.typosquatOf).length,
    advisories: advisories.length,
    ...(advisoriesChecked ? { advisoriesChecked } : {}),
  };
}

/** "deps: 2 added, 1 upgraded (1 major), 1 known vulnerability", or empty. */
export function formatSlackDependencyNote(summary: SlackDependencySummary | undefined): string {
  if (!summary) return "";
  const parts = [
    summary.added ? `${summary.added} added` : "",
    summary.upgraded
      ? `${summary.upgraded} upgraded${summary.major ? ` (${summary.major} major)` : ""}`
      : "",
    summary.downgraded ? `${summary.downgraded} downgraded` : "",
    summary.removed ? `${summary.removed} removed` : "",
    summary.installScripts
      ? `${summary.installScripts} install script${summary.installScripts === 1 ? "" : "s"}`
      : "",
    summary.typosquats
      ? `${summary.typosquats} name${summary.typosquats === 1 ? "" : "s"} close to a popular package`
      : "",
    summary.advisories
      ? `${summary.advisories} known vulnerabilit${summary.advisories === 1 ? "y" : "ies"}`
      : "",
    summary.licenses?.violations
      ? `${summary.licenses.violations} licence issue${summary.licenses.violations === 1 ? "" : "s"}`
      : "",
    summary.licenses?.unknown
      ? `${summary.licenses.unknown} licence${summary.licenses.unknown === 1 ? "" : "s"} unknown`
      : "",
  ].filter(Boolean);
  return parts.length ? `deps: ${parts.join(", ")}` : "";
}

/**
 * The forge review section: the changes worth a human look (new packages, major steps,
 * downgrades, install scripts, near-names, advisories), in a collapsed block on GitHub and GitLab.
 */
export function formatSlackDependencyForge(
  report: SlackDependencyReport | undefined,
  advisories: SlackDependencyAdvisory[],
  style: "details" | "plain",
): string {
  if (!report || !slackDependencyReportHasNews(report)) return "";
  const esc = (text: string) => text.replace(/[<>`]/g, "");
  const rows = report.changes.slice(0, 25).map((row) => `- ${esc(changeLabel(row))}`);
  if (report.changes.length > 25) rows.push(`- … ${report.changes.length - 25} more`);
  for (const row of report.scripts)
    rows.push(`- new ${esc(row.script)} script in ${esc(row.path)}:${row.line}`);
  for (const row of advisories) rows.push(`- known vulnerability: ${esc(advisoryLabel(row))}`);
  const title = `Dependency changes (${formatSlackDependencyNote(summarizeSlackDependencies(report, advisories, false)).replace(/^deps: /, "") || "none"})`;
  return style === "details"
    ? `<details>\n<summary>${title}</summary>\n\n${rows.join("\n")}\n\n</details>`
    : `**${title}**\n\n${rows.join("\n")}`;
}
