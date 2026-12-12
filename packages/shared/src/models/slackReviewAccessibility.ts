/**
 * Accessibility scan (`visualCheck.accessibility`): axe-core runs on every page the visual check
 * loads, and only the violations this PR introduced become findings. Pure parts: the setting, the
 * impact floor, flattening axe's results, base vs head diffing, mapping an element to a changed
 * file, the findings and the Slack line. `apps/server/src/slack/reviewerAccessibility.ts` runs axe
 * in the page.
 */
import type { SlackReviewComment } from "./slackReviewResult.js";
import type { SlackReviewSeverity } from "./slackReviewerConfig.js";

export const SLACK_A11Y_IMPACTS = ["minor", "moderate", "serious", "critical"] as const;
export type SlackA11yImpact = (typeof SLACK_A11Y_IMPACTS)[number];

/** `visualCheck.accessibility`: run axe-core on the pages the visual check opens. */
export interface SlackReviewAccessibilityCheck {
  enabled: boolean;
  /** The lowest axe impact reported. Default `serious`. */
  minImpact: SlackA11yImpact;
  /** axe rule ids never reported (`color-contrast`, `region`, …). */
  rules: { disable: string[] };
  /** Findings per review (1–20). Default 5. */
  maxFindings: number;
}

export const SLACK_REVIEW_ACCESSIBILITY_DEFAULT: SlackReviewAccessibilityCheck = {
  enabled: false,
  minImpact: "serious",
  rules: { disable: [] },
  maxFindings: 5,
};

function impactOf(value: unknown): SlackA11yImpact | undefined {
  return SLACK_A11Y_IMPACTS.find((row) => row === value);
}

/** `true` turns it on with the defaults; anything else unknown is the default. */
export function parseSlackReviewAccessibility(raw: unknown): SlackReviewAccessibilityCheck {
  const d = SLACK_REVIEW_ACCESSIBILITY_DEFAULT;
  if (raw === true) return { ...d, enabled: true, rules: { disable: [] } };
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ...d, rules: { disable: [] } };
  const value = raw as Record<string, unknown>;
  const rules = (value.rules ?? {}) as Record<string, unknown>;
  const disable = (Array.isArray(rules.disable) ? rules.disable : [])
    .filter((row): row is string => typeof row === "string")
    .map((row) => row.trim().toLowerCase())
    .filter((row, i, all) => /^[a-z0-9][a-z0-9-]{0,59}$/.test(row) && all.indexOf(row) === i)
    .slice(0, 50);
  const max = Number(value.maxFindings);
  return {
    enabled: value.enabled === true,
    minImpact: impactOf(value.minImpact) ?? d.minImpact,
    rules: { disable },
    maxFindings: Number.isFinite(max) ? Math.min(20, Math.max(1, Math.round(max))) : d.maxFindings,
  };
}

// ---------------------------------------------------------------------------------------------
// axe results

/** One axe violation, trimmed to what the review needs (`axe.run(…).violations`). */
export interface SlackAxeViolation {
  id: string;
  impact?: string | null;
  help: string;
  helpUrl?: string;
  tags?: string[];
  nodes: Array<{
    /** axe's selector: one entry per frame, an array per shadow root. */
    target: unknown[];
    html?: string;
    failureSummary?: string;
    impact?: string | null;
  }>;
}

/** axe on one page the visual check opened. */
export interface SlackA11yPageScan {
  route: string;
  width: number;
  side: "preview" | "base";
  violations?: SlackAxeViolation[];
  error?: string;
}

/** One element failing one rule on one route. */
export interface SlackA11yIssue {
  rule: string;
  impact: SlackA11yImpact;
  help: string;
  helpUrl?: string;
  /** `WCAG 2 AA 1.4.3`, `best practice`, or empty. */
  wcag: string;
  target: string;
  html?: string;
  /** One line: what to change. */
  fix: string;
  route: string;
  width: number;
}

export function slackA11yImpactRank(impact: SlackA11yImpact): number {
  return SLACK_A11Y_IMPACTS.indexOf(impact);
}

/** axe's `target` as one selector string. */
export function formatSlackA11yTarget(target: readonly unknown[]): string {
  return target
    .map((part) => (Array.isArray(part) ? part.map(String).join(" >>> ") : String(part)))
    .join(" | ")
    .slice(0, 300);
}

