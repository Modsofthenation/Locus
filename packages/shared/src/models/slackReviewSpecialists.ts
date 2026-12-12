/**
 * Specialist passes (`specialistPasses`, off by default): besides the main review, a large or
 * risky PR gets a few extra focused reviews (security, concurrency, contracts, tests by default;
 * iac, privacy and performance when listed). A pass with relevance globs (`iac`) only runs when a
 * changed file matches them. Each is a
 * full review call with the same clone and tools; only the user message differs, so the cached
 * system prompt is shared. Their findings are merged with the main pass here: findings on the
 * same file and nearby lines that say much the same are kept once, at the highest severity and
 * confidence, with the passes that agreed. Pure helpers; `apps/server/src/slack/reviewSpecialists.ts`
 * runs the passes.
 */
import type { PullFile } from "./repo.js";
import {
  compareSlackFindings,
  DEFAULT_REVIEW_IGNORE_GLOBS,
  reviewPathMatchesGlob,
  slackConfidenceRank,
  slackFindingSimilarity,
  type SlackReviewComment,
  type SlackReviewConfidence,
  type SlackReviewResult,
  type SlackReviewSeverity,
} from "./slackReviewer.js";

export const SLACK_SPECIALIST_PASSES = [
  "security",
  "concurrency",
  "contracts",
  "tests",
  "iac",
  "privacy",
  "performance",
] as const;
export type SlackSpecialistPass = (typeof SLACK_SPECIALIST_PASSES)[number];
/** Default `specialistPassesList`: the original four. `iac`, `privacy` and `performance` are opt-in. */
export const DEFAULT_SLACK_SPECIALIST_PASSES: readonly SlackSpecialistPass[] = [
  "security",
  "concurrency",
  "contracts",
  "tests",
];

/**
 * Changed files that make a pass relevant. A pass listed here runs only when a changed, not
 * ignored, file matches one of its globs (unless `specialistWhen.relevantOnly` is false, or
 * `specialistWhen.passPaths` replaces the globs). A pass not listed is relevant to every PR.
 */
export const SLACK_SPECIALIST_RELEVANT_PATHS: Partial<Record<SlackSpecialistPass, string[]>> = {
  iac: [
    "**/*.tf",
    "**/*.tfvars",
    "**/*.hcl",
    "**/k8s/**",
    "**/kubernetes/**",
    "**/helm/**",
    "**/charts/**",
    "**/Chart.yaml",
    "**/values*.yaml",
    "**/templates/**/*.yaml",
    "**/kustomization.yaml",
    "**/cloudformation/**",
    "**/*.template.json",
    "**/*.template.yaml",
    "**/cdk.json",
    "**/cdk*/**",
    "**/Dockerfile*",
    "**/*.dockerfile",
    "**/docker-compose*.yml",
    "**/docker-compose*.yaml",
    "**/compose.yaml",
    ".github/workflows/**",
    ".github/actions/**",
  ],
};
/** The main review, as it is named in a finding's `passes`. */
export const SLACK_MAIN_PASS = "main";

/** Passes run at once. */
export const SLACK_SPECIALIST_CONCURRENCY = 2;

/** When specialist passes run: every condition set must hold; an empty object always matches. */
export interface SlackSpecialistWhen {
  /** Added + deleted lines in reviewable files, at least this. */
  minDiffLines?: number;
  /** Added + deleted lines in reviewable files, at most this. */
  maxDiffLines?: number;
  /** A changed, not ignored, file matches one of these globs. */
  paths?: string[];
  /**
   * Skip a pass with relevance globs (`SLACK_SPECIALIST_RELEVANT_PATHS`, or `passPaths`) when no
   * changed file matches them. Default true; false runs every listed pass.
   */
  relevantOnly?: boolean;
  /** Per pass, globs that replace its default relevance globs; `[]` makes it relevant to every PR. */
  passPaths?: Partial<Record<SlackSpecialistPass, string[]>>;
}

/** Default `specialistWhen`: PRs of 200 changed lines or more. */
export const DEFAULT_SLACK_SPECIALIST_WHEN: SlackSpecialistWhen = { minDiffLines: 200 };

