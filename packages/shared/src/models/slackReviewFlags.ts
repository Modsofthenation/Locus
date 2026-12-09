/**
 * Feature-flag context (`flagContext`): which flag checks a diff adds or removes, which changed
 * lines sit inside one, which risky areas change with no flag around them, and (with a
 * LaunchDarkly or Unleash account) how far each flag is rolled out. Pure: the server reads the
 * rollout and passes the parsed bodies in. The section tells the model how much production
 * traffic the change really reaches, for the risk line.
 */
import { wrapUntrusted } from "../untrusted.js";
import { reviewPathMatchesGlob } from "./slackReviewDiff.js";
import { reviewPlural } from "./slackReviewFormat.js";
import type { SlackReviewFlagContext, SlackReviewFlagProvider } from "./slackReviewerConfig.js";
import { isSlackTestPath } from "./slackReviewTools.js";

/** Most characters of the "Feature flags" section. */
export const SLACK_REVIEW_FLAGS_CHARS = 2_500;
/** Most distinct flags whose rollout is read per review. */
export const SLACK_REVIEW_FLAGS_LOOKUPS = 8;
/** Most rows of each kind kept. */
const ROWS_MAX = 20;

/**
 * Function, hook and method names that check a flag: LaunchDarkly (`variation`, `boolVariation`,
 * `useFlags`), Unleash (`isEnabled`), PostHog (`isFeatureEnabled`, `useFeatureFlagEnabled`),
 * Statsig (`useGate`, `checkGate`), GrowthBook (`isOn`, `useFeatureIsOn`), OpenFeature
 * (`getBooleanValue`, `useBooleanFlagValue`), and the snake-case forms Python SDKs use.
 */
export const SLACK_REVIEW_FLAG_HELPERS = [
  "useFlag",
  "useFeatureFlag",
  "useFeatureFlagEnabled",
  "useFeatureIsOn",
  "useGate",
  "checkGate",
  "isEnabled",
  "isFeatureEnabled",
  "featureFlag",
  "featureEnabled",
  "variation",
  "boolVariation",
  "isOn",
  "getBooleanValue",
  "useBooleanFlagValue",
  "is_enabled",
  "is_feature_enabled",
  "feature_enabled",
  "flag_enabled",
  "bool_variation",
] as const;

export type SlackFlagChange = "added" | "removed" | "context";

/** One flag check found in a diff line. */
export interface SlackFlagCheck {
  /** The flag key (a string literal, a `Flags.NEW_UI`-style constant or a `flags.x` property). */
  key: string;
  /** The helper that checks it (`useFlag`, `flags.`, …). */
  helper: string;
  file: string;
  /** Line in the new file (for a removed line, the new-file line it sat before). */
  line: number;
  change: SlackFlagChange;
}

/** Changed lines inside a flag check that was there already. */
export interface SlackFlagGuarded {
  key: string;
  file: string;
  /** First and last changed new-file line inside the check. */
  startLine: number;
  endLine: number;
}

export const SLACK_FLAG_RISK_AREAS = ["auth", "payments", "migration", "data deletion"] as const;
export type SlackFlagRiskArea = (typeof SLACK_FLAG_RISK_AREAS)[number];

/** A risky file the diff changes with no flag check in sight. */
export interface SlackFlagUnflagged {
  file: string;
  area: SlackFlagRiskArea;
}

export interface SlackFlagScan {
  added: SlackFlagCheck[];
  removed: SlackFlagCheck[];
  guarded: SlackFlagGuarded[];
  unflagged: SlackFlagUnflagged[];
}

export const EMPTY_SLACK_FLAG_SCAN: SlackFlagScan = {
  added: [],
  removed: [],
  guarded: [],
  unflagged: [],
};

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const KEY_ARG = String.raw`(?:(['"\x60])([A-Za-z0-9][\w.:/-]{0,119})\2|([A-Z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*))`;

interface FlagMatcher {
  re: RegExp;
  helperOf: (match: RegExpExecArray) => string;
  keyOf: (match: RegExpExecArray) => string | undefined;
}

