/**
 * Licence check (`dependencyLicenses`): the licence of each package a PR adds or upgrades, held
 * against a deny list (and an optional allow list) of SPDX ids and globs. Pure: the policy and
 * its parser, SPDX expression evaluation, the registry URLs and response shapes, findings and
 * context lines. The lookups themselves are in `apps/server/src/slack/reviewLicenses.ts`.
 * Exported from the package index.
 */
import type { SlackReviewComment } from "./slackReviewResult.js";
import type { SlackReviewSeverity } from "./slackReviewerConfig.js";
import type {
  SlackDependencyChange,
  SlackDependencyEcosystem,
  SlackDependencyReport,
} from "./slackReviewDeps.js";

const SEVERITIES: readonly SlackReviewSeverity[] = ["blocker", "major", "minor", "nit"];

/** `dependencyLicenses`: the licence policy for new and upgraded packages. */
export interface SlackReviewDependencyLicenses {
  /** Off by default: it sends package names to the public registries. Needs `dependencyCheck`. */
  enabled: boolean;
  /** SPDX ids or globs (`GPL-*`) that are never acceptable. Checked before `allow`. */
  deny: string[];
  /** When non-empty, only these SPDX ids or globs are acceptable; anything else is flagged. */
  allow: string[];
  /** Severity of a denied or not-allowed licence. Default `major`. */
  severity: SlackReviewSeverity;
  /** Severity of a package whose licence can't be read, or `off` to not report it. Default `minor`. */
  unknown: SlackReviewSeverity | "off";
  /** Registry lookups per review (1–100); lockfile licences don't count. Default 30. */
  maxLookups: number;
}

/**
 * Strong copyleft and source-available licences: what most companies shipping closed or SaaS code
 * have to clear first. LGPL, MPL and EPL (weak copyleft) are left out.
 */
export const SLACK_LICENSE_DENY_DEFAULT: readonly string[] = [
  "AGPL-*",
  "GPL-*",
  "SSPL-*",
  "BUSL-*",
  "CC-BY-NC-*",
];

export const SLACK_REVIEW_DEPENDENCY_LICENSES_DEFAULT: SlackReviewDependencyLicenses = {
  enabled: false,
  deny: [...SLACK_LICENSE_DENY_DEFAULT],
  allow: [],
  severity: "major",
  unknown: "minor",
  maxLookups: 30,
};

const GLOB_TEXT = /^[A-Za-z0-9.+:*?() -]{1,120}$/;

