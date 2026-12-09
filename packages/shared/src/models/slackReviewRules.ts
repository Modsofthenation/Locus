/**
 * Rule suggestions (`ruleSuggestions`): when the same confirmed finding keeps coming back on
 * different PRs of a repo, propose a rule that would catch it without a review: a REVIEW.md
 * bullet, a Semgrep rule or an ESLint `no-restricted-syntax` entry.
 *
 * Pure parts only: the evidence log (findings people confirmed by fixing them or voting 👍),
 * deterministic clustering (category plus wording, no model), the prompt for the one small model
 * call that drafts a rule, validating that draft and rendering it as a file, the REVIEW.md section,
 * the Slack post, and the `@Locus add rule r3` command. The server side is
 * `apps/server/src/slack/reviewerRules.ts`.
 */
import type {
  SlackReviewCategory,
  SlackReviewRuleKind,
  SlackReviewSeverity,
} from "./slackReviewerConfig.js";
import { SLACK_REVIEW_RULE_KINDS } from "./slackReviewerConfig.js";

// ---------------------------------------------------------------------------------------------
// Evidence

/** How a finding was confirmed: a follow-up review found it fixed, or people voted it up. */
export type SlackRuleEvidenceHow = "fixed" | "upvoted";

/** One confirmed finding on one PR, kept for clustering. */
export interface SlackRuleEvidence {
  /** `host/owner/repo` (a `slackRepoNotesKey`). */
  repo: string;
  /** `owner/repo#n`. */
  pr: string;
  path: string;
  severity: SlackReviewSeverity;
  category?: SlackReviewCategory;
  /** First sentence of the finding, at most `SLACK_RULE_TEXT_MAX` characters. */
  body: string;
  /** The commented code line, whitespace-collapsed, when known. */
  anchor?: string;
  how: SlackRuleEvidenceHow;
  /** When it was confirmed. */
  at: string;
}

/** Evidence kept per reviewer, newest last. */
export const SLACK_RULE_EVIDENCE_MAX = 400;
/** Evidence older than this is dropped whatever `windowDays` says (its maximum). */
export const SLACK_RULE_EVIDENCE_KEEP_DAYS = 180;
export const SLACK_RULE_TEXT_MAX = 240;
/** Examples a cluster carries into the prompt, the post and the rule (one per PR). */
export const SLACK_RULE_EXAMPLES_MAX = 5;
/** Clusters drafted per run, so one run makes at most this many model calls. */
export const SLACK_RULE_DRAFTS_PER_RUN = 2;
/** Least time between two runs for one reviewer. */
export const SLACK_RULE_RUN_INTERVAL_MS = 24 * 60 * 60_000;

const DAY_MS = 24 * 60 * 60_000;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** The claim of a finding: its first sentence, clipped. */
export function slackRuleFindingText(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  const sentence = /^(.{20,}?[.!?])(?:\s|$)/.exec(flat);
  return clip(sentence ? sentence[1]! : flat, SLACK_RULE_TEXT_MAX);
}

/** Evidence rows for findings confirmed on one PR. */
export function slackRuleEvidenceFrom(
  findings: ReadonlyArray<{
    path: string;
    severity: SlackReviewSeverity;
    category?: SlackReviewCategory;
    body: string;
    anchor?: string;
  }>,
  opts: { repo: string; pr: string; how: SlackRuleEvidenceHow; at: string },
): SlackRuleEvidence[] {
  return findings
    .filter((row) => row.path && row.body.trim())
    .map((row) => ({
      repo: opts.repo,
      pr: opts.pr,
      path: row.path,
      severity: row.severity,
      ...(row.category ? { category: row.category } : {}),
      body: slackRuleFindingText(row.body),
      ...(row.anchor ? { anchor: clip(row.anchor, 200) } : {}),
      how: opts.how,
      at: opts.at,
    }));
}

/** A stable id for one piece of evidence: repo, PR, path and a hash of the text. */
export function slackRuleEvidenceSignature(
  row: Pick<SlackRuleEvidence, "repo" | "pr" | "path" | "body">,
): string {
  return `${row.repo}|${row.pr}|${row.path}|${fnv1a(row.body.toLowerCase())}`;
}