/** Regexes for the built-in helpers, `extra` ones and `flags.x` property reads. */
export function slackFlagMatchers(extra: readonly string[] = []): FlagMatcher[] {
  const names = [...new Set([...SLACK_REVIEW_FLAG_HELPERS, ...extra])].sort(
    (a, b) => b.length - a.length,
  );
  const alt = names.map(escapeRe).join("|");
  // helper( "key" … ), helper( ctx, "key" … ) is not a flag check: the key comes first in every
  // SDK listed, except OpenFeature, whose key is first too.
  const call = new RegExp(String.raw`(?<![\w$])(${alt})\s*(?:<[^>()]*>)?\s*\(\s*${KEY_ARG}`, "g");
  // flags.newCheckout / flags["new-checkout"] / featureFlags.x
  const prop = new RegExp(
    String.raw`(?<![\w$])((?:feature)?[fF]lags)(?:\?\.|\.)([A-Za-z_$][\w$]{1,79})(?![\w$]*\s*\()|(?<![\w$])((?:feature)?[fF]lags)\[\s*(['"])([^'"]{1,120})\4\s*\]`,
    "g",
  );
  return [
    {
      re: call,
      helperOf: (m) => m[1]!,
      keyOf: (m) => m[3] ?? m[4],
    },
    {
      re: prop,
      helperOf: (m) => `${m[1] ?? m[3]}.`,
      keyOf: (m) => m[2] ?? m[5],
    },
  ];
}

/** Flag checks in one line of code. */
export function slackFlagChecksInLine(
  text: string,
  matchers: readonly FlagMatcher[],
): Array<{ key: string; helper: string }> {
  const out: Array<{ key: string; helper: string }> = [];
  // Skip comments: a line that starts with a comment marker says nothing about behaviour.
  if (/^\s*(?:\/\/|#|\*|\/\*|--)/.test(text)) return out;
  for (const matcher of matchers) {
    matcher.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = matcher.re.exec(text))) {
      const key = matcher.keyOf(m);
      if (key && !out.some((row) => row.key === key))
        out.push({ key, helper: matcher.helperOf(m) });
      if (m[0].length === 0) matcher.re.lastIndex++;
    }
  }
  return out;
}

const RISK_PATHS: Array<[SlackFlagRiskArea, RegExp]> = [
  ["migration", /(?:^|\/)(?:migrations?|migrate|db\/migrate|alembic\/versions)\/|\.sql$/i],
  [
    "payments",
    /(?:^|[/_.-])(?:payments?|billing|invoices?|charges?|checkout|refunds?|subscriptions?|stripe|paypal|braintree|pricing)(?:[/_.-]|$)/i,
  ],
  [
    "auth",
    /(?:^|[/_.-])(?:auth|authn|authz|oauth|login|logout|session|sessions|passwords?|permissions?|rbac|acl|sso|saml|jwt|tokens?)(?:[/_.-]|$)/i,
  ],
];

