/**
 * Slack and forge text for a review: the review body, finding lines, status templates, outcome
 * reactions and the usage line. Re-exported from `./slackReviewer.ts`.
 */
import {
  SLACK_REVIEW_REACTION_PRESETS,
  slackReviewReactionFor,
  type SlackReviewReactionMap,
} from "./slackReviewReactions.js";
import { formatTokenCount } from "../contextWindow.js";
import type {
  SlackFindingProof,
  SlackReviewComment,
  SlackReviewResult,
} from "./slackReviewResult.js";
import type { SlackReviewerForgeMode, SlackReviewSeverity } from "./slackReviewerConfig.js";
import type { SlackPriorFinding } from "./slackReviewPrompt.js";
import type { SlackReviewOutcome } from "./slackReviewRequests.js";

/** Append the Locus version as a Slack message footer when enabled. */
export function formatSlackReviewerMessage(
  text: string,
  includeVersion: boolean,
  version: string,
): string {
  return includeVersion ? `${text}\n\n_Locus v${version}_` : text;
}

/**
 * "Resolved 2 of 3 earlier findings. " for the `{progress}` placeholder, or "" on a first review.
 * Earlier findings the model did not mention count as open: unconfirmed is not fixed.
 */
export function formatSlackRereviewProgress(
  priorCount: number,
  previous: SlackReviewResult["previous"],
): string {
  if (!priorCount) return "";
  const resolved = (previous ?? []).filter((row) => row.resolved && row.id <= priorCount).length;
  if (resolved === priorCount) {
    return priorCount === 1
      ? "The earlier finding is resolved. "
      : `All ${priorCount} earlier findings are resolved. `;
  }
  return `Resolved ${resolved} of ${reviewPlural(priorCount, "earlier finding")}. `;
}

/**
 * The review's top-level PR comment. Plain Markdown only (no HTML such as `<sub>`): Bitbucket,
 * Azure DevOps and some self-hosted forges print HTML tags as text.
 *
 *     **Locus review: 2 findings** (1 major, 1 minor)
 *
 *     Resolved 1 of 2 earlier findings. <summary>
 *
 *     - **#1 · major** `src/a.ts:12`
 *       What is wrong and why.
 *
 *     ---
 *     _Automated review by Locus (model) of acme/api#7 at abc1234._
 *     _Reply "won't fix #n" in the Slack thread to dismiss a finding._
 */
export function formatSlackReviewBody(input: {
  summary: string;
  general: SlackReviewComment[];
  /** One line, or several shown as separate lines under the rule. */
  footer: string | string[];
  /** Follow-up reviews: "Resolved 2 of 3 earlier findings." before the summary. */
  progress?: string;
  /** Every finding in this review, inline ones included. Defaults to `general`. */
  findings?: SlackReviewComment[];
  /** Extra Markdown sections after the findings, before the footer (triage). */
  sections?: string[];
}): string {
  const all = input.findings ?? input.general;
  const parts = [slackReviewHeading(all)];
  const lead = [input.progress?.trim(), input.summary.trim()].filter(Boolean).join(" ");
  if (lead) parts.push(lead);
  if (input.general.length) {
    // Some findings sit on diff lines as their own comments; say what this list is.
    const label = input.general.length < all.length ? "**Not on a changed line:**\n\n" : "";
    parts.push(label + input.general.map(formatSlackReviewBodyFinding).join("\n"));
  }
  for (const section of input.sections ?? []) if (section.trim()) parts.push(section.trim());
  const footer = (Array.isArray(input.footer) ? input.footer : [input.footer])
    .map((line) => line.trim().replace(/[.\s]+$/, ""))
    .filter(Boolean)
    .map((line) => `_${line}._`);
  if (footer.length) parts.push(`---\n${footer.join("\n")}`);
  return parts.join("\n\n");
}

function slackReviewHeading(findings: SlackReviewComment[]): string {
  if (!findings.length) return "**Locus review: no issues found**";
  const order: SlackReviewSeverity[] = ["blocker", "major", "minor", "nit"];
  const counts = order
    .map(
      (severity) => [severity, findings.filter((row) => row.severity === severity).length] as const,
    )
    .filter(([, n]) => n > 0)
    .map(([severity, n]) => `${n} ${severity}`)
    .join(", ");
  return `**Locus review: ${reviewPlural(findings.length, "finding")}** (${counts})`;
}

