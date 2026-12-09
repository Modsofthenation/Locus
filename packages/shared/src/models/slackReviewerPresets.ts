/**
 * Slack PR reviewer presets: named bundles of existing settings (Reviews → Reviewers → Preset).
 * Applying one only patches the reviewer's config; nothing else remembers which preset was used,
 * and every field stays editable afterwards. Pure helpers.
 */
import type { SlackReviewCategory, SlackReviewer } from "./slackReviewer.js";

export const SLACK_REVIEWER_PRESETS = [
  "low-noise",
  "strict-security",
  "budget",
  "thorough",
] as const;
export type SlackReviewerPreset = (typeof SLACK_REVIEWER_PRESETS)[number];

export const SLACK_REVIEWER_PRESET_INFO: Record<
  SlackReviewerPreset,
  { label: string; description: string }
> = {
  "low-noise": {
    label: "Low noise",
    description:
      "Only major and blocker findings the model is fairly sure of, no style, at most 5.",
  },
  "strict-security": {
    label: "Strict security",
    description:
      "Security-focused instructions, minor findings and up, a security pass on large PRs, every finding double-checked.",
  },
  budget: {
    label: "Budget",
    description:
      "No checkout, no extra passes, other repos or open-PR overlap, smaller diff and reply, serious findings checked, $0.25 per review.",
  },
  thorough: {
    label: "Thorough",
    description:
      "More lookups in the checkout, larger diffs split in parts, specialist passes on large PRs, uses checked in the other linked repos, overlaps with other open PRs, uncertain findings checked.",
  },
};

/** Appended to the prompt by `strict-security` (once: applying again doesn't repeat it). */
export const SLACK_REVIEWER_SECURITY_ADDENDUM =
  "Security review: check every change for injection (SQL, shell, template, path), missing or " +
  "weakened authentication and authorization checks, secrets or tokens in code or logs, unsafe " +
  "deserialization, SSRF and open redirects, and missing input validation at trust boundaries. " +
  "Report a security issue even when it is minor.";

/** The fields a preset sets, from the reviewer it is applied to. */
export type SlackReviewerPresetPatch = Partial<
  Pick<
    SlackReviewer,
    | "prompt"
    | "minSeverity"
    | "minConfidence"
    | "skipCategories"
    | "maxComments"
    | "cloneRepo"
    | "maxToolRounds"
    | "verifyFindings"
    | "verifyScope"
    | "verifyToolRounds"
    | "maxCostUsd"
    | "maxDiffChars"
    | "maxOutputTokens"
    | "unlimitedTokens"
    | "splitLargePrs"
    | "ciLogs"
    | "specialistPasses"
    | "specialistPassesList"
    | "answerToolRounds"
    | "crossRepoImpact"
    | "overlapCheck"
  >
>;

function withCategory(list: readonly SlackReviewCategory[], add: SlackReviewCategory) {
  return list.includes(add) ? [...list] : [...list, add];
}

export function isSlackReviewerPreset(value: unknown): value is SlackReviewerPreset {
  return typeof value === "string" && (SLACK_REVIEWER_PRESETS as readonly string[]).includes(value);
}