const DELETION_LINE =
  /\b(?:DELETE\s+FROM|DROP\s+(?:TABLE|COLUMN|INDEX|DATABASE)|TRUNCATE\s+(?:TABLE\s+)?\w)|\.(?:deleteMany|deleteAll|destroyAll|bulkDelete|purge)\s*\(|\brm\s+-rf\b/i;

function riskAreaOfPath(path: string): SlackFlagRiskArea | undefined {
  for (const [area, re] of RISK_PATHS) if (re.test(path)) return area;
  return undefined;
}

interface DiffLine {
  kind: "+" | "-" | " ";
  text: string;
  /** New-file line (for "-", the line it sat before). */
  line: number;
  indent: number;
}

/** Lines of a unified-diff patch with their new-file line numbers. */
function patchLines(patch: string): DiffLine[][] {
  const hunks: DiffLine[][] = [];
  let current: DiffLine[] | undefined;
  let line = 0;
  for (const raw of patch.split("\n")) {
    const head = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (head) {
      line = Number(head[1]);
      current = [];
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    const kind = raw[0];
    if (kind !== "+" && kind !== "-" && kind !== " ") continue;
    const text = raw.slice(1);
    const indent = /^[ \t]*/.exec(text)![0].replace(/\t/g, "  ").length;
    current.push({ kind, text, line, indent });
    if (kind !== "-") line++;
  }
  return hunks;
}

/** A line that opens a conditional around what follows (`if (…)`, `{flag && (`, `? (`, `when`). */
function opensBlock(text: string): boolean {
  return /\b(?:if|elif|unless|when|while)\b|&&\s*[({]?\s*$|\?\s*[({]?\s*$|[{(:]\s*$/.test(text);
}

/**
 * Scan the diff for flag checks. `files` are the PR's files with their patches; tests,
 * `ignorePaths` and files without a patch are skipped.
 */
export function scanSlackReviewFlags(
  files: ReadonlyArray<{ path: string; patch?: string }>,
  settings: Pick<SlackReviewFlagContext, "helpers" | "warnUnflagged">,
  opts: { ignorePaths?: readonly string[] } = {},
): SlackFlagScan {
  const matchers = slackFlagMatchers(settings.helpers);
  const scan: SlackFlagScan = { added: [], removed: [], guarded: [], unflagged: [] };
  for (const file of files) {
    if (!file.patch || isSlackTestPath(file.path)) continue;
    if (opts.ignorePaths?.some((glob) => reviewPathMatchesGlob(file.path, glob))) continue;
    let fileHasFlag = false;
    let changedAny = false;
    let deletes = false;
    for (const hunk of patchLines(file.patch)) {
      // Flag checks still open around the current line: [indent, key].
      const open: Array<{ indent: number; key: string; guard?: SlackFlagGuarded }> = [];
      for (const row of hunk) {
        if (row.kind !== "-" && row.text.trim()) {
          while (open.length && row.indent <= open[open.length - 1]!.indent) open.pop();
        }
        if (row.kind !== " ") changedAny = true;
        if (row.kind === "+" && DELETION_LINE.test(row.text)) deletes = true;
        const checks = slackFlagChecksInLine(row.text, matchers);
        if (checks.length) fileHasFlag = true;
        for (const check of checks) {
          const found = { ...check, file: file.path, line: row.line };
          if (row.kind === "+") pushUnique(scan.added, { ...found, change: "added" });
          else if (row.kind === "-") pushUnique(scan.removed, { ...found, change: "removed" });
        }
        if (row.kind !== "-" && checks.length && opensBlock(row.text)) {
          open.push({ indent: row.indent, key: checks[0]!.key });
          continue;
        }
        // A changed line inside a check that was there before this PR.
        if (row.kind !== " " && row.text.trim()) {
          const outer = [...open].reverse().find((o) => o.indent < row.indent);
          if (!outer) continue;
          const existed = !scan.added.some((a) => a.file === file.path && a.key === outer.key);
          if (!existed) continue;
          if (outer.guard) outer.guard.endLine = Math.max(outer.guard.endLine, row.line);
          else {
            outer.guard = {
              key: outer.key,
              file: file.path,
              startLine: row.line,
              endLine: row.line,
            };
            if (scan.guarded.length < ROWS_MAX) scan.guarded.push(outer.guard);
          }
        }
      }
    }
    if (!settings.warnUnflagged || !changedAny || fileHasFlag) continue;
    const area = deletes ? "data deletion" : riskAreaOfPath(file.path);
    if (area && scan.unflagged.length < ROWS_MAX) scan.unflagged.push({ file: file.path, area });
  }
  // A check that moved (removed and added with the same key in one file) is neither.
  const moved = (a: SlackFlagCheck, b: SlackFlagCheck) => a.key === b.key && a.file === b.file;
  const added = scan.added.filter((a) => !scan.removed.some((r) => moved(a, r)));
  const removed = scan.removed.filter((r) => !scan.added.some((a) => moved(a, r)));
  return {
    added: added.slice(0, ROWS_MAX),
    removed: removed.slice(0, ROWS_MAX),
    guarded: scan.guarded,
    unflagged: scan.unflagged,
  };
}

function pushUnique(list: SlackFlagCheck[], row: SlackFlagCheck): void {
  if (list.length >= ROWS_MAX * 2) return;
  if (list.some((r) => r.key === row.key && r.file === row.file)) return;
  list.push(row);
}

/** Distinct flag keys of the scan worth a rollout lookup, string-literal keys first. */
export function slackFlagKeys(scan: SlackFlagScan, max = SLACK_REVIEW_FLAGS_LOOKUPS): string[] {
  const keys: string[] = [];
  const all = [...scan.added, ...scan.removed, ...scan.guarded];
  // A `Flags.NEW_UI` constant isn't the key the flag service knows; a literal or property is.
  const lookupable = (key: string) => !/^[A-Z][A-Za-z0-9_]*\.[A-Z0-9_]+$/.test(key);
  for (const row of all) {
    if (keys.length >= max) break;
    if (lookupable(row.key) && !keys.includes(row.key)) keys.push(row.key);
  }
  return keys;
}

export type SlackFlagRolloutState = "off" | "on" | "partial" | "targeted" | "missing" | "unknown";

/** How far one flag is rolled out in the configured environment. */
export interface SlackFlagRollout {
  key: string;
  state: SlackFlagRolloutState;
  /** Share of traffic that gets the flag on (0–100) when known. */
  percent?: number;
  /** One short line: "on for everyone", "25% rollout", "2 targeting rules, default off". */
  detail: string;
}

function num(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function obj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function roundPct(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * LaunchDarkly `GET /api/v2/flags/{project}/{key}?env={env}`: on/off, the fallthrough (a fixed
 * variation or a percentage rollout) and how many rules and individual targets there are. A
 * variation counts as "on" when its value is `true` (any other value when the flag isn't
 * boolean: everything but the off variation).
 */
export function parseLaunchDarklyRollout(
  key: string,
  body: unknown,
  env: string,
): SlackFlagRollout {
  const flag = obj(body);
  const envs = obj(flag?.environments);
  const e = obj(envs?.[env]);
  if (!flag || !e) return { key, state: "unknown", detail: `no "${env}" environment` };
  if (flag.archived === true) return { key, state: "off", percent: 0, detail: "archived" };
  const variations = list(flag.variations).map((v) => obj(v)?.value);
  const boolean = variations.every((v) => typeof v === "boolean");
  const offIndex = num(e.offVariation) ?? num(obj(flag.defaults)?.offVariation);
  const isOn = (index: number | undefined) =>
    index !== undefined && (boolean ? variations[index] === true : index !== offIndex);
  const rules = list(e.rules).length;
  const targets = list(e.targets).reduce<number>((n, t) => n + list(obj(t)?.values).length, 0);
  const extra = [
    rules ? reviewPlural(rules, "targeting rule") : "",
    targets ? reviewPlural(targets, "individual target") : "",
  ]
    .filter(Boolean)
    .join(", ");
  if (e.on !== true) return { key, state: "off", percent: 0, detail: `off in ${env}` };
  const fall = obj(e.fallthrough);
  const fixed = num(fall?.variation);
  if (fixed !== undefined) {
    if (isOn(fixed)) {
      return { key, state: "on", percent: 100, detail: `on for everyone in ${env}` };
    }
    return {
      key,
      state: extra ? "targeted" : "off",
      percent: extra ? undefined : 0,
      detail: extra ? `default off in ${env}; on through ${extra}` : `serves off in ${env}`,
    };
  }
  const weights = list(obj(fall?.rollout)?.variations);
  if (weights.length) {
    const share = weights.reduce<number>((n, w) => {
      const row = obj(w);
      return isOn(num(row?.variation)) ? n + (num(row?.weight) ?? 0) : n;
    }, 0);
    const percent = roundPct(share / 1000);
    return {
      key,
      state: percent >= 100 ? "on" : percent <= 0 && !extra ? "off" : "partial",
      percent,
      detail: `${percent}% rollout in ${env}${extra ? ` (plus ${extra})` : ""}`,
    };
  }
  return { key, state: "unknown", detail: `on in ${env}, fallthrough unclear` };
}

/**
 * Unleash `GET /api/admin/projects/{project}/features/{key}`: whether the environment is enabled
 * and its strategies. `default` and an unconstrained `flexibleRollout` / `gradualRollout*` at 100
 * are on for everyone; a lower rollout is partial; anything with constraints or user, IP or host
 * lists is targeted.
 */
export function parseUnleashRollout(key: string, body: unknown, env: string): SlackFlagRollout {
  const flag = obj(body);
  if (!flag) return { key, state: "unknown", detail: "unreadable" };
  if (flag.archived === true) return { key, state: "off", percent: 0, detail: "archived" };
  const e = list(flag.environments)
    .map(obj)
    .find((row) => row?.name === env);
  if (!e) return { key, state: "unknown", detail: `no "${env}" environment` };
  if (e.enabled !== true) return { key, state: "off", percent: 0, detail: `off in ${env}` };
  const strategies = list(e.strategies)
    .map(obj)
    .filter((s): s is Record<string, unknown> => Boolean(s) && s!.disabled !== true);
  if (!strategies.length) {
    return { key, state: "on", percent: 100, detail: `on for everyone in ${env}` };
  }
  let best = 0;
  let targeted = 0;
  for (const s of strategies) {
    const name = String(s.name ?? "");
    const params = obj(s.parameters) ?? {};
    const constrained = list(s.constraints).length > 0;
    if (constrained || /userWithId|remoteAddress|applicationHostname/i.test(name)) {
      targeted++;
      continue;
    }
    if (name === "default") best = 100;
    else {
      const pct = num(params.rollout) ?? num(params.percentage);
      if (pct !== undefined) best = Math.max(best, Math.min(100, Math.max(0, pct)));
      else targeted++;
    }
  }
  const extra = targeted ? reviewPlural(targeted, "targeted strategy", "targeted strategies") : "";
  if (best >= 100) return { key, state: "on", percent: 100, detail: `on for everyone in ${env}` };
  if (best > 0) {
    return {
      key,
      state: "partial",
      percent: roundPct(best),
      detail: `${roundPct(best)}% rollout in ${env}${extra ? ` (plus ${extra})` : ""}`,
    };
  }
  return { key, state: "targeted", detail: `on in ${env} through ${extra || "targeting"}` };
}

/** Request for one flag's rollout, or undefined for an unknown provider. */
export function slackFlagRolloutRequest(
  provider: SlackReviewFlagProvider,
  baseUrl: string,
  settings: Pick<SlackReviewFlagContext, "project" | "environment">,
  key: string,
): { url: string; headers: (token: string) => Record<string, string> } | undefined {
  const root = baseUrl.replace(/\/+$/, "");
  const k = encodeURIComponent(key);
  const project = encodeURIComponent(settings.project);
  if (provider === "launchdarkly") {
    return {
      url: `${root}/api/v2/flags/${project}/${k}?env=${encodeURIComponent(settings.environment)}&summary=0`,
      headers: (token) => ({ Authorization: token, Accept: "application/json" }),
    };
  }
  if (provider === "unleash") {
    return {
      url: `${root}/api/admin/projects/${project}/features/${k}`,
      headers: (token) => ({ Authorization: token, Accept: "application/json" }),
    };
  }
  return undefined;
}

function exposure(rollout: SlackFlagRollout | undefined): string {
  if (!rollout) return "";
  return ` (${rollout.detail})`;
}

/** What the gated code means for production, for a check that guards changed code. */
function liveness(rollout: SlackFlagRollout | undefined): string {
  if (!rollout) return "";
  if (rollout.state === "on") return ", so the gated code is effectively live for everyone";
  if (rollout.state === "off") return ", so the gated code is dark in production for now";
  if (rollout.state === "partial") return `, so about ${rollout.percent}% of traffic reaches it`;
  if (rollout.state === "targeted") return ", so only targeted users reach it";
  return "";
}

/** The fenced "Feature flags" section, empty when the diff has nothing about flags. */
export function buildSlackReviewFlags(input: {
  scan: SlackFlagScan;
  rollouts?: readonly SlackFlagRollout[];
  environment: string;
  warnUnflagged: boolean;
  maxChars?: number;
}): string {
  const { scan, environment } = input;
  const unflagged = input.warnUnflagged ? scan.unflagged : [];
  if (!scan.added.length && !scan.removed.length && !scan.guarded.length && !unflagged.length) {
    return "";
  }
  const max = input.maxChars ?? SLACK_REVIEW_FLAGS_CHARS;
  const byKey = new Map((input.rollouts ?? []).map((r) => [r.key, r]));
  const lines: string[] = [];
  for (const row of scan.added) {
    const r = byKey.get(row.key);
    lines.push(
      `- Adds a check of \`${row.key}\` (${row.helper}) at ${row.file}:${row.line}${exposure(r)}${liveness(r)}.`,
    );
  }
  for (const row of scan.removed) {
    const r = byKey.get(row.key);
    const was =
      r?.state === "on"
        ? " It was already on for everyone, so little changes in exposure."
        : r && r.percent !== undefined && r.percent < 100
          ? ` Exposure goes from ${r.percent}% to 100%.`
          : "";
    lines.push(
      `- Removes the check of \`${row.key}\` at ${row.file}:${row.line}${exposure(r)}: the code it guarded now runs for everyone.${was}`,
    );
  }
  for (const row of scan.guarded) {
    const r = byKey.get(row.key);
    const at =
      row.startLine === row.endLine ? `${row.startLine}` : `${row.startLine}-${row.endLine}`;
    lines.push(
      `- Changes lines inside the existing check of \`${row.key}\` at ${row.file}:${at}${exposure(r)}${liveness(r)}.`,
    );
  }
  for (const row of unflagged) {
    lines.push(
      row.area === "migration"
        ? `- Changes a migration with no flag: ${row.file}. A migration can't sit behind a flag; check that it is reversible and safe to run before the code that needs it ships.`
        : `- Changes ${row.area} code with no flag check in the file: ${row.file}.`,
    );
  }
  let body = lines.join("\n");
  while (body.length > max && lines.length > 1) {
    lines.pop();
    body = `${lines.join("\n")}\n…`;
  }
  if (body.length > max) body = `${body.slice(0, max - 1)}…`;
  const unflaggedNote = unflagged.length
    ? " When risky code ships with no flag and a defect there would reach everyone at once, say so in the risk reason; don't raise a finding only because there is no flag."
    : "";
  return [
    `Feature flags in this change${input.rollouts?.length ? ` (rollout in ${environment})` : ""}. Use them for the risk line: say how much production traffic the change really reaches, for example "Behind \`new_refresh\` (100% in ${environment}), so effectively live", or "Behind \`x\`, off in ${environment}, so dark for now". A removed check makes the code it guarded live for everyone.${unflaggedNote}`,
    wrapUntrusted({
      kind: "tool-output",
      source: "feature-flags",
      text: body,
      maxBytes: max + 200,
    }),
  ].join("\n");
}

/** Trace note: "Feature flags: 2 checks added, 1 removed, 1 risky file without a flag; rollout of 2 (LaunchDarkly)". */
export function formatSlackFlagsNote(input: {
  scan: SlackFlagScan;
  provider: SlackReviewFlagProvider;
  rollouts: number;
  problems?: readonly string[];
}): string {
  const { scan } = input;
  const bits = [
    scan.added.length ? `${reviewPlural(scan.added.length, "check")} added` : "",
    scan.removed.length ? `${reviewPlural(scan.removed.length, "check")} removed` : "",
    scan.guarded.length ? `${reviewPlural(scan.guarded.length, "change")} inside a check` : "",
    scan.unflagged.length
      ? `${reviewPlural(scan.unflagged.length, "risky file")} without a flag`
      : "",
  ].filter(Boolean);
  const provider = input.provider === "launchdarkly" ? "LaunchDarkly" : "Unleash";
  const rollout =
    input.provider !== "none" && input.rollouts
      ? `; rollout of ${input.rollouts} (${provider})`
      : "";
  const problems = input.problems?.length ? `; couldn't read ${input.problems.join("; ")}` : "";
  return `Feature flags: ${bits.join(", ") || "none in the diff"}${rollout}${problems}`;
}

/** Usage-line bit: "flags: new_refresh 100%, old_x off", or "flags: 2 checks", empty with none. */
export function formatSlackFlagsUsage(
  scan: SlackFlagScan,
  rollouts: readonly SlackFlagRollout[],
): string {
  const checks = scan.added.length + scan.removed.length + scan.guarded.length;
  if (!checks) return "";
  if (!rollouts.length) return `flags: ${reviewPlural(checks, "check")}`;
  const shown = rollouts.slice(0, 3).map((r) => {
    const v =
      r.state === "off"
        ? "off"
        : r.percent !== undefined
          ? `${r.percent}%`
          : r.state === "targeted"
            ? "targeted"
            : r.state === "missing"
              ? "not found"
              : "?";
    return `${r.key} ${v}`;
  });
  return `flags: ${shown.join(", ")}${rollouts.length > 3 ? ", …" : ""}`;
}