/** `path:12`, `path:10-12` for a range, or `path` with no line; backticks made safe. */
export function slackFindingWhere(
  row: Pick<SlackReviewComment, "path" | "line" | "startLine">,
): string {
  const lines = row.line ? `:${row.startLine ? `${row.startLine}-` : ""}${row.line}` : "";
  return `${row.path}${lines}`.replace(/`/g, "'");
}

/** Marker on a finding a test in the sandbox reproduced (`proveFindings`). */
export const SLACK_REPRODUCED_TAG = "✅ reproduced";

/**
 * Tags shown after the severity: the category, "low confidence" when the model was unsure, and
 * "✅ reproduced" when a test in the sandbox showed the problem.
 */
export function slackFindingTags(
  row: Pick<SlackReviewComment, "category" | "confidence" | "proof">,
): string[] {
  return [
    row.category ?? "",
    row.confidence === "low" ? "low confidence" : "",
    row.proof?.status === "reproduced" ? SLACK_REPRODUCED_TAG : "",
  ].filter(Boolean);
}

/** A fence longer than any backtick run in `text`, so the text can't close it. */
export function slackCodeFence(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * The failing test under a finding on the forge: a collapsed block on GitHub and GitLab, plain
 * Markdown elsewhere and in the review body (some forges print HTML as text). Empty unless the
 * finding was reproduced and there is a test text or output to show.
 */
export function formatSlackProofBlock(
  proof: SlackFindingProof | undefined,
  style: "github" | "gitlab" | "plain",
): string {
  if (proof?.status !== "reproduced" || !proof.test) return "";
  const test = proof.test;
  const run = `${test.cwd ? `cd ${test.cwd} && ` : ""}${test.command}`.replace(/`/g, "'");
  const code = (test.content ?? test.output ?? "").trim();
  if (!code) return "";
  const fence = slackCodeFence(code);
  const label = test.content
    ? `Failing test \`${test.path.replace(/`/g, "'")}\` (\`${run}\`)`
    : `Failing run (\`${run}\`)`;
  const block = `${fence}\n${code}\n${fence}`;
  return style === "plain"
    ? `${label}:\n\n${block}`
    : `<details><summary>${label}</summary>\n\n${block}\n\n</details>`;
}

/** `- **#1 · major · bug** \`path:line\`` with the finding text indented under it. */
function formatSlackReviewBodyFinding(row: SlackReviewComment): string {
  const where = slackFindingWhere(row);
  const head = `- **${[row.id ? `#${row.id}` : "", row.severity, ...slackFindingTags(row)].filter(Boolean).join(" · ")}** \`${where}\``;
  const proof = formatSlackProofBlock(row.proof, "plain");
  const body = [row.body.trim(), proof]
    .filter(Boolean)
    .join("\n\n")
    .split("\n")
    .map((line) => (line.trim() ? `  ${line}` : ""))
    .join("\n");
  return body ? `${head}\n${body}` : head;
}

/**
 * One inline comment. A suggestion becomes a forge suggestion block (`github`: ```suggestion,
 * which replaces the comment's lines; `gitlab`: ```suggestion:-N+0, N lines above the commented
 * one); other forges show it as a plain code block.
 */
export function formatSlackReviewComment(
  row: SlackReviewComment,
  forge: "github" | "gitlab" | "plain" = "github",
): string {
  const label = [row.id ? `#${row.id}` : "", row.severity, ...slackFindingTags(row)]
    .filter(Boolean)
    .join(" · ");
  const proof = formatSlackProofBlock(row.proof, forge);
  const head = `**${label}**: ${row.body}${proof ? `\n\n${proof}` : ""}`;
  if (row.suggestion === undefined) return head;
  const above = row.startLine && row.startLine < row.line ? row.line - row.startLine : 0;
  const fence =
    forge === "github"
      ? "```suggestion"
      : forge === "gitlab"
        ? `\`\`\`suggestion:-${above}+0`
        : "```";
  return `${head}\n\n${forge === "plain" ? "Suggested fix:\n" : ""}${fence}\n${row.suggestion}\n\`\`\``;
}

const SLACK_FINDING_LINE_MAX = 160;

/**
 * `{findings}` for the Slack reply: a numbered list (with a leading newline) so people can answer
 * "won't fix #2", or "" when there are none.
 */
export function formatSlackReviewFindings(findings: SlackReviewComment[]): string {
  if (!findings.length) return "";
  const rows = findings.map((row, i) => `${row.id ?? i + 1}. ${slackFindingRow(row)}`);
  return `\n${rows.join("\n")}`;
}

/**
 * `{findings}` on a part's `partDone` line (`postPartFindings`): a bulleted list (with a leading
 * newline), or "" when there are none. Bullets, not numbers: "won't fix #n" refers to the final
 * reply's merged list.
 */