function globList(raw: unknown, max = 50): string[] {
  const list = typeof raw === "string" ? raw.split(/[,\n]/) : Array.isArray(raw) ? raw : [];
  const out: string[] = [];
  for (const row of list) {
    if (typeof row !== "string") continue;
    const text = row.trim().replace(/\s+/g, " ");
    if (!text || !GLOB_TEXT.test(text) || out.includes(text)) continue;
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

export function parseSlackReviewDependencyLicenses(raw: unknown): SlackReviewDependencyLicenses {
  const d = SLACK_REVIEW_DEPENDENCY_LICENSES_DEFAULT;
  if (raw === true) return { ...d, deny: [...d.deny], enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d, deny: [...d.deny] };
  const value = raw as Record<string, unknown>;
  const severity = typeof value.severity === "string" ? value.severity.trim().toLowerCase() : "";
  const unknown = typeof value.unknown === "string" ? value.unknown.trim().toLowerCase() : "";
  const lookups =
    typeof value.maxLookups === "number" ? value.maxLookups : Number(value.maxLookups);
  return {
    enabled: value.enabled === true,
    deny: value.deny === undefined ? [...d.deny] : globList(value.deny),
    allow: globList(value.allow),
    severity: (SEVERITIES as readonly string[]).includes(severity)
      ? (severity as SlackReviewSeverity)
      : d.severity,
    unknown:
      unknown === "off" || (SEVERITIES as readonly string[]).includes(unknown)
        ? (unknown as SlackReviewSeverity | "off")
        : d.unknown,
    maxLookups: Number.isFinite(lookups)
      ? Math.min(100, Math.max(1, Math.round(lookups)))
      : d.maxLookups,
  };
}

// ---------------------------------------------------------------------------------------------
// .locus/review.yml

/** What `.locus/review.yml` may say about licences: lists only, and only to narrow. */
export interface SlackRepoLicensePolicy {
  deny: string[];
  allow: string[];
  /** Keys under `dependencyLicenses` it may not set (`enabled`, `severity`, …). */
  ignoredKeys: string[];
}

export function parseSlackRepoLicensePolicy(raw: unknown): SlackRepoLicensePolicy | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  return {
    deny: globList(value.deny),
    allow: globList(value.allow),
    ignoredKeys: Object.keys(value)
      .filter((key) => key !== "deny" && key !== "allow")
      .map((key) => `dependencyLicenses.${key}`),
  };
}

/**
 * The reviewer's policy narrowed by the repo's: its `deny` is added; its `allow` becomes the
 * allow list when the reviewer has none, else the two are intersected (entries of each that an
 * entry of the other matches). Never widens: nothing the reviewer flags stops being flagged.
 */
export function narrowSlackLicensePolicy(
  policy: SlackReviewDependencyLicenses,
  repo: Pick<SlackRepoLicensePolicy, "deny" | "allow">,
): { policy: SlackReviewDependencyLicenses; changed: string[] } {
  const changed: string[] = [];
  const deny = [...policy.deny];
  for (const row of repo.deny) {
    if (!deny.some((item) => item.toLowerCase() === row.toLowerCase())) deny.push(row);
  }
  if (deny.length > policy.deny.length) {
    changed.push(`licence deny +${deny.length - policy.deny.length}`);
  }
  let allow = [...policy.allow];
  if (repo.allow.length) {
    if (!allow.length) allow = [...repo.allow];
    else {
      const both = [
        ...allow.filter((row) => repo.allow.some((glob) => slackLicenseGlobMatch(glob, row))),
        ...repo.allow.filter((row) => allow.some((glob) => slackLicenseGlobMatch(glob, row))),
      ];
      allow = [...new Set(both)];
      // An empty intersection still has to flag everything, not allow everything.
      if (!allow.length) allow = ["NONE-ALLOWED"];
    }
    changed.push(`licence allow ${allow.length}`);
  }
  return { policy: { ...policy, deny, allow }, changed };
}

// ---------------------------------------------------------------------------------------------
// SPDX

export type SlackSpdxNode =
  | { type: "license"; id: string; exception?: string }
  | { type: "and" | "or"; items: SlackSpdxNode[] };

/** Whole-string spellings registries use instead of an SPDX id. */
const TEXT_ALIASES: Record<string, string> = {
  "mit license": "MIT",
  "the mit license": "MIT",
  "mit/x11": "MIT",
  "apache 2": "Apache-2.0",
  "apache 2.0": "Apache-2.0",
  "apache license 2.0": "Apache-2.0",
  "apache license, version 2.0": "Apache-2.0",
  "apache license version 2.0": "Apache-2.0",
  "apache software license": "Apache-2.0",
  "asl 2.0": "Apache-2.0",
  "isc license": "ISC",
  "bsd license": "BSD",
  "mozilla public license 2.0": "MPL-2.0",
  "mpl 2.0": "MPL-2.0",
  "python software foundation license": "PSF-2.0",
  "public domain": "LicenseRef-Public-Domain",
};

/** Single-token spellings (legacy npm ids, PyPI shorthand). */
const ID_ALIASES: Record<string, string> = {
  gpl: "GPL-1.0-or-later",
  gplv2: "GPL-2.0-only",
  "gpl-2": "GPL-2.0-only",
  gplv3: "GPL-3.0-only",
  "gpl-3": "GPL-3.0-only",
  lgpl: "LGPL-2.0-or-later",
  lgplv2: "LGPL-2.0-only",
  "lgplv2.1": "LGPL-2.1-only",
  lgplv3: "LGPL-3.0-only",
  agpl: "AGPL-3.0-or-later",
  agplv3: "AGPL-3.0-only",
  apache2: "Apache-2.0",
  "apache-2": "Apache-2.0",
  mpl2: "MPL-2.0",
};

/** Texts that say nothing about the licence. */
const NO_LICENSE = /^(?:unknown|noassertion|none|n\/a|other|custom|see license|license)$/i;

/**
 * The SPDX expression a registry or lockfile licence text stands for, or undefined when it says
 * nothing usable (`UNKNOWN`, `SEE LICENSE IN LICENSE.md`, a full licence text).
 */
export function normalizeSlackLicense(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text || text.length > 120 || /\n/.test(raw.trim())) return undefined;
  if (NO_LICENSE.test(text) || /^see licen[cs]e in\b/i.test(text)) return undefined;
  return TEXT_ALIASES[text.toLowerCase()] ?? text;
}