/** What each pass looks for, in the user message. */
export const SLACK_SPECIALIST_FOCUS: Record<SlackSpecialistPass, string> = {
  security:
    "security: authentication and authorization checks, injection (SQL, shell, path, template), secrets in code or logs, unsafe deserialization, SSRF, missing input validation, and data one tenant or user could read or change for another.",
  concurrency:
    "concurrency and state: races, check-then-act, async ordering and missing awaits, shared mutable state, retries and timeouts, idempotency, cancellation, locks, and state left inconsistent after a failure.",
  contracts:
    "contracts and compatibility: every caller of a changed or removed function, type, export, route, event, schema, migration or config key still matches; API, wire and storage formats stay compatible; defaults and error shapes didn't change silently.",
  tests:
    "tests: changed behaviour with no test, tests that no longer test what they claim, assertions that can't fail, missing edge and error cases, and fixtures or mocks that hide the bug.",
  iac: "infrastructure as code (Terraform/OpenTofu, Kubernetes manifests and Helm charts, CloudFormation/CDK, Dockerfiles, GitHub Actions workflows): over-broad IAM or RBAC, public exposure (0.0.0.0/0, public buckets, open ports), changes that force resource replacement or data loss (renamed resources, changed immutable fields, force_destroy, deletion protection off), missing resource limits and requests, unpinned images and actions, secrets in plain env or variables, and state and backend changes.",
  privacy:
    "privacy and personal data: emails, names, addresses, phone numbers, IP addresses, tokens, health or payment data written to logs, analytics or telemetry events, error reports, caches or new storage; retention and deletion paths for that data; data sent to third parties; and missing consent checks or redaction.",
  performance:
    "performance: N+1 queries, unbounded loops, queries and pagination, extra work in hot paths and render loops, new queries with no index to serve them, synchronous I/O on request paths, large allocations and copies, and missing caching or cache invalidation bugs.",
};

/** Known pass names (any case), once each, in the order given. Not a list: the default four. */
export function parseSlackSpecialistPasses(raw: unknown): SlackSpecialistPass[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SLACK_SPECIALIST_PASSES];
  const out: SlackSpecialistPass[] = [];
  for (const row of raw) {
    const name = typeof row === "string" ? row.trim().toLowerCase() : "";
    if ((SLACK_SPECIALIST_PASSES as readonly string[]).includes(name)) {
      const pass = name as SlackSpecialistPass;
      if (!out.includes(pass)) out.push(pass);
    }
  }
  return out;
}

function lines(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.min(1_000_000, Math.round(n)) : undefined;
}

function globs(raw: unknown): string[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((row): row is string => typeof row === "string")
    .map((row) => row.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 40);
}

/** `{ minDiffLines?, maxDiffLines?, paths?, relevantOnly?, passPaths? }`; not an object: the default. */
export function parseSlackSpecialistWhen(raw: unknown): SlackSpecialistWhen {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SLACK_SPECIALIST_WHEN };
  }
  const value = raw as Record<string, unknown>;
  const minDiffLines = lines(value.minDiffLines);
  const maxDiffLines = lines(value.maxDiffLines);
  const paths = globs(value.paths).slice(0, 20);
  const passPaths: Partial<Record<SlackSpecialistPass, string[]>> = {};
  if (value.passPaths && typeof value.passPaths === "object" && !Array.isArray(value.passPaths)) {
    for (const [key, rows] of Object.entries(value.passPaths as Record<string, unknown>)) {
      const name = key.trim().toLowerCase();
      if ((SLACK_SPECIALIST_PASSES as readonly string[]).includes(name) && Array.isArray(rows)) {
        passPaths[name as SlackSpecialistPass] = globs(rows);
      }
    }
  }
  return {
    ...(minDiffLines !== undefined ? { minDiffLines } : {}),
    ...(maxDiffLines !== undefined ? { maxDiffLines } : {}),
    ...(paths.length ? { paths } : {}),
    ...(value.relevantOnly === false ? { relevantOnly: false } : {}),
    ...(Object.keys(passPaths).length ? { passPaths } : {}),
  };
}

function changedLines(patch: string | undefined): number {
  if (!patch) return 0;
  let n = 0;
  for (const row of patch.split("\n")) {
    if (
      (row.startsWith("+") && !row.startsWith("+++")) ||
      (row.startsWith("-") && !row.startsWith("---"))
    ) {
      n++;
    }
  }
  return n;
}

/** The globs that make `pass` relevant, or undefined when it is relevant to every PR. */
export function slackSpecialistRelevantPaths(
  pass: SlackSpecialistPass,
  when: SlackSpecialistWhen | undefined,
): string[] | undefined {
  const paths = when?.passPaths?.[pass] ?? SLACK_SPECIALIST_RELEVANT_PATHS[pass];
  return paths?.length ? paths : undefined;
}