/** 32-bit FNV-1a as 8 hex digits. */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Add evidence: one row per signature (a fix and a 👍 on the same finding count once, the first
 * kept), older than `SLACK_RULE_EVIDENCE_KEEP_DAYS` dropped, the newest `SLACK_RULE_EVIDENCE_MAX`
 * kept. The input is not changed.
 */
export function mergeSlackRuleEvidence(
  current: SlackRuleEvidence[] | undefined,
  added: SlackRuleEvidence[],
  now: number,
): SlackRuleEvidence[] {
  const seen = new Set<string>();
  const out: SlackRuleEvidence[] = [];
  const oldest = now - SLACK_RULE_EVIDENCE_KEEP_DAYS * DAY_MS;
  for (const row of [...(current ?? []), ...added]) {
    const at = Date.parse(row.at);
    if (!Number.isFinite(at) || at < oldest) continue;
    const sig = slackRuleEvidenceSignature(row);
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(row);
  }
  out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return out.slice(-SLACK_RULE_EVIDENCE_MAX);
}

// ---------------------------------------------------------------------------------------------
// Clustering

const STOP = new Set(
  (
    "a an and are as at be but by can could do does for from has have here how if in into is it its " +
    "may might more most no not of on or our should so some such than that the their them then there " +
    "these this those to too up use used uses using was we were what when where which while who why " +
    "will with without would you your one two also only any all each other same new line file code " +
    "function method call calls value values here change changes changed"
  ).split(" "),
);

/** Content words of a finding, lower-case, lightly stemmed (`timeouts` → `timeout`). */
export function slackRuleWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .split(" ")) {
    if (raw.length < 3 || STOP.has(raw) || /^\d+$/.test(raw)) continue;
    let word = raw;
    if (word.length > 5 && word.endsWith("ing")) word = word.slice(0, -3);
    else if (word.length > 4 && word.endsWith("ed")) word = word.slice(0, -2);
    else if (word.length > 4 && word.endsWith("es") && !word.endsWith("ses"))
      word = word.slice(0, -2);
    else if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss"))
      word = word.slice(0, -1);
    out.add(word);
  }
  return out;
}

/** Jaccard overlap of two word sets, 0 when they share fewer than two words. */
export function slackRuleSimilarity(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  if (shared < 2) return 0;
  return shared / (a.size + b.size - shared);
}

/** Wording at least this similar (same category) is the same recurring problem. */
export const SLACK_RULE_SIMILAR = 0.3;
/** Code lines at least this similar (same category) are the same pattern, whatever the wording. */
export const SLACK_RULE_ANCHOR_SIMILAR = 0.6;

/** A recurring confirmed finding: evidence from at least `minOccurrences` PRs of one repo. */
export interface SlackRuleCluster {
  /** Signature of its oldest piece of evidence. */
  key: string;
  repo: string;
  category?: SlackReviewCategory;
  /** Distinct PRs. */
  prs: number;
  /** One per PR, newest first, at most `SLACK_RULE_EXAMPLES_MAX`. */
  examples: SlackRuleEvidence[];
  /** Signatures of all its evidence, to remember once proposed. */
  members: string[];
  /** Words most of its examples share, most common first. */
  words: string[];
}

interface Group {
  category?: SlackReviewCategory;
  rows: Array<{ row: SlackRuleEvidence; words: Set<string>; code: Set<string> }>;
}

/**
 * Recurring confirmed findings: evidence in the last `windowDays` grouped per repo by category and
 * wording (or the same code line), deterministically and without a model, keeping groups seen on
 * at least `minOccurrences` different PRs. A group whose evidence was mostly proposed already
 * (`proposed`, signatures) is left out, so a rule is proposed once even as more examples arrive.
 * Most PRs first.
 */