/** axe's tags as `WCAG 2.1 AA 1.4.3`, `best practice`, or empty. */
export function formatSlackA11yWcag(tags: readonly string[] = []): string {
  let level = "";
  const criteria: string[] = [];
  for (const tag of tags) {
    const lvl = tag.match(/^wcag(2\d?)(a{1,3})$/);
    if (lvl) {
      const version = lvl[1]!.length > 1 ? `${lvl[1]![0]}.${lvl[1]!.slice(1)}` : lvl[1]!;
      const next = `WCAG ${version} ${lvl[2]!.toUpperCase()}`;
      if (!level || next > level) level = next;
      continue;
    }
    const sc = tag.match(/^wcag(\d)(\d)(\d{1,2})$/);
    if (sc) criteria.push(`${sc[1]}.${sc[2]}.${sc[3]}`);
  }
  if (level || criteria.length) return [level || "WCAG", ...criteria.slice(0, 2)].join(" ");
  return tags.includes("best-practice") ? "best practice" : "";
}

/** The first thing axe's failure summary says to change, on one line. */
export function slackA11yFixLine(failureSummary: string | undefined, help: string): string {
  const line = (failureSummary ?? "")
    .split("\n")
    .map((row) => row.trim())
    .find((row) => row && !/^fix (any|all) of the following:?$/i.test(row));
  const text = (line || help).replace(/\s+/g, " ").trim();
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

/** Every failing element on a page, at or above `floor`, skipping disabled rules. */
export function flattenSlackA11yViolations(
  violations: readonly SlackAxeViolation[],
  page: { route: string; width: number },
  opts: { floor: SlackA11yImpact; disable: readonly string[] },
): SlackA11yIssue[] {
  const floor = slackA11yImpactRank(opts.floor);
  const out: SlackA11yIssue[] = [];
  for (const violation of violations) {
    if (!violation?.id || opts.disable.includes(violation.id)) continue;
    for (const node of violation.nodes ?? []) {
      const impact = impactOf(node.impact) ?? impactOf(violation.impact) ?? "minor";
      if (slackA11yImpactRank(impact) < floor) continue;
      const target = formatSlackA11yTarget(Array.isArray(node.target) ? node.target : []);
      if (!target) continue;
      out.push({
        rule: violation.id,
        impact,
        help: String(violation.help ?? violation.id).slice(0, 200),
        ...(violation.helpUrl ? { helpUrl: violation.helpUrl } : {}),
        wcag: formatSlackA11yWcag(violation.tags),
        target,
        ...(node.html ? { html: node.html.slice(0, 300) } : {}),
        fix: slackA11yFixLine(node.failureSummary, String(violation.help ?? "")),
        route: page.route,
        width: page.width,
      });
    }
  }
  return out;
}

/** The same problem on the same element of the same route: rule and selector, any width. */
export function slackA11yIssueKey(row: Pick<SlackA11yIssue, "route" | "rule" | "target">): string {
  return `${row.route}\n${row.rule}\n${row.target}`;
}

/** Head issues not on the base, one per key, the highest impact kept. */
export function diffSlackA11yIssues(
  head: readonly SlackA11yIssue[],
  base: readonly SlackA11yIssue[],
): SlackA11yIssue[] {
  const known = new Set(base.map(slackA11yIssueKey));
  const out = new Map<string, SlackA11yIssue>();
  for (const row of head) {
    const key = slackA11yIssueKey(row);
    if (known.has(key)) continue;
    const had = out.get(key);
    if (!had || slackA11yImpactRank(row.impact) > slackA11yImpactRank(had.impact))
      out.set(key, row);
  }
  return [...out.values()];
}

const GENERIC_STEMS = new Set([
  "index",
  "page",
  "pages",
  "layout",
  "main",
  "app",
  "root",
  "style",
  "styles",
  "global",
  "globals",
  "theme",
  "view",
  "views",
  "component",
  "components",
  "button",
  "input",
  "form",
  "link",
  "text",
  "icon",
  "image",
  "list",
  "item",
  "card",
  "modal",
  "header",
  "footer",
  "table",
]);

/** `SaveButton` / `save_button` / `save-button` → `savebutton`. */
function squash(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Identifier-like words of an element: its selector and its id, class and data-* values. */
function elementWords(issue: Pick<SlackA11yIssue, "target" | "html">): string[] {
  const words: string[] = issue.target.split(/[^A-Za-z0-9_-]+/);
  const attrs = /\s(?:id|class|data-[\w-]+)\s*=\s*"([^"]*)"/g;
  for (const match of (issue.html ?? "").matchAll(attrs)) words.push(...match[1]!.split(/\s+/));
  return words.map(squash).filter((row) => row.length >= 4);
}