/**
 * Whether specialist passes run on this PR, and which. They need `specialistPasses`, at least one
 * pass in `specialistPassesList`, and `specialistWhen` to hold for the reviewable files (the
 * built-in ignore list and `ignorePaths` don't count). A pass with relevance globs is left out
 * (`irrelevant`) when no reviewable file matches them, unless `relevantOnly` is false. `reason`
 * says why not, for the trace.
 */
export function slackSpecialistGate(
  reviewer: {
    specialistPasses?: boolean;
    specialistPassesList?: SlackSpecialistPass[];
    specialistWhen?: SlackSpecialistWhen;
    ignorePaths?: string[];
  },
  files: Array<Pick<PullFile, "path" | "patch">>,
): {
  run: boolean;
  passes: SlackSpecialistPass[];
  diffLines: number;
  reason?: string;
  /** Listed passes left out because no changed file is relevant to them. */
  irrelevant?: SlackSpecialistPass[];
} {
  const listed = reviewer.specialistPassesList ?? [...DEFAULT_SLACK_SPECIALIST_PASSES];
  const ignore = [...DEFAULT_REVIEW_IGNORE_GLOBS, ...(reviewer.ignorePaths ?? [])];
  const kept = files.filter((row) => !ignore.some((glob) => reviewPathMatchesGlob(row.path, glob)));
  const diffLines = kept.reduce((sum, row) => sum + changedLines(row.patch), 0);
  const when = reviewer.specialistWhen ?? DEFAULT_SLACK_SPECIALIST_WHEN;
  const irrelevant =
    when.relevantOnly === false
      ? []
      : listed.filter((pass) => {
          const paths = slackSpecialistRelevantPaths(pass, when);
          return (
            paths !== undefined &&
            !kept.some((file) => paths.some((glob) => reviewPathMatchesGlob(file.path, glob)))
          );
        });
  const passes = listed.filter((pass) => !irrelevant.includes(pass));
  const extra = irrelevant.length ? { irrelevant } : {};
  if (!reviewer.specialistPasses) return { run: false, passes, diffLines, reason: "off", ...extra };
  if (!listed.length) return { run: false, passes, diffLines, reason: "no passes chosen" };
  if (when.minDiffLines !== undefined && diffLines < when.minDiffLines) {
    return {
      run: false,
      passes,
      diffLines,
      reason: `${diffLines} changed lines, under ${when.minDiffLines}`,
    };
  }
  if (when.maxDiffLines !== undefined && diffLines > when.maxDiffLines) {
    return {
      run: false,
      passes,
      diffLines,
      reason: `${diffLines} changed lines, over ${when.maxDiffLines}`,
    };
  }
  if (
    when.paths?.length &&
    !kept.some((file) => when.paths!.some((glob) => reviewPathMatchesGlob(file.path, glob)))
  ) {
    return { run: false, passes, diffLines, reason: "no changed file matches its paths" };
  }
  if (!passes.length) {
    return {
      run: false,
      passes,
      diffLines,
      reason: `no changed file is relevant to ${irrelevant.join(", ")}`,
      ...extra,
    };
  }
  return { run: true, passes, diffLines, ...extra };
}

/**
 * The addendum one pass appends to the review's user message. The system prompt is the review's
 * own, unchanged, so the provider's prompt cache is shared across passes.
 */
export function buildSlackSpecialistAddendum(pass: SlackSpecialistPass): string {
  return [
    `This is a focused second pass over the same pull request. Another pass reviews it in general; you look only at ${SLACK_SPECIALIST_FOCUS[pass]}`,
    "Report only findings in this focus, and only ones you can tie to the code. If you find none, return an empty comments list. Use the same JSON reply format. Leave out risk, walkthrough, test_plan and previous: the general pass gives them.",
  ].join("\n");
}

/** Lines apart that still count as the same place. */
const SLACK_SPECIALIST_NEAR = 3;
/** Wording overlap for two findings in the same place to count as one. */
const SLACK_SPECIALIST_SIMILAR = 0.3;
/** Wording overlap for findings without a line, or a few lines apart, to count as one. */
const SLACK_SPECIALIST_SIMILAR_LOOSE = 0.5;

function range(row: SlackReviewComment): [number, number] {
  return [row.startLine ?? row.line, row.line];
}