export function clusterSlackRuleEvidence(
  evidence: SlackRuleEvidence[] | undefined,
  opts: { minOccurrences: number; windowDays: number; now: number; proposed?: Iterable<string> },
): SlackRuleCluster[] {
  const from = opts.now - opts.windowDays * DAY_MS;
  const proposed = new Set(opts.proposed ?? []);
  const byRepo = new Map<string, Group[]>();
  const rows = (evidence ?? [])
    .filter((row) => {
      const at = Date.parse(row.at);
      return Number.isFinite(at) && at >= from && at <= opts.now + DAY_MS;
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.pr.localeCompare(b.pr));
  for (const row of rows) {
    const groups = byRepo.get(row.repo) ?? [];
    byRepo.set(row.repo, groups);
    const words = slackRuleWords(row.body);
    const code = slackRuleWords(row.anchor ?? "");
    let best: Group | undefined;
    let bestScore = 0;
    for (const group of groups) {
      if (group.category !== row.category) continue;
      for (const member of group.rows) {
        const wording = slackRuleSimilarity(words, member.words);
        const pattern =
          code.size >= 2 && member.code.size >= 2 ? slackRuleSimilarity(code, member.code) : 0;
        const score =
          wording >= SLACK_RULE_SIMILAR
            ? wording
            : pattern >= SLACK_RULE_ANCHOR_SIMILAR
              ? pattern
              : 0;
        if (score > bestScore) {
          bestScore = score;
          best = group;
        }
      }
    }
    if (best) best.rows.push({ row, words, code });
    else
      groups.push({
        ...(row.category ? { category: row.category } : {}),
        rows: [{ row, words, code }],
      });
  }
  const out: SlackRuleCluster[] = [];
  for (const [repo, groups] of byRepo) {
    for (const group of groups) {
      const prs = new Set(group.rows.map((item) => item.row.pr));
      if (prs.size < opts.minOccurrences) continue;
      const members = group.rows.map((item) => slackRuleEvidenceSignature(item.row));
      const already = members.filter((sig) => proposed.has(sig)).length;
      if (already * 2 >= members.length) continue;
      const examples: SlackRuleEvidence[] = [];
      const used = new Set<string>();
      for (const item of [...group.rows].reverse()) {
        if (used.has(item.row.pr)) continue;
        used.add(item.row.pr);
        examples.push(item.row);
        if (examples.length >= SLACK_RULE_EXAMPLES_MAX) break;
      }
      const counts = new Map<string, number>();
      for (const item of group.rows)
        for (const word of item.words) counts.set(word, (counts.get(word) ?? 0) + 1);
      const words = [...counts]
        .filter(([, n]) => n * 2 >= group.rows.length)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 6)
        .map(([word]) => word);
      out.push({
        key: members[0]!,
        repo,
        ...(group.category ? { category: group.category } : {}),
        prs: prs.size,
        examples,
        members,
        words,
      });
    }
  }
  return out.sort((a, b) => b.prs - a.prs || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------------------------
// Drafting a rule with one small model call

export const SLACK_RULE_DRAFT_MAX_TOKENS = 800;

export const SLACK_RULE_SYSTEM = [
  "You turn a problem code reviews keep finding into a rule, so it is caught without a review.",
  "Prefer an enforceable rule when a static pattern really catches the problem with few false positives; otherwise write a short review guideline.",
  "Never invent APIs or file layouts that the examples don't show. Keep the rule general enough to catch the next case, narrow enough not to flag correct code.",
  "Reply with one JSON object and nothing else.",
].join(" ");

/** The user message for drafting a rule from a cluster, `kinds` in order of preference. */
export function buildSlackRuleDraftMessage(
  cluster: SlackRuleCluster,
  kinds: readonly SlackReviewRuleKind[],
): string {
  const allowed = kinds.length ? kinds : SLACK_REVIEW_RULE_KINDS;
  const examples = cluster.examples
    .map(
      (row, i) =>
        `${i + 1}. ${row.pr} \`${row.path}\` (${row.severity}${row.category ? `, ${row.category}` : ""}, ${row.how}): ${row.body}${row.anchor ? `\n   code: ${row.anchor}` : ""}`,
    )
    .join("\n");
  const shapes: Record<SlackReviewRuleKind, string> = {
    "review-md": '"review-md": only "rule" is needed.',
    semgrep:
      '"semgrep": add "semgrep": { "languages": ["typescript"], "pattern": "<semgrep pattern>" (or "patterns": [{"pattern": "…"}, {"pattern-not": "…"}]), "message": "<what is wrong and what to do>", "severity": "ERROR" | "WARNING" | "INFO" }.',
    eslint:
      '"eslint": add "eslint": { "selector": "<ESLint AST selector for no-restricted-syntax>", "message": "<what to do instead>" }.',
  };
  return [
    `Reviews of ${cluster.repo.split("/").slice(1).join("/")} confirmed this problem on ${cluster.prs} different pull requests (fixed by the author or voted useful):`,
    "",
    examples,
    "",
    `Allowed kinds, most preferred first: ${allowed.join(", ")}. Use the first kind that can express the rule well; fall back to a later one when a static pattern would miss real cases or flag correct code.`,
    ...allowed.map((kind) => `- ${shapes[kind]}`),
    "",
    'Reply as JSON: { "kind": "<one of the allowed kinds>", "title": "<at most 8 words>", "rule": "<one imperative sentence a reviewer can follow, with why>", …the fields for that kind }.',
  ].join("\n");
}

export interface SlackRuleSemgrep {
  languages: string[];
  pattern?: string;
  patterns?: Array<Record<string, string>>;
  message: string;
  severity: "ERROR" | "WARNING" | "INFO";
}

export interface SlackRuleEslint {
  selector: string;
  message: string;
}

/** A validated draft. `rule` is always set, so any kind can fall back to a REVIEW.md bullet. */
export interface SlackRuleDraft {
  kind: SlackReviewRuleKind;
  title: string;
  rule: string;
  semgrep?: SlackRuleSemgrep;
  eslint?: SlackRuleEslint;
}

const SEMGREP_LANGUAGES = new Set(
  "apex bash c cairo clojure cpp csharp dart dockerfile elixir generic go hack html java javascript json jsonnet julia kotlin lisp lua ocaml php promql python r regex ruby rust scala scheme solidity swift terraform hcl typescript tsx vue xml yaml".split(
    " ",
  ),
);
const SEMGREP_PATTERN_KEYS = new Set([
  "pattern",
  "pattern-not",
  "pattern-inside",
  "pattern-not-inside",
  "pattern-either",
  "pattern-regex",
  "pattern-not-regex",
]);
const PATTERN_MAX = 2_000;

function text(value: unknown, max: number): string {
  return typeof value === "string" ? clip(value, max) : "";
}

/** The first JSON object in a model reply (bare, or in a ``` fence). */
function firstJsonObject(reply: string): Record<string, unknown> | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply);
  const candidates = [fenced?.[1], reply];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) continue;
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* try the next */
    }
  }
  return undefined;
}