/**
 * The changed file an element belongs to, when one of its id, class, data-* or selector words
 * names the file (`SaveButton.tsx` ↔ `.save-button__label`). Generic names (`index`, `button`)
 * never match.
 */
export function slackA11yIssueFile(
  issue: Pick<SlackA11yIssue, "target" | "html">,
  files: readonly string[],
): string | undefined {
  const words = elementWords(issue);
  if (!words.length) return undefined;
  for (const file of files) {
    const name = file.split("/").pop() ?? "";
    const raw = name.replace(/\.[^.]+$/, "").replace(/\.(module|styles?)$/i, "");
    const stem = squash(raw === "index" ? (file.split("/").slice(-2, -1)[0] ?? "") : raw);
    if (stem.length < 4 || GENERIC_STEMS.has(stem)) continue;
    if (words.some((word) => word.includes(stem))) return file;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Findings and record

/** What the accessibility scan found on one review, kept on the run under `visual`. */
export interface SlackReviewA11yRecord {
  /** Preview pages scanned without error. */
  pages: number;
  /** Pages (either side) axe failed on. */
  failed: number;
  /** At least one route was compared with the base. */
  compared: boolean;
  /**
   * Which issues count: `new` (not on the base), `changed-components` (no base; elements that map
   * to a changed file), `all` (no base, nothing maps: every one at serious or above).
   */
  scope: "new" | "changed-components" | "all";
  /** Issues that count (after the floor and the base), before `maxFindings`. */
  issues: number;
  /** Issues at the floor that the base has too, not reported. */
  existing: number;
  /** Findings raised. */
  reported: number;
  /** `issues` by impact. */
  byImpact: Partial<Record<SlackA11yImpact, number>>;
  /** Why it didn't run. */
  skipped?: string;
}

const SEVERITY_OF: Record<SlackA11yImpact, SlackReviewSeverity> = {
  critical: "major",
  serious: "major",
  moderate: "minor",
  minor: "nit",
};

/** One issue as a review finding: on its file when known, else in the review body. */
export function slackA11yFinding(issue: SlackA11yIssue, path: string): SlackReviewComment {
  const ref = [issue.wcag, issue.helpUrl].filter(Boolean).join(", ");
  return {
    path,
    line: 0,
    severity: SEVERITY_OF[issue.impact],
    confidence: "high",
    category: "bug",
    body: `Accessibility (${issue.route} at ${issue.width}px, ${issue.impact}): ${issue.help} on \`${issue.target.replace(/`/g, "'")}\`. Fix: ${issue.fix}${ref ? ` (${ref})` : ""}`,
    source: "visual-check",
  };
}

/**
 * The findings from every page's scan. A route with a base scan reports only issues the base
 * hasn't got (by rule and selector), at `minImpact`. A route without one reports, at serious or
 * above, the issues on elements that map to a changed file, or all of them when none map.
 */