export function formatSlackPartFindings(findings: SlackReviewComment[]): string {
  if (!findings.length) return "";
  return `\n${findings.map((row) => `• ${slackFindingRow(row)}`).join("\n")}`;
}

/** One finding on one line: severity, tags, where, and the body shortened and escaped. */
function slackFindingRow(row: SlackReviewComment): string {
  const body = row.body.replace(/\s+/g, " ").trim();
  const short =
    body.length > SLACK_FINDING_LINE_MAX ? `${body.slice(0, SLACK_FINDING_LINE_MAX - 1)}…` : body;
  // Slack link syntax in the model's text would turn into links: `<` and `>` are escaped.
  const safe = short.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const tags = slackFindingTags(row);
  return `*${row.severity}*${tags.length ? ` _${tags.join(", ")}_` : ""} \`${slackFindingWhere(row)}\` ${safe}`;
}

/** `{dismissed}`: "#2 (`src/a.ts:12`)" or "#1 (`a.ts:3`) and #3 (`b.ts`)". */
export function formatSlackDismissed(rows: Array<SlackPriorFinding & { id: number }>): string {
  const items = rows.map(
    (row) => `#${row.id} (\`${row.path.replace(/`/g, "'")}${row.line ? `:${row.line}` : ""}\`)`,
  );
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** `{name}` substitution; unknown names are left as written. */
export function renderSlackReviewerTemplate(
  template: string,
  vars: Record<string, string | number | undefined>,
): string {
  return template
    .replace(/\{(\w+)\}/g, (whole, name: string) => {
      const value = vars[name];
      return value === undefined ? whole : String(value);
    })
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

/** The exact text a reviewer posts for one status line: `{pr}` becomes a Slack link. */
export function renderSlackReviewerStatus(
  template: string,
  pr: { url: string; label: string },
  vars: Record<string, string | number | undefined> = {},
): string {
  return renderSlackReviewerTemplate(template, {
    pr: `<${pr.url}|${pr.label}>`,
    url: pr.url,
    // Only a review that found clashes with other open PRs fills `{overlaps}`.
    overlaps: "",
    ...vars,
  });
}

/**
 * Final outcomes a reviewer can post, given what it does on the PR. Approve and request changes
 * only exist in verdict mode; the others report a clean review as "no issues".
 */
export function slackReviewOutcomesFor(forgeMode: SlackReviewerForgeMode): SlackReviewOutcome[] {
  return forgeMode === "verdict"
    ? ["commented", "approved", "changesRequested", "skipped", "failed"]
    : ["commented", "clean", "skipped", "failed"];
}

/**
 * Reaction left on the original post when a review finishes (with `reactions` on). `round` counts
 * earlier finished reviews of the PR, for maps with a name per re-review round.
 */
export function slackReviewOutcomeReaction(
  outcome: SlackReviewOutcome,
  map: SlackReviewReactionMap = SLACK_REVIEW_REACTION_PRESETS.classic.map,
  round = 0,
): string | undefined {
  return slackReviewReactionFor(map, outcome, round);
}

export function reviewPlural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function formatSlackReviewUsage(input: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  /** Tokens were estimated from characters because the CLI reported none. */
  estimated?: boolean;
  usd?: number;
  elapsedMs: number;
  /** Files read / searches run in the checkout. */
  lookups?: number;
  /** Short caveat, e.g. the clone failed and the review used the diff only. */
  note?: string;
  /** The provider's current usage, e.g. "Kiro: Monthly credits 212/1,000 (21%)". Goes last. */
  providerUsage?: string;
}): string {
  const cached = input.cachedInputTokens
    ? ` (${formatTokenCount(input.cachedInputTokens)} cached)`
    : "";
  const cost =
    input.usd !== undefined
      ? ` · ~$${input.usd < 0.01 ? input.usd.toFixed(4) : input.usd.toFixed(2)}`
      : "";
  const lookups =
    input.lookups !== undefined ? ` · ${reviewPlural(input.lookups, "lookup")} in the repo` : "";
  const note = input.note?.trim() ? ` · ${input.note.trim()}` : "";
  const quota = input.providerUsage?.trim() ? ` · ${input.providerUsage.trim()}` : "";
  const approx = input.estimated ? "~" : "";
  const estNote = input.estimated ? " (estimated)" : "";
  return `${input.model} · ${approx}${formatTokenCount(input.inputTokens)} in${cached} / ${approx}${formatTokenCount(input.outputTokens)} out${estNote}${cost} · ${Math.round(input.elapsedMs / 1000)}s${lookups}${note}${quota}`;
}