function normalized(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Two findings are the same concern: same file, and on overlapping lines with similar wording or
 * the same category, or within a few lines (or both without a line) with closer wording.
 */
export function slackSameFinding(a: SlackReviewComment, b: SlackReviewComment): boolean {
  if (a.path !== b.path) return false;
  const similar = slackFindingSimilarity(a.body, b.body);
  const same = normalized(a.body) === normalized(b.body);
  if (!a.line || !b.line) {
    return !a.line && !b.line && (same || similar >= SLACK_SPECIALIST_SIMILAR_LOOSE);
  }
  const [a0, a1] = range(a);
  const [b0, b1] = range(b);
  const gap = Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));
  if (gap === 0) {
    return (
      same || similar >= SLACK_SPECIALIST_SIMILAR || (!!a.category && a.category === b.category)
    );
  }
  return gap <= SLACK_SPECIALIST_NEAR && (same || similar >= SLACK_SPECIALIST_SIMILAR_LOOSE);
}

const CONFIDENCE_UP: Record<SlackReviewConfidence, SlackReviewConfidence> = {
  low: "medium",
  medium: "high",
  high: "high",
};
const SEVERITIES: SlackReviewSeverity[] = ["blocker", "major", "minor", "nit"];
const CONFIDENCES: SlackReviewConfidence[] = ["high", "medium", "low"];

/**
 * Merge the main review with its specialist passes. Every finding is tagged with the passes that
 * raised it (`passes`). Findings that `slackSameFinding` pairs are kept once: the most severe,
 * then most sure, one's text and range, at the highest severity and confidence of the group; when
 * two or more passes raised it, its confidence goes up one level. The verdict is the strictest
 * (settling derives it again anyway); summary, earlier-finding status and triage come from the
 * main pass. `agreed` counts merged findings two or more passes raised.
 */
export function mergeSlackSpecialistResults(
  main: SlackReviewResult,
  passes: Array<{ pass: SlackSpecialistPass; result: SlackReviewResult }>,
): { result: SlackReviewResult; agreed: number; merged: number } {
  const tagged: SlackReviewComment[] = [
    ...main.comments.map((row) => ({ ...row, passes: [SLACK_MAIN_PASS] })),
    ...passes.flatMap(({ pass, result }) =>
      result.comments.map((row) => ({ ...row, passes: [pass] })),
    ),
  ];
  const groups: SlackReviewComment[][] = [];
  for (const row of tagged) {
    const group = groups.find((rows) => rows.some((old) => slackSameFinding(old, row)));
    if (group) group.push(row);
    else groups.push([row]);
  }
  let agreed = 0;
  let merged = 0;
  const comments = groups.map((group) => {
    if (group.length === 1) return group[0]!;
    merged += group.length - 1;
    const best = [...group].sort(compareSlackFindings)[0]!;
    const names = [...new Set(group.flatMap((row) => row.passes ?? []))];
    const severity = SEVERITIES.find((level) => group.some((row) => row.severity === level))!;
    let confidence = CONFIDENCES[Math.min(...group.map((row) => slackConfidenceRank(row)))]!;
    if (names.length >= 2) {
      agreed++;
      confidence = CONFIDENCE_UP[confidence];
    }
    const suggestion =
      best.suggestion ?? group.find((row) => row.suggestion !== undefined)?.suggestion;
    const category = best.category ?? group.find((row) => row.category)?.category;
    return {
      ...best,
      severity,
      confidence,
      ...(category ? { category } : {}),
      ...(suggestion !== undefined ? { suggestion } : {}),
      passes: names,
    };
  });
  const rank = { approve: 0, comment: 1, request_changes: 2 } as const;
  const verdict = [main, ...passes.map((row) => row.result)].reduce<SlackReviewResult["verdict"]>(
    (worst, row) => (rank[row.verdict] > rank[worst] ? row.verdict : worst),
    main.verdict,
  );
  return { result: { ...main, verdict, comments }, agreed, merged };
}

/** "3 specialist passes" for the usage line, with what was skipped or failed. */
export function formatSlackSpecialistNote(input: {
  ran: SlackSpecialistPass[];
  failed?: SlackSpecialistPass[];
  skipped?: SlackSpecialistPass[];
  capped?: boolean;
}): string {
  const ok = input.ran.length - (input.failed?.length ?? 0);
  const parts = [`${ok} specialist ${ok === 1 ? "pass" : "passes"}`];
  if (input.failed?.length) parts.push(`${input.failed.join(", ")} failed`);
  if (input.skipped?.length) {
    parts.push(`${input.skipped.join(", ")} skipped${input.capped ? " at the cost cap" : ""}`);
  }
  return parts.length > 1 ? `${parts[0]} (${parts.slice(1).join("; ")})` : parts[0]!;
}