/** What `preset` changes on `reviewer`, before dropping fields that already match. */
export function slackReviewerPresetPatch(
  reviewer: SlackReviewer,
  preset: SlackReviewerPreset,
): SlackReviewerPresetPatch {
  switch (preset) {
    case "low-noise":
      return {
        minSeverity: "major",
        minConfidence: "medium",
        skipCategories: withCategory(reviewer.skipCategories, "style"),
        maxComments: 5,
        verifyFindings: true,
        verifyScope: "serious",
      };
    case "strict-security": {
      const prompt = reviewer.prompt.includes(SLACK_REVIEWER_SECURITY_ADDENDUM)
        ? reviewer.prompt
        : [reviewer.prompt.trimEnd(), SLACK_REVIEWER_SECURITY_ADDENDUM]
            .filter(Boolean)
            .join("\n\n");
      return {
        prompt,
        minSeverity: "minor",
        minConfidence: "low",
        skipCategories: reviewer.skipCategories.filter((row) => row !== "security"),
        cloneRepo: true,
        verifyFindings: true,
        verifyScope: "all",
        // A security pass on the PRs `specialistWhen` picks, besides any passes already chosen.
        specialistPasses: true,
        specialistPassesList: reviewer.specialistPasses
          ? reviewer.specialistPassesList.includes("security")
            ? [...reviewer.specialistPassesList]
            : ["security", ...reviewer.specialistPassesList]
          : ["security"],
      };
    }
    case "budget":
      return {
        cloneRepo: false,
        verifyFindings: true,
        verifyScope: "serious",
        verifyToolRounds: 0,
        maxCostUsd: reviewer.maxCostUsd > 0 ? Math.min(reviewer.maxCostUsd, 0.25) : 0.25,
        maxDiffChars: Math.min(reviewer.maxDiffChars, 24_000),
        maxOutputTokens: Math.min(reviewer.maxOutputTokens, 1_536),
        maxComments: Math.min(reviewer.maxComments, 6),
        unlimitedTokens: false,
        splitLargePrs: false,
        ciLogs: false,
        specialistPasses: false,
        answerToolRounds: 0,
        crossRepoImpact: { ...reviewer.crossRepoImpact, enabled: false },
        overlapCheck: { ...reviewer.overlapCheck, enabled: false },
      };
    case "thorough":
      return {
        cloneRepo: true,
        maxToolRounds: Math.max(reviewer.maxToolRounds, 24),
        verifyFindings: true,
        verifyScope: "uncertain",
        verifyToolRounds: Math.max(reviewer.verifyToolRounds, 6),
        maxDiffChars: Math.max(reviewer.maxDiffChars, 96_000),
        maxOutputTokens: Math.max(reviewer.maxOutputTokens, 4_096),
        maxComments: Math.max(reviewer.maxComments, 12),
        splitLargePrs: true,
        specialistPasses: true,
        crossRepoImpact: { ...reviewer.crossRepoImpact, enabled: true },
        overlapCheck: { ...reviewer.overlapCheck, enabled: true },
      };
  }
}

/** One field a preset would change. Values are display text. */
export interface SlackReviewerPresetChange {
  field: keyof SlackReviewerPresetPatch;
  from: string;
  to: string;
}

function show(field: keyof SlackReviewerPresetPatch, value: unknown): string {
  if (field === "prompt") {
    const text = String(value ?? "");
    return text ? `${text.length.toLocaleString("en-US")} characters` : "empty";
  }
  if (field === "maxCostUsd") return Number(value) > 0 ? `$${Number(value)}` : "no cap";
  if (field === "crossRepoImpact" || field === "overlapCheck") {
    return (value as { enabled?: boolean } | undefined)?.enabled ? "on" : "off";
  }
  if (Array.isArray(value)) return value.length ? value.join(", ") : "none";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "number") return value.toLocaleString("en-US");
  return String(value);
}

/** The fields `preset` would change on `reviewer`, with before and after, in a stable order. */
export function slackReviewerPresetDiff(
  reviewer: SlackReviewer,
  preset: SlackReviewerPreset,
): SlackReviewerPresetChange[] {
  const patch = slackReviewerPresetPatch(reviewer, preset);
  const out: SlackReviewerPresetChange[] = [];
  for (const field of Object.keys(patch) as Array<keyof SlackReviewerPresetPatch>) {
    const before = reviewer[field];
    const after = patch[field];
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    out.push({ field, from: show(field, before), to: show(field, after) });
  }
  return out;
}

/** `reviewer` with `preset`'s settings. Every other field is kept. */
export function applySlackReviewerPreset(
  reviewer: SlackReviewer,
  preset: SlackReviewerPreset,
): SlackReviewer {
  return { ...reviewer, ...slackReviewerPresetPatch(reviewer, preset) };
}