export function selectSlackA11yFindings(input: {
  scans: readonly SlackA11yPageScan[];
  routes: ReadonlyArray<{ path: string; files: string[] }>;
  check: SlackReviewAccessibilityCheck;
}): { comments: SlackReviewComment[]; issues: SlackA11yIssue[]; record: SlackReviewA11yRecord } {
  const { check } = input;
  const disable = check.rules.disable;
  const noBaseFloor: SlackA11yImpact =
    slackA11yImpactRank(check.minImpact) >= slackA11yImpactRank("serious")
      ? check.minImpact
      : "serious";
  const ok = input.scans.filter((row) => !row.error && row.violations);
  let compared = false;
  let existing = 0;
  const fresh: SlackA11yIssue[] = [];
  const unmatched: SlackA11yIssue[] = [];
  for (const route of input.routes) {
    const flat = (side: SlackA11yPageScan["side"], floor: SlackA11yImpact) =>
      ok
        .filter((row) => row.route === route.path && row.side === side)
        .flatMap((row) => flattenSlackA11yViolations(row.violations!, row, { floor, disable }));
    const hasBase = ok.some((row) => row.route === route.path && row.side === "base");
    if (hasBase) {
      compared = true;
      const head = diffSlackA11yIssues(flat("preview", check.minImpact), []);
      const added = diffSlackA11yIssues(head, flat("base", "minor"));
      existing += head.length - added.length;
      fresh.push(...added);
    } else {
      unmatched.push(...diffSlackA11yIssues(flat("preview", noBaseFloor), []));
    }
  }
  const filesOf = (route: string) => input.routes.find((row) => row.path === route)?.files ?? [];
  const mapped = unmatched.filter((row) => slackA11yIssueFile(row, filesOf(row.route)));
  const scope: SlackReviewA11yRecord["scope"] =
    compared && !unmatched.length
      ? "new"
      : mapped.length
        ? "changed-components"
        : compared
          ? "new"
          : "all";
  const counted = [...fresh, ...(mapped.length ? mapped : unmatched)];
  const routeOrder = (route: string) => input.routes.findIndex((row) => row.path === route);
  counted.sort(
    (a, b) =>
      slackA11yImpactRank(b.impact) - slackA11yImpactRank(a.impact) ||
      routeOrder(a.route) - routeOrder(b.route),
  );
  const picked = counted.slice(0, check.maxFindings);
  const comments = picked.map((issue) => {
    const files = filesOf(issue.route);
    const path = slackA11yIssueFile(issue, files) ?? (files.length === 1 ? files[0]! : "");
    return slackA11yFinding(issue, path);
  });
  const byImpact: SlackReviewA11yRecord["byImpact"] = {};
  for (const row of counted) byImpact[row.impact] = (byImpact[row.impact] ?? 0) + 1;
  return {
    comments,
    issues: picked,
    record: {
      pages: ok.filter((row) => row.side === "preview").length,
      failed: input.scans.length - ok.length,
      compared,
      scope,
      issues: counted.length,
      existing,
      reported: comments.length,
      byImpact,
    },
  };
}

/** `2 new serious issues` / `3 new issues (1 critical, 2 serious)`; `new` only with a base. */
function issueWords(record: SlackReviewA11yRecord): string {
  const parts = [...SLACK_A11Y_IMPACTS]
    .reverse()
    .filter((impact) => record.byImpact[impact])
    .map((impact) => `${record.byImpact[impact]} ${impact}`);
  const fresh = record.compared ? "new " : "";
  const noun = record.issues === 1 ? "issue" : "issues";
  if (parts.length === 1) {
    const impact = parts[0]!.split(" ")[1];
    return `${record.issues} ${fresh}${impact} ${noun}`;
  }
  return `${record.issues} ${fresh}${noun} (${parts.join(", ")})`;
}

/**
 * The line under the risk line in the final Slack reply: `♿ Accessibility: 2 new serious issues`.
 * Empty when the scan didn't run or found nothing.
 */
export function formatSlackA11yLine(record: SlackReviewA11yRecord | undefined): string {
  if (!record || record.skipped || !record.issues) return "";
  const shown = record.reported < record.issues ? `, ${record.reported} shown` : "";
  const where = record.scope === "changed-components" ? " in changed components" : "";
  return `\n:wheelchair: *Accessibility:* ${issueWords(record)}${where}${shown}`;
}

/** For the usage line: `accessibility: 2 new issues`, `no new issues`, or why it was skipped. */
export function formatSlackA11yNote(record: SlackReviewA11yRecord | undefined): string {
  if (!record) return "";
  if (record.skipped) return `accessibility skipped: ${record.skipped}`;
  const fresh = record.compared ? "new " : "";
  const bits = [
    record.issues
      ? `${record.issues} ${fresh}issue${record.issues === 1 ? "" : "s"}`
      : `no ${fresh}issues`,
  ];
  if (record.failed)
    bits.push(`${record.failed} page${record.failed === 1 ? "" : "s"} not scanned`);
  return `accessibility: ${bits.join(", ")}`;
}