function parseSemgrep(raw: unknown): SlackRuleSemgrep | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const languages = (Array.isArray(value.languages) ? value.languages : [value.languages])
    .filter((row): row is string => typeof row === "string")
    .map((row) => row.trim().toLowerCase())
    .filter((row, i, all) => SEMGREP_LANGUAGES.has(row) && all.indexOf(row) === i)
    .slice(0, 5);
  const message = text(value.message, 300);
  const severity = typeof value.severity === "string" ? value.severity.toUpperCase() : "WARNING";
  if (!languages.length || !message) return undefined;
  const pattern =
    typeof value.pattern === "string" && value.pattern.trim()
      ? value.pattern.trim().slice(0, PATTERN_MAX)
      : undefined;
  let patterns: Array<Record<string, string>> | undefined;
  if (!pattern && Array.isArray(value.patterns)) {
    patterns = [];
    for (const row of value.patterns.slice(0, 8)) {
      if (!row || typeof row !== "object" || Array.isArray(row)) return undefined;
      const entries = Object.entries(row as Record<string, unknown>);
      if (entries.length !== 1) return undefined;
      const [key, body] = entries[0]!;
      if (!SEMGREP_PATTERN_KEYS.has(key) || key === "pattern-either") return undefined;
      if (typeof body !== "string" || !body.trim()) return undefined;
      patterns.push({ [key]: body.trim().slice(0, PATTERN_MAX) });
    }
    // At least one positive pattern, or the rule matches nothing.
    if (!patterns.some((row) => "pattern" in row || "pattern-regex" in row)) return undefined;
  }
  if (!pattern && !patterns?.length) return undefined;
  return {
    languages,
    ...(pattern ? { pattern } : { patterns: patterns! }),
    message,
    severity: severity === "ERROR" || severity === "INFO" ? severity : "WARNING",
  };
}

