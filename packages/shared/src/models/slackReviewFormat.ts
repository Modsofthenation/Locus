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

/** Room kept in each piece for the "continued" heading and note. */
const SPLIT_OVERHEAD = 160;

/**
 * Cut a review body into pieces of at most `max` characters, for forges that cap a comment.
 * Pieces break between paragraphs and findings; only a paragraph or finding that is over the
 * limit on its own is cut inside, and a code block cut that way is closed and opened again.
 */
export function splitSlackReviewBody(body: string, max: number): string[] {
  if (body.length <= max) return [body];
  const room = Math.max(1, max - SPLIT_OVERHEAD);
  const pieces: string[] = [];
  let piece = "";
  for (const block of reviewBodyBlocks(body)) {
    for (const part of block.length > room ? cutReviewBlock(block, room) : [block]) {
      if (piece && piece.length + 1 + part.length > room) {
        pieces.push(piece);
        piece = "";
      }
      piece = piece ? `${piece}\n${part}` : part;
    }
  }
  if (piece.trim()) pieces.push(piece);
  const kept = pieces.map((text) => text.replace(/^\n+|\s+$/g, "")).filter(Boolean);
  return kept.map((text, i) =>
    [
      i ? `**Locus review: continued (${i + 1} of ${kept.length})**` : "",
      text,
      i < kept.length - 1 ? "_Continued in the next comment._" : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}

/** The fence state after `line`: the open fence's marker line, or "" outside a code block. */
function fenceAfter(line: string, open: string): string {
  const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!mark) return open;
  if (!open) return line;
  const opened = open.trim();
  const closes =
    mark[1]![0] === opened[0] &&
    mark[1]!.length >= /^(`+|~+)/.exec(opened)![0].length &&
    !mark[2]!.trim();
  return closes ? "" : open;
}

/** Top-level paragraphs, list items and `<details>` sections, each with its indented lines. */
function reviewBodyBlocks(body: string): string[] {
  const blocks: string[][] = [];
  let fence = "";
  let details = 0;
  for (const line of body.split("\n")) {
    const inside = Boolean(fence) || details > 0;
    // A blank line, a list item or a heading at the margin starts a new block.
    if (!blocks.length || (!inside && (!line.trim() || /^(?:[-*] |#{1,6} )/.test(line)))) {
      const last = blocks.at(-1);
      const next = last && last.every((row) => !row.trim());
      if (next) last.push(line);
      else blocks.push([line]);
    } else if (
      !inside &&
      /^\s/.test(line) &&
      blocks.length > 1 &&
      !blocks.at(-1)!.join("").trim()
    ) {
      // Indented text after a blank line still belongs to the list item above it.
      const blank = blocks.pop()!;
      blocks.at(-1)!.push(...blank, line);
    } else {
      blocks.at(-1)!.push(line);
    }
    fence = fenceAfter(line, fence);
    if (!fence) {
      details += (line.match(/<details\b/gi) ?? []).length;
      details = Math.max(0, details - (line.match(/<\/details>/gi) ?? []).length);
    }
  }
  return blocks.map((lines) => lines.join("\n"));
}

/** Cut one oversize block at line ends, closing and reopening a code block it cuts through. */
function cutReviewBlock(block: string, room: number): string[] {
  const out: string[] = [];
  let lines: string[] = [];
  let size = 0;
  let fence = "";
  const closing = () => (fence ? /^\s*(?:`+|~+)/.exec(fence)![0] : "");
  const flush = () => {
    if (!lines.length) return;
    out.push([...lines, ...(fence ? [closing()] : [])].join("\n"));
    // An absurdly long fence line isn't repeated, so every piece keeps room for text.
    const reopen = fence.length < room / 4 ? fence : closing();
    lines = fence ? [reopen] : [];
    size = fence ? reopen.length + 1 : 0;
  };
  for (const whole of block.split("\n")) {
    let line = whole;
    for (;;) {
      const free = room - size - closing().length - 1;
      if (line.length <= free) break;
      if (lines.length > (fence ? 1 : 0)) {
        flush();
        continue;
      }
      // One line over the limit: cut at a space when there is one, never inside a surrogate pair.
      const space = line.lastIndexOf(" ", free);
      let at = space > free / 2 ? space : Math.max(1, free);
      if (/[\uD800-\uDBFF]/.test(line[at - 1]!) && at > 1) at -= 1;
      lines.push(line.slice(0, at));
      line = line.slice(at);
      flush();
    }
    lines.push(line);
    size += line.length + 1;
    fence = fenceAfter(whole, fence);
  }
  if (lines.length) out.push(lines.join("\n"));
  return out;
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
/** The final reply gives each finding its own paragraph, so it can hold more of the text. */
const SLACK_FINDING_BODY_MAX = 240;

const SEVERITY_EMOJI: Record<SlackReviewSeverity, string> = {
  blocker: ":red_circle:",
  major: ":large_orange_circle:",
  minor: ":large_yellow_circle:",
  nit: ":white_circle:",
};

/**
 * `{findings}` for the Slack reply: a heading with the counts, then a paragraph per finding (a line
 * with its number, severity, tags and place, and its text under it), numbered so people can answer
 * "won't fix #2". Blank lines set it off from the text around it. "" when there are none.
 */
export function formatSlackReviewFindings(findings: SlackReviewComment[]): string {
  if (!findings.length) return "";
  const counts = (Object.keys(SEVERITY_EMOJI) as SlackReviewSeverity[])
    .map((severity) => [findings.filter((row) => row.severity === severity).length, severity])
    .filter(([n]) => n)
    .map(([n, severity]) => `${n} ${severity}`)
    .join(", ");
  const rows = findings.map((row, i) => {
    const label = [`*#${row.id ?? i + 1} ${row.severity}*`, ...slackFindingTags(row)].join(" · ");
    const head = `${SEVERITY_EMOJI[row.severity]} ${label} · \`${slackFindingWhere(row)}\``;
    const body = slackFindingText(row.body, SLACK_FINDING_BODY_MAX);
    return body ? `${head}\n${body}` : head;
  });
  return `\n\n*Findings* (${counts})\n\n${rows.join("\n\n")}\n`;
}

/**
 * The summary of a review in parts for the Slack reply: a bullet per part with its label in bold.
 * Text before the first part ("Not approving while CI is failing…") keeps its own line.
 */
export function formatSlackPartSummaries(summary: string): string {
  return summary
    .replace(/^(.*?\S)[ \t]+(?=Part 1 of \d+: )/, "$1\n")
    .replace(/^(Part \d+ of \d+): /gm, "• *$1:* ");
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
  const safe = slackFindingText(row.body, SLACK_FINDING_LINE_MAX);
  const tags = slackFindingTags(row);
  return `*${row.severity}*${tags.length ? ` _${tags.join(", ")}_` : ""} \`${slackFindingWhere(row)}\` ${safe}`;
}

/** A finding's text on one line, cut between words at `max` characters and escaped for Slack. */
function slackFindingText(text: string, max: number): string {
  const body = text.replace(/\s+/g, " ").trim();
  let short = body;
  if (body.length > max) {
    const cut = body.slice(0, max - 1);
    const space = cut.lastIndexOf(" ");
    short = (space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "");
    // Cut inside `code`: close it, or the rest of the message loses its formatting.
    const open = (short.match(/`/g)?.length ?? 0) % 2 === 1;
    short = open ? `${short}…\`` : `${short}…`;
  }
  // Slack link syntax in the model's text would turn into links: `<` and `>` are escaped.
  return short.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** `{dismissed}`: "#2 (`src/a.ts:12`)" or "#1 (`a.ts:3`) and #3 (`b.ts`)". */
export function formatSlackDismissed(rows: Array<SlackPriorFinding & { id: number }>): string {
  const items = rows.map(
    (row) => `#${row.id} (\`${row.path.replace(/`/g, "'")}${row.line ? `:${row.line}` : ""}\`)`,
  );
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * `{name}` substitution; unknown names are left as written. Values bring their own blank lines, so
 * runs of them become one.
 */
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
    .replace(/\n{3,}/g, "\n\n")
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