function tokens(text: string): string[] | undefined {
  const out: string[] = [];
  const re = /\s*(\(|\)|\/|[A-Za-z0-9.+:_-]+)\s*/y;
  let at = 0;
  while (at < text.length) {
    re.lastIndex = at;
    const m = re.exec(text);
    if (!m) return undefined;
    out.push(m[1]!);
    at = re.lastIndex;
  }
  return out;
}

function canonicalId(id: string): string {
  const alias = ID_ALIASES[id.toLowerCase()];
  if (alias) return alias;
  // `GPL-2.0+` is the deprecated spelling of `GPL-2.0-or-later`.
  if (id.endsWith("+") && id.length > 1) return `${id.slice(0, -1)}-or-later`;
  return id;
}

/**
 * Parse an SPDX expression (`MIT`, `MIT OR Apache-2.0`, `(A AND B) OR C`, `GPL-2.0 WITH
 * Classpath-exception-2.0`). Operators in any case; `/` is read as `OR` (old crates.io
 * spelling). Undefined when it doesn't parse.
 */
export function parseSlackSpdx(expression: string): SlackSpdxNode | undefined {
  const list = tokens(expression.trim());
  if (!list?.length) return undefined;
  let i = 0;
  const peek = () => list[i];
  const op = (word: string) => peek()?.toUpperCase() === word;
  const isId = (tok: string | undefined) =>
    tok !== undefined &&
    tok !== "(" &&
    tok !== ")" &&
    tok !== "/" &&
    !["AND", "OR", "WITH"].includes(tok.toUpperCase());
  const atom = (): SlackSpdxNode | undefined => {
    if (peek() === "(") {
      i++;
      const inner = or();
      if (!inner || peek() !== ")") return undefined;
      i++;
      return inner;
    }
    const tok = peek();
    if (!isId(tok)) return undefined;
    i++;
    const node: SlackSpdxNode = { type: "license", id: canonicalId(tok!) };
    if (op("WITH")) {
      i++;
      const exception = peek();
      if (!isId(exception)) return undefined;
      i++;
      node.exception = exception!;
    }
    return node;
  };
  const and = (): SlackSpdxNode | undefined => {
    const first = atom();
    if (!first) return undefined;
    const items = [first];
    while (op("AND")) {
      i++;
      const next = atom();
      if (!next) return undefined;
      items.push(next);
    }
    return items.length === 1 ? first : { type: "and", items };
  };
  const or = (): SlackSpdxNode | undefined => {
    const first = and();
    if (!first) return undefined;
    const items = [first];
    while (op("OR") || peek() === "/") {
      i++;
      const next = and();
      if (!next) return undefined;
      items.push(next);
    }
    return items.length === 1 ? first : { type: "or", items };
  };
  const tree = or();
  return tree && i === list.length ? tree : undefined;
}

/** SPDX text of a parsed expression, canonical ids, parenthesised where needed. */
export function formatSlackSpdx(node: SlackSpdxNode): string {
  if (node.type === "license")
    return node.exception ? `${node.id} WITH ${node.exception}` : node.id;
  const word = node.type === "and" ? " AND " : " OR ";
  return node.items
    .map((item) =>
      item.type !== "license" && item.type !== node.type
        ? `(${formatSlackSpdx(item)})`
        : formatSlackSpdx(item),
    )
    .join(word);
}