function parseEslint(raw: unknown): SlackRuleEslint | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const selector = typeof value.selector === "string" ? value.selector.trim() : "";
  const message = text(value.message, 300);
  // An AST selector: node types, attributes, combinators. No newlines or backticks.
  if (
    !selector ||
    selector.length > 500 ||
    /[\n`]/.test(selector) ||
    !/^[A-Za-z:[]/.test(selector)
  ) {
    return undefined;
  }
  if (!message) return undefined;
  return { selector, message };
}

/**
 * The model's draft, validated: an allowed kind with the fields it needs. A Semgrep or ESLint draft
 * whose fields don't hold falls back to `review-md` when that is allowed. Undefined when nothing
 * usable is left.
 */
export function parseSlackRuleDraft(
  reply: string,
  kinds: readonly SlackReviewRuleKind[],
): SlackRuleDraft | undefined {
  const allowed = kinds.length ? kinds : SLACK_REVIEW_RULE_KINDS;
  const value = firstJsonObject(reply);
  if (!value) return undefined;
  const rule = text(value.rule, 300).replace(/^[-*]\s+/, "");
  const title = text(value.title, 80).replace(/[.!]+$/, "") || clip(rule, 60);
  if (!rule) return undefined;
  const asked = typeof value.kind === "string" ? (value.kind as SlackReviewRuleKind) : undefined;
  const fallback = (): SlackRuleDraft | undefined =>
    allowed.includes("review-md") ? { kind: "review-md", title, rule } : undefined;
  if (!asked || !allowed.includes(asked)) return fallback();
  if (asked === "semgrep") {
    const semgrep = parseSemgrep(value.semgrep);
    return semgrep ? { kind: "semgrep", title, rule, semgrep } : fallback();
  }
  if (asked === "eslint") {
    const eslint = parseEslint(value.eslint);
    return eslint ? { kind: "eslint", title, rule, eslint } : fallback();
  }
  return { kind: "review-md", title, rule };
}

// ---------------------------------------------------------------------------------------------
// Rendering a draft as a file

/** `no-unbounded-fetch`: lower-case words of the title, at most 40 characters. */
export function slackRuleSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "rule";
}

/** A YAML scalar: JSON strings are valid YAML double-quoted scalars. */
function yamlString(value: string): string {
  return JSON.stringify(value);
}

/** A Semgrep config file for a draft. Every scalar is quoted, so it always parses. */
export function slackSemgrepYaml(
  draft: SlackRuleDraft & { semgrep: SlackRuleSemgrep },
  slug: string,
): string {
  const { semgrep } = draft;
  const lines = [
    "# Proposed by the Locus Slack reviewer from findings confirmed on several pull requests.",
    "rules:",
    `  - id: ${yamlString(`locus-${slug}`)}`,
    `    message: ${yamlString(semgrep.message)}`,
    `    severity: ${semgrep.severity}`,
    `    languages: [${semgrep.languages.map(yamlString).join(", ")}]`,
  ];
  if (semgrep.pattern) lines.push(`    pattern: ${yamlString(semgrep.pattern)}`);
  else {
    lines.push("    patterns:");
    for (const row of semgrep.patterns ?? []) {
      const [key, body] = Object.entries(row)[0]!;
      lines.push(`      - ${key}: ${yamlString(body)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** The ESLint config entry for a draft, as one line of JSON. */
export function slackEslintSnippet(eslint: SlackRuleEslint): string {
  return JSON.stringify({
    "no-restricted-syntax": ["error", { selector: eslint.selector, message: eslint.message }],
  });
}

// ---------------------------------------------------------------------------------------------
// Suggestions

export type SlackRuleSuggestionStatus = "pending" | "added" | "dismissed";

/** A drafted rule waiting for a person, or decided. */
export interface SlackRuleSuggestion {
  /** `r1`, `r2`, … per reviewer, for `@Locus add rule r2`. */
  id: string;
  /** The cluster's key. */
  key: string;
  repo: string;
  category?: SlackReviewCategory;
  kind: SlackReviewRuleKind;
  title: string;
  /** The rule as one sentence. */
  rule: string;
  /** The file adding it writes: `REVIEW.md` or `.semgrep/locus-<slug>.yml`. */
  path: string;
  /** For `review-md` and `eslint`, the REVIEW.md bullet; for `semgrep`, the whole file. */
  content: string;
  /** For `eslint`, the config entry to add by hand. */
  snippet?: string;
  prs: number;
  examples: Array<Pick<SlackRuleEvidence, "pr" | "path" | "body" | "how">>;
  /** Evidence signatures, remembered when it is proposed so the cluster isn't proposed again. */
  members: string[];
  at: string;
  status: SlackRuleSuggestionStatus;
  /** Its post in the reviewer's channel. */
  postTs?: string;
  decidedAt?: string;
  decidedBy?: string;
  /** The PR adding it, once added. */
  pull?: { url: string; number: number; branch: string };
}

/** What a reviewer keeps about rule suggestions. */
export interface SlackRuleSuggestionState {
  /** Last clustering run (ISO). */
  lastRun?: string;
  /** Next number for an id. */
  nextId?: number;
  /** Newest last, at most `SLACK_RULE_SUGGESTIONS_MAX`. */
  suggestions?: SlackRuleSuggestion[];
  /** Signatures of evidence already proposed, newest last, at most `SLACK_RULE_PROPOSED_MAX`. */
  proposed?: string[];
  /** Confirmed findings, newest last (`mergeSlackRuleEvidence`). */
  evidence?: SlackRuleEvidence[];
}

/** `GET /api/slack/reviewers/:id/rules`: the suggestions, newest first, and how much evidence there is. */
export interface SlackRuleSuggestionsResponse {
  enabled: boolean;
  lastRun?: string;
  evidence: number;
  suggestions: SlackRuleSuggestion[];
}

export const SLACK_RULE_SUGGESTIONS_MAX = 30;
export const SLACK_RULE_PROPOSED_MAX = 1_000;

/** The heading of the REVIEW.md section rules are added to. */
export const SLACK_RULE_SECTION_HEADING = "## Rules learned from recurring review findings";
export const SLACK_RULE_REVIEW_PATH = "REVIEW.md";

function bulletWhere(examples: SlackRuleSuggestion["examples"]): string {
  const prs = [...new Set(examples.map((row) => row.pr))].slice(0, 3);
  return prs.length ? ` (seen on ${prs.join(", ")})` : "";
}

/** A suggestion from a cluster and a validated draft. */
export function slackRuleSuggestionFrom(
  cluster: SlackRuleCluster,
  draft: SlackRuleDraft,
  opts: { id: string; at: string },
): SlackRuleSuggestion {
  const examples = cluster.examples.map((row) => ({
    pr: row.pr,
    path: row.path,
    body: row.body,
    how: row.how,
  }));
  const slug = slackRuleSlug(draft.title);
  const rule = draft.rule.replace(/\s+/g, " ").trim().replace(/"/g, "'");
  // The bullet adds its own full stop after the examples.
  const claim = rule.replace(/[.!]+$/, "");
  const base = {
    id: opts.id,
    key: cluster.key,
    repo: cluster.repo,
    ...(cluster.category ? { category: cluster.category } : {}),
    title: draft.title,
    rule,
    prs: cluster.prs,
    examples,
    members: [...cluster.members],
    at: opts.at,
    status: "pending" as const,
  };
  if (draft.kind === "semgrep" && draft.semgrep) {
    return {
      ...base,
      kind: "semgrep",
      path: `.semgrep/locus-${slug}.yml`,
      content: slackSemgrepYaml({ ...draft, semgrep: draft.semgrep }, slug),
    };
  }
  if (draft.kind === "eslint" && draft.eslint) {
    const snippet = slackEslintSnippet(draft.eslint);
    return {
      ...base,
      kind: "eslint",
      path: SLACK_RULE_REVIEW_PATH,
      content: `- ${claim}${bulletWhere(examples)}. Suggested lint rule: \`${snippet}\``,
      snippet,
    };
  }
  return {
    ...base,
    kind: "review-md",
    path: SLACK_RULE_REVIEW_PATH,
    content: `- ${claim}${bulletWhere(examples)}.`,
  };
}

/**
 * REVIEW.md with a "Rules learned from recurring review findings" section holding `bullets`.
 * Existing text is kept; an existing section of that name gets the new bullets added (sorted, once
 * each), so adding the same rule again changes nothing.
 */
export function buildSlackRuleSection(bullets: string[], existing: string | undefined): string {
  const current = (existing ?? "").replace(/\r\n/g, "\n");
  const lines = current.split("\n");
  const start = lines.findIndex((line) => line.trim() === SLACK_RULE_SECTION_HEADING);
  let end = lines.length;
  if (start >= 0) {
    const next = lines.findIndex((line, i) => i > start && /^#{1,2}\s/.test(line));
    if (next >= 0) end = next;
  }
  const kept = start >= 0 ? lines.slice(start + 1, end).filter((line) => /^- /.test(line)) : [];
  const all = [...new Set([...kept, ...bullets])].sort((a, b) => a.localeCompare(b));
  const section = [
    SLACK_RULE_SECTION_HEADING,
    "",
    "Problems reviews confirmed on several pull requests. Reviewers (people and bots) should check every change for them.",
    "",
    ...all,
  ].join("\n");
  if (start < 0) {
    const head = current.trimEnd();
    return `${head ? `${head}\n\n` : "# Review guidelines\n\n"}${section}\n`;
  }
  const before = lines.slice(0, start).join("\n").trimEnd();
  const after = lines.slice(end).join("\n").trim();
  return `${before ? `${before}\n\n` : ""}${section}\n${after ? `\n${after}\n` : ""}`;
}

/** `locus/review-rule-<slug>`, with `-2`, `-3`… when that branch is taken. */
export function slackRuleBranch(
  suggestion: Pick<SlackRuleSuggestion, "title">,
  taken: Iterable<string> = [],
): string {
  const used = new Set(taken);
  const base = `locus/review-rule-${slackRuleSlug(suggestion.title)}`;
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function slackRulePullTitle(
  suggestion: Pick<SlackRuleSuggestion, "kind" | "title">,
): string {
  const what = suggestion.kind === "semgrep" ? "Semgrep rule" : "review rule";
  return `Add ${what}: ${suggestion.title}`;
}

/** PR description for adding a suggested rule. */
export function slackRulePullBody(suggestion: SlackRuleSuggestion): string {
  const examples = suggestion.examples.map((row) => `- ${row.pr} \`${row.path}\`: ${row.body}`);
  return [
    `Locus PR reviews confirmed this problem on ${suggestion.prs} pull requests (fixed by the author or voted useful), so it is proposed as a rule:`,
    "",
    `> ${suggestion.rule}`,
    "",
    ...examples,
    "",
    suggestion.kind === "semgrep"
      ? `The rule is in \`${suggestion.path}\`. Run it with \`semgrep --config ${suggestion.path}\` and wire it into CI if you want it enforced.`
      : suggestion.kind === "eslint"
        ? `The bullet is added to \`${suggestion.path}\`, which the reviewer reads. To enforce it, add this to your ESLint rules:\n\n\`\`\`json\n${suggestion.snippet ?? ""}\n\`\`\``
        : `The bullet is added to \`${suggestion.path}\`, which the reviewer reads as a repo guideline.`,
  ].join("\n");
}

/** Add a suggestion (pending, newest last), remember its evidence as proposed, bound the lists. */
export function addSlackRuleSuggestion(
  state: SlackRuleSuggestionState,
  suggestion: SlackRuleSuggestion,
): SlackRuleSuggestionState {
  const suggestions = [...(state.suggestions ?? []), suggestion];
  // Drop decided ones first when over the cap; pending ones only when there is nothing else.
  while (suggestions.length > SLACK_RULE_SUGGESTIONS_MAX) {
    const decided = suggestions.findIndex((row) => row.status !== "pending");
    suggestions.splice(decided >= 0 ? decided : 0, 1);
  }
  const proposed = [...new Set([...(state.proposed ?? []), ...suggestion.members])].slice(
    -SLACK_RULE_PROPOSED_MAX,
  );
  return { ...state, suggestions, proposed };
}

/** The next free id (`r<n>`) and the counter after it. */
export function nextSlackRuleId(state: SlackRuleSuggestionState): { id: string; nextId: number } {
  let n = Math.max(1, state.nextId ?? 1);
  const used = new Set((state.suggestions ?? []).map((row) => row.id));
  while (used.has(`r${n}`)) n++;
  return { id: `r${n}`, nextId: n + 1 };
}

/** Whether a clustering run is due (once a day). */
export function slackRuleRunDue(lastRun: string | undefined, now: number): boolean {
  const at = lastRun ? Date.parse(lastRun) : NaN;
  return !Number.isFinite(at) || now - at >= SLACK_RULE_RUN_INTERVAL_MS;
}

// ---------------------------------------------------------------------------------------------
// Slack

/** The post proposing a rule in the reviewer's channel. */
export function formatSlackRuleSuggestionPost(
  suggestion: SlackRuleSuggestion,
  mention = "@Locus",
): string {
  const repo = suggestion.repo.split("/").slice(1).join("/");
  const kind =
    suggestion.kind === "semgrep"
      ? "a Semgrep rule"
      : suggestion.kind === "eslint"
        ? "a lint rule"
        : "a REVIEW.md rule";
  const examples = suggestion.examples
    .slice(0, 3)
    .map((row) => `• ${row.pr} \`${row.path}\`: ${clip(row.body, 160)}`);
  const body =
    suggestion.kind === "semgrep"
      ? `\`\`\`${suggestion.content.trimEnd()}\`\`\``
      : suggestion.kind === "eslint"
        ? `> ${suggestion.rule}\n\`\`\`${suggestion.snippet ?? ""}\`\`\``
        : `> ${suggestion.rule}`;
  return [
    `:straight_ruler: *Rule suggestion ${suggestion.id}* for ${repo}: reviews confirmed this on ${suggestion.prs} PRs, so ${kind} could catch it without a review.`,
    ...examples,
    body,
    `Say \`${mention} add rule ${suggestion.id}\` (or \`${mention} add it\` in this thread) to open a PR adding it to \`${suggestion.path}\`, or \`${mention} dismiss rule ${suggestion.id}\`.`,
  ].join("\n");
}

/** `@Locus add rule r3`, `@Locus dismiss rule r3`, `@Locus add it` (in a suggestion's thread). */
export interface SlackRuleCommand {
  action: "add" | "dismiss";
  /** Undefined for "add it" / "dismiss it": the suggestion whose post the thread is. */
  id?: string;
}

/**
 * The rule command in `text` when it starts with a mention of the reviewer: `add rule r3`,
 * `add r3`, `dismiss rule r3`, `skip rule r3`, `add it`, `add this rule`, `dismiss it`. Undefined
 * for anything else, so other handling sees it.
 */
export function parseSlackRuleCommand(
  text: string | undefined,
  mentionIds: string[],
): SlackRuleCommand | undefined {
  if (!text) return undefined;
  const lead = /^\s*<@([A-Z0-9]+)(?:\|[^>]*)?>[\s,:;]*/.exec(text);
  if (!lead || !mentionIds.filter(Boolean).includes(lead[1]!)) return undefined;
  const rest = text
    .slice(lead[0].length)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!]+$/, "")
    .replace(/[\s,]+(?:please|pls|thanks|thank you)$/i, "")
    .trim();
  const match =
    /^(add|accept|approve|dismiss|reject|skip|drop)\s+(?:(?:the\s+)?(?:rule\s+)?(r\d{1,5})|(?:it|this(?:\s+rule)?|that(?:\s+rule)?|the\s+rule))$/i.exec(
      rest,
    );
  if (!match) return undefined;
  const verb = match[1]!.toLowerCase();
  const action = verb === "add" || verb === "accept" || verb === "approve" ? "add" : "dismiss";
  return { action, ...(match[2] ? { id: match[2].toLowerCase() } : {}) };
}