/** Case-insensitive, whole-string glob: `*` any run of characters, `?` one. */
export function slackLicenseGlobMatch(glob: string, text: string): boolean {
  const re = glob
    .trim()
    .split("")
    .map((ch) => (ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${re}$`, "i").test(text.trim());
}

export type SlackLicenseStatus = "ok" | "violation" | "unknown";

export interface SlackLicenseVerdict {
  status: SlackLicenseStatus;
  /** The expression as read (canonical SPDX text), when there was one. */
  expression?: string;
  /** Licences that make it a violation, with why: `GPL-3.0-only (denied: GPL-*)`. */
  offending?: string[];
}

type Leaf = { ok: boolean; why: string[] };

function leafVerdict(
  node: Extract<SlackSpdxNode, { type: "license" }>,
  policy: Pick<SlackReviewDependencyLicenses, "deny" | "allow">,
): Leaf {
  const full = formatSlackSpdx(node);
  const matches = (glob: string) =>
    slackLicenseGlobMatch(glob, node.id) || slackLicenseGlobMatch(glob, full);
  const denied = policy.deny.find(matches);
  if (denied) return { ok: false, why: [`${full} (denied: ${denied})`] };
  if (policy.allow.length && !policy.allow.some(matches)) {
    return { ok: false, why: [`${full} (not in the allow list)`] };
  }
  return { ok: true, why: [] };
}

function nodeVerdict(
  node: SlackSpdxNode,
  policy: Pick<SlackReviewDependencyLicenses, "deny" | "allow">,
): Leaf {
  if (node.type === "license") return leafVerdict(node, policy);
  const parts = node.items.map((item) => nodeVerdict(item, policy));
  const failing = parts.filter((part) => !part.ok).flatMap((part) => part.why);
  // OR: one acceptable alternative is enough. AND: every part has to be acceptable.
  const ok = node.type === "or" ? parts.some((part) => part.ok) : parts.every((part) => part.ok);
  return { ok, why: ok ? [] : [...new Set(failing)] };
}

/**
 * Hold a licence text against the policy. `OR` passes when any alternative does, `AND` only when
 * all do; a denied id fails whatever the allow list says. Text that says nothing usable, or that
 * doesn't parse as SPDX, is `unknown`.
 */
export function evaluateSlackLicense(
  raw: string | undefined,
  policy: Pick<SlackReviewDependencyLicenses, "deny" | "allow">,
): SlackLicenseVerdict {
  const text = normalizeSlackLicense(raw);
  if (!text) return { status: "unknown" };
  const tree = parseSlackSpdx(text);
  if (!tree) return { status: "unknown" };
  const expression = formatSlackSpdx(tree);
  const verdict = nodeVerdict(tree, policy);
  return verdict.ok
    ? { status: "ok", expression }
    : { status: "violation", expression, offending: verdict.why };
}

// ---------------------------------------------------------------------------------------------
// Registries

/** Registries asked for a licence. Go modules carry none in a registry: they aren't checked. */
export const SLACK_LICENSE_ECOSYSTEMS: readonly SlackDependencyEcosystem[] = [
  "npm",
  "PyPI",
  "crates.io",
  "RubyGems",
];

/** A package whose licence the check needs. */
export interface SlackLicenseTarget {
  ecosystem: SlackDependencyEcosystem;
  name: string;
  /** The resolved version, or undefined when the PR gives a range (the latest is read). */
  version?: string;
  /** From the lockfile (npm v7+ `package-lock.json`), when it has one: no lookup needed. */
  license?: string;
  path: string;
  line?: number;
}

function cleanVersion(row: SlackDependencyChange): string | undefined {
  if (!row.to || !row.exact) return undefined;
  const version = row.to.replace(/^\s*=?\s*v?/, "").trim();
  return /^[0-9A-Za-z.+_-]{1,64}$/.test(version) ? version : undefined;
}

/** Added, upgraded and downgraded packages in ecosystems with a licence registry. */
export function slackLicenseTargets(report: SlackDependencyReport): SlackLicenseTarget[] {
  const out: SlackLicenseTarget[] = [];
  const seen = new Set<string>();
  for (const row of report.changes) {
    if (row.kind === "removed" || !SLACK_LICENSE_ECOSYSTEMS.includes(row.ecosystem)) continue;
    const key = `${row.ecosystem}:${row.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const version = cleanVersion(row);
    out.push({
      ecosystem: row.ecosystem,
      name: row.name,
      ...(version ? { version } : {}),
      ...(row.license ? { license: row.license } : {}),
      path: row.path,
      ...(row.line ? { line: row.line } : {}),
    });
  }
  return out;
}

const REGISTRY_NAME = /^(?:@[a-z0-9._~-]+\/)?[A-Za-z0-9._~-]{1,214}$/;

/** The registry metadata URL for a package (a version, else its latest), or undefined. */
export function slackLicenseRegistryUrl(target: SlackLicenseTarget): string | undefined {
  if (!REGISTRY_NAME.test(target.name)) return undefined;
  const v = target.version ? encodeURIComponent(target.version) : undefined;
  switch (target.ecosystem) {
    case "npm": {
      const name = target.name.startsWith("@")
        ? `@${encodeURIComponent(target.name.slice(1))}`
        : encodeURIComponent(target.name);
      return `https://registry.npmjs.org/${name}/${v ?? "latest"}`;
    }
    case "PyPI":
      return `https://pypi.org/pypi/${encodeURIComponent(target.name)}/${v ? `${v}/` : ""}json`;
    case "crates.io":
      return `https://crates.io/api/v1/crates/${encodeURIComponent(target.name)}${v ? `/${v}` : ""}`;
    case "RubyGems":
      return v
        ? `https://rubygems.org/api/v2/rubygems/${encodeURIComponent(target.name)}/versions/${v}.json`
        : `https://rubygems.org/api/v1/gems/${encodeURIComponent(target.name)}.json`;
    default:
      return undefined;
  }
}

/** PyPI trove classifiers → SPDX, for packages that set no expression. */
const PYPI_CLASSIFIERS: Record<string, string> = {
  "MIT License": "MIT",
  "Apache Software License": "Apache-2.0",
  "BSD License": "BSD",
  "ISC License (ISCL)": "ISC",
  "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
  "Python Software Foundation License": "PSF-2.0",
  "GNU General Public License (GPL)": "GPL-1.0-or-later",
  "GNU General Public License v2 (GPLv2)": "GPL-2.0-only",
  "GNU General Public License v2 or later (GPLv2+)": "GPL-2.0-or-later",
  "GNU General Public License v3 (GPLv3)": "GPL-3.0-only",
  "GNU General Public License v3 or later (GPLv3+)": "GPL-3.0-or-later",
  "GNU Lesser General Public License v2 (LGPLv2)": "LGPL-2.0-only",
  "GNU Lesser General Public License v2 or later (LGPLv2+)": "LGPL-2.0-or-later",
  "GNU Lesser General Public License v3 (LGPLv3)": "LGPL-3.0-only",
  "GNU Lesser General Public License v3 or later (LGPLv3+)": "LGPL-3.0-or-later",
  "GNU Affero General Public License v3": "AGPL-3.0-only",
  "GNU Affero General Public License v3 or later (AGPLv3+)": "AGPL-3.0-or-later",
  "The Unlicense (Unlicense)": "Unlicense",
  "Eclipse Public License 2.0 (EPL-2.0)": "EPL-2.0",
  "Boost Software License 1.0 (BSL-1.0)": "BSL-1.0",
  "zlib/libpng License": "Zlib",
};

function licenseName(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (value && typeof value === "object" && typeof (value as { type?: unknown }).type === "string")
    return ((value as { type: string }).type || "").trim() || undefined;
  return undefined;
}

/** Several licences listed side by side mean a choice: `A OR B`. */
function anyOf(list: unknown): string | undefined {
  if (!Array.isArray(list)) return undefined;
  const names = list.map(licenseName).filter((row): row is string => Boolean(row));
  if (!names.length) return undefined;
  return names.length === 1 ? names[0] : names.map((row) => `(${row})`).join(" OR ");
}

/** The licence text a registry response gives, or undefined when it gives none. */
export function slackLicenseFromRegistry(
  ecosystem: SlackDependencyEcosystem,
  raw: unknown,
): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  switch (ecosystem) {
    case "npm":
      return licenseName(value.license) ?? anyOf(value.licenses);
    case "PyPI": {
      const info = (value.info ?? {}) as Record<string, unknown>;
      const expression = licenseName(info.license_expression);
      if (expression) return expression;
      const classifiers = Array.isArray(info.classifiers)
        ? (info.classifiers as unknown[])
            .filter((row): row is string => typeof row === "string")
            .filter((row) => row.startsWith("License :: "))
            .map((row) => PYPI_CLASSIFIERS[row.split(" :: ").pop() ?? ""])
            .filter((row): row is string => Boolean(row))
        : [];
      if (classifiers.length) return anyOf([...new Set(classifiers)]);
      // The free-text field holds anything from "MIT" to a whole licence: only short text counts.
      return normalizeSlackLicense(info.license);
    }
    case "crates.io": {
      const version = value.version as { license?: unknown } | undefined;
      const versions = Array.isArray(value.versions)
        ? (value.versions as Array<{ license?: unknown }>)
        : [];
      return licenseName(version?.license) ?? licenseName(versions[0]?.license);
    }
    case "RubyGems":
      return anyOf(value.licenses) ?? licenseName(value.license);
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Results and output

/** One package's licence, read and judged. */
export interface SlackDependencyLicense {
  ecosystem: SlackDependencyEcosystem;
  name: string;
  version?: string;
  /** The licence text as the lockfile or registry gave it. */
  license?: string;
  source: "lockfile" | "registry";
  status: SlackLicenseStatus;
  expression?: string;
  offending?: string[];
  path: string;
  line?: number;
}

/** Judge a target's licence text against the policy. */
export function judgeSlackLicense(
  target: SlackLicenseTarget,
  license: string | undefined,
  source: SlackDependencyLicense["source"],
  policy: Pick<SlackReviewDependencyLicenses, "deny" | "allow">,
): SlackDependencyLicense {
  const verdict = evaluateSlackLicense(license, policy);
  return {
    ecosystem: target.ecosystem,
    name: target.name,
    ...(target.version ? { version: target.version } : {}),
    ...(license ? { license } : {}),
    source,
    status: verdict.status,
    ...(verdict.expression ? { expression: verdict.expression } : {}),
    ...(verdict.offending ? { offending: verdict.offending } : {}),
    path: target.path,
    ...(target.line ? { line: target.line } : {}),
  };
}

/** The ones worth reporting under the policy (violations, and unknowns unless `unknown: off`). */
export function slackLicenseIssues(
  results: SlackDependencyLicense[],
  policy: Pick<SlackReviewDependencyLicenses, "unknown">,
): SlackDependencyLicense[] {
  return results.filter(
    (row) => row.status === "violation" || (row.status === "unknown" && policy.unknown !== "off"),
  );
}

function label(row: SlackDependencyLicense): string {
  return `${row.name}${row.version ? ` ${row.version}` : ""}`;
}

/** One finding per licence issue, tagged `dependency-check`, on the package's line. */
export function slackLicenseFindings(
  results: SlackDependencyLicense[],
  policy: Pick<SlackReviewDependencyLicenses, "severity" | "unknown">,
): SlackReviewComment[] {
  return slackLicenseIssues(results, policy).map((row) => ({
    path: row.path,
    line: row.line ?? 0,
    severity:
      row.status === "violation" ? policy.severity : (policy.unknown as SlackReviewSeverity),
    confidence: "high",
    category: "security",
    source: "dependency-check",
    body:
      row.status === "violation"
        ? `${label(row)} is licensed ${row.expression ?? row.license}, which the licence policy doesn't accept: ${(row.offending ?? []).join("; ")}. Check the licence is acceptable for this project, or use another package.`
        : `Licence unknown for ${label(row)}: ${row.license ? `"${row.license.slice(0, 80)}" isn't an SPDX licence` : `the ${row.source === "lockfile" ? "lockfile" : "registry"} lists none`}. Check its licence before depending on it.`,
  }));
}

/** Lines for the "Dependency changes" context section. */
export function slackLicenseContextLines(
  results: SlackDependencyLicense[],
  policy: Pick<SlackReviewDependencyLicenses, "unknown">,
  note = "",
): string[] {
  const lines = slackLicenseIssues(results, policy).map((row) =>
    row.status === "violation"
      ? `- licence: ${label(row)} is ${row.expression ?? row.license}: ${(row.offending ?? []).join("; ")}`
      : `- licence unknown: ${label(row)}${row.license ? ` ("${row.license.slice(0, 80)}")` : ""}`,
  );
  return note ? [...lines, `- ${note}`] : lines;
}

/** For the run record. */
export interface SlackDependencyLicenseSummary {
  checked: number;
  violations: number;
  unknown: number;
  /** The reported ones, at most 20. */
  issues: Array<{
    ecosystem: SlackDependencyEcosystem;
    name: string;
    version?: string;
    license?: string;
    status: Exclude<SlackLicenseStatus, "ok">;
  }>;
}

export function summarizeSlackLicenses(
  results: SlackDependencyLicense[],
  policy: Pick<SlackReviewDependencyLicenses, "unknown">,
): SlackDependencyLicenseSummary {
  const issues = slackLicenseIssues(results, policy);
  return {
    checked: results.length,
    violations: issues.filter((row) => row.status === "violation").length,
    unknown: issues.filter((row) => row.status === "unknown").length,
    issues: issues.slice(0, 20).map((row) => ({
      ecosystem: row.ecosystem,
      name: row.name,
      ...(row.version ? { version: row.version } : {}),
      ...(row.license ? { license: row.license.slice(0, 120) } : {}),
      status: row.status as Exclude<SlackLicenseStatus, "ok">,
    })),
  };
}
