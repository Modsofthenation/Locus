/**
 * Slack PR reviewer: buttons on the final reply, "fix #2" in the thread or on the PR, and 👍 / 👎
 * reactions on the reviewer's inline PR comments.
 *
 * - **Buttons.** The final reply keeps its template text (as `text` and in section blocks), and
 *   adds a row per finding (👍, 👎, Dismiss with a reason, Fix, Explain) and a footer row
 *   (Re-review, Full re-review, Stop watching). Each actions block's `block_id` and each button's
 *   value carry the reviewer, the PR key and the head SHA the findings were made at, so a click
 *   on an older reply can be told apart and refused.
 * - **Fix.** "fix #2", "fix #1 and #3", "fix all" (same id rules as dismissals) start a Locus
 *   agent on the PR head branch with those findings.
 * - **Forge reactions.** 👍 / 👎 on the reviewer's numbered inline comments (`**#2 · major**: …`)
 *   are votes on that finding of the last review.
 */
import {
  slackDismissText,
  slackFindingTags,
  slackFindingWhere,
  type SlackDismissReason,
  type SlackPriorFinding,
  type SlackReviewComment,
} from "./slackReviewer.js";
import type { SlackFindingVote } from "./slackReviewerFeedback.js";
import { wrapUntrusted } from "../untrusted.js";

// ---------------------------------------------------------------------------------------------
// Action ids and values

/** Every reviewer action id starts with this, so the gateway can route them. */
export const SLACK_REVIEWER_ACTION_PREFIX = "locus_rv_";

export const SLACK_REVIEWER_ACTION_KINDS = [
  "up",
  "down",
  "dismiss",
  "fix",
  "explain",
  "qa",
  "deploy",
  "rereview",
  "full",
  "stop",
] as const;
export type SlackReviewerActionKind = (typeof SLACK_REVIEWER_ACTION_KINDS)[number];

/** What a button points at: the reviewer, the PR, the head SHA of the findings, and a finding. */
export interface SlackReviewerActionRef {
  reviewerId: string;
  /** `slackReviewPullKey`: `github.com/acme/api#482`. */
  prKey: string;
  /** Head SHA the review's findings were made at (first 12 characters). */
  sha: string;
  /** 1-based finding number, for per-finding actions. */
  finding?: number;
  reason?: SlackDismissReason;
}

/** A Slack `block_actions` click on a reviewer button, as the gateway hands it on. */
export interface SlackReviewerActionEvent {
  actionId: string;
  /** The button's value, or the picked option's value of a select. */
  value?: string;
  blockId?: string;
  /** Slack user who clicked. Socket Mode payloads are signed by Slack, so this is who it was. */
  userId: string;
  userName?: string;
  channelId: string;
  /** The message the button is on. */
  messageTs?: string;
  /** Its thread root. */
  threadTs?: string;
  /** When Slack recorded the click (unique per click). */
  actionTs?: string;
  /** Reply only the clicker sees (Slack `response_url`). Missing in tests and old payloads. */
  respond?: (text: string) => Promise<void>;
}

const VALUE_VERSION = "rv1";
/** Slack caps: `block_id` 255 characters, a button value 2,000, a select option value 150. */
const BLOCK_ID_MAX = 255;
const OPTION_VALUE_MAX = 150;
const SHA_CHARS = 12;

export function slackReviewerActionId(kind: SlackReviewerActionKind): string {
  return `${SLACK_REVIEWER_ACTION_PREFIX}${kind}`;
}

export function isSlackReviewerActionId(actionId: string | undefined): boolean {
  return Boolean(actionId?.startsWith(SLACK_REVIEWER_ACTION_PREFIX));
}

function part(text: string | number | undefined): string {
  return text === undefined ? "" : encodeURIComponent(String(text));
}

/** `rv1|<reviewer>|<pr key>|<sha>|<finding>|<reason>`, each part URI-encoded. */
export function encodeSlackReviewerAction(ref: SlackReviewerActionRef): string {
  return [
    VALUE_VERSION,
    part(ref.reviewerId),
    part(ref.prKey),
    part(ref.sha.slice(0, SHA_CHARS)),
    part(ref.finding),
    part(ref.reason),
  ].join("|");
}

const REASONS: readonly SlackDismissReason[] = ["false-positive", "by-design", "wont-fix"];

function decode(text: string | undefined): Partial<SlackReviewerActionRef> | undefined {
  if (!text) return undefined;
  const parts = text.split("|");
  if (parts[0] !== VALUE_VERSION) return undefined;
  const out: Partial<SlackReviewerActionRef> = {};
  try {
    const [reviewerId, prKey, sha, finding, reason] = parts.slice(1).map(decodeURIComponent);
    if (reviewerId) out.reviewerId = reviewerId;
    if (prKey) out.prKey = prKey;
    if (sha) out.sha = sha;
    if (finding && /^\d{1,3}$/.test(finding)) out.finding = Number(finding);
    if (reason && (REASONS as readonly string[]).includes(reason)) {
      out.reason = reason as SlackDismissReason;
    }
  } catch {
    return undefined;
  }
  return out;
}

/**
 * The action a click asks for, from its action id, value and block id. The block id carries the
 * reviewer, PR and SHA (and finding, on a finding's row); the value may override any of them, and a
 * select option's value may be the short `<finding>:<reason>`. Undefined for anything else.
 */
export function parseSlackReviewerAction(input: {
  actionId?: string;
  value?: string;
  blockId?: string;
}): { kind: SlackReviewerActionKind; ref: SlackReviewerActionRef } | undefined {
  if (!input.actionId || !isSlackReviewerActionId(input.actionId)) return undefined;
  const kind = input.actionId.slice(SLACK_REVIEWER_ACTION_PREFIX.length);
  if (!(SLACK_REVIEWER_ACTION_KINDS as readonly string[]).includes(kind)) return undefined;
  const merged: Partial<SlackReviewerActionRef> = { ...decode(input.blockId) };
  const short = /^(\d{1,3}):([a-z-]+)$/.exec(input.value ?? "");
  if (short) {
    merged.finding = Number(short[1]);
    if ((REASONS as readonly string[]).includes(short[2]!)) {
      merged.reason = short[2] as SlackDismissReason;
    }
  } else {
    const fromValue = decode(input.value);
    if (fromValue) Object.assign(merged, fromValue);
  }
  if (!merged.reviewerId || !merged.prKey || !merged.sha) return undefined;
  const kindTyped = kind as SlackReviewerActionKind;
  if (["up", "down", "dismiss", "fix", "explain"].includes(kindTyped) && !merged.finding) {
    return undefined;
  }
  if (kindTyped === "dismiss" && !merged.reason) return undefined;
  return { kind: kindTyped, ref: merged as SlackReviewerActionRef };
}

/** Whether a click was made on the review the findings now belong to. */
export function slackReviewerActionCurrent(
  ref: Pick<SlackReviewerActionRef, "sha">,
  findingsSha: string | undefined,
  opts: { messageTs?: string; resultTs?: string } = {},
): boolean {
  if (!findingsSha) return false;
  const a = ref.sha.slice(0, SHA_CHARS);
  if (!a || !findingsSha.startsWith(a)) return false;
  // A newer final reply in the thread replaces the buttons of the older one.
  if (opts.messageTs && opts.resultTs && opts.messageTs !== opts.resultTs) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------
// Blocks

/** Findings that get a row of buttons; later ones are reached by replying in the thread. */
export const SLACK_REVIEW_BUTTON_FINDINGS_MAX = 10;
/** Slack's limits: blocks per message and characters per section text. */
export const SLACK_MESSAGE_BLOCKS_MAX = 50;
export const SLACK_SECTION_TEXT_MAX = 3_000;

const DISMISS_OPTIONS: Array<{ reason: SlackDismissReason; label: string }> = [
  { reason: "false-positive", label: "False positive" },
  { reason: "by-design", label: "By design" },
  { reason: "wont-fix", label: "Won't fix" },
];

/** Dismiss reason as reply text, so the dismissal is recorded as the text command would be. */
export function slackDismissReasonText(reason: SlackDismissReason): string {
  return reason === "false-positive"
    ? "false positive"
    : reason === "by-design"
      ? "by design"
      : "won't fix";
}

/**
 * `text` cut into section-sized pieces, between paragraphs where one ends in the second half of the
 * piece, else on a line break (a longer line is cut where it must be).
 */
export function slackSectionTexts(text: string, max = SLACK_SECTION_TEXT_MAX): string[] {
  const out: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    let rest = line;
    while (rest.length > max) {
      if (current) out.push(current);
      current = "";
      out.push(rest.slice(0, max));
      rest = rest.slice(max);
    }
    const next = current ? `${current}\n${rest}` : rest;
    if (next.length > max) {
      const gap = current.lastIndexOf("\n\n");
      if (gap > max / 2) {
        out.push(current.slice(0, gap));
        const tail = current.slice(gap + 2);
        current = tail ? `${tail}\n${rest}` : rest;
        // The carried paragraph and a long line may not fit together.
        if (current.length > max) {
          out.push(tail);
          current = rest;
        }
      } else {
        out.push(current);
        current = rest;
      }
    } else {
      current = next;
    }
  }
  if (current.trim()) out.push(current);
  return out.length ? out : [text.slice(0, max) || " "];
}

/** Slack may post a `text` longer than about this as several messages. */
export const SLACK_TEXT_SPLIT_CHARS = 3_800;

/**
 * Section blocks for a text Slack would split into several messages, so it stays one. Undefined
 * for a shorter text, or one that wouldn't fit a message's blocks.
 */
export function slackLongTextBlocks(text: string): unknown[] | undefined {
  if (text.length <= SLACK_TEXT_SPLIT_CHARS) return undefined;
  const sections = slackSectionTexts(text);
  if (sections.length > SLACK_MESSAGE_BLOCKS_MAX) return undefined;
  return sections.map((part) => ({
    type: "section",
    text: { type: "mrkdwn", text: part },
    // Without it Slack folds long sections behind "See more".
    expand: true,
  }));
}

function button(
  text: string,
  kind: SlackReviewerActionKind,
  value: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "button",
    text: { type: "plain_text", text, emoji: true },
    action_id: slackReviewerActionId(kind),
    value,
    ...extra,
  };
}

export interface SlackReviewBlocksInput {
  /** The rendered template text, as posted. */
  text: string;
  reviewerId: string;
  prKey: string;
  /** Head SHA the findings were made at. */
  sha: string;
  findings: Array<
    Pick<SlackReviewComment, "path" | "line" | "startLine" | "severity" | "category" | "confidence">
  >;
  /** Which buttons the reviewer's settings allow. */
  dismiss: boolean;
  fix: boolean;
  explain: boolean;
  assistance?: boolean;
  rereview: boolean;
}

/**
 * Blocks for the final reply: the text in section blocks, then per finding (the first
 * `SLACK_REVIEW_BUTTON_FINDINGS_MAX`, fewer if Slack's 50-block cap needs it) a context line and an
 * actions row, then a footer row. Undefined when the ids don't fit Slack's limits; the caller then
 * posts text only.
 */
export function buildSlackReviewBlocks(input: SlackReviewBlocksInput): unknown[] | undefined {
  const base: SlackReviewerActionRef = {
    reviewerId: input.reviewerId,
    prKey: input.prKey,
    sha: input.sha,
  };
  const baseId = encodeSlackReviewerAction(base);
  // "|f<n>" or "|footer" go after the encoded ref: keep room for them.
  if (baseId.length > BLOCK_ID_MAX - 8) return undefined;
  const sections = slackSectionTexts(input.text).map((text) => ({
    type: "section",
    text: { type: "mrkdwn", text },
  }));
  const blocks: unknown[] = [...sections];
  const room = Math.floor((SLACK_MESSAGE_BLOCKS_MAX - sections.length - 2) / 2);
  const shown = Math.max(
    0,
    Math.min(SLACK_REVIEW_BUTTON_FINDINGS_MAX, room, input.findings.length),
  );
  input.findings.slice(0, shown).forEach((row, i) => {
    const id = i + 1;
    const ref = encodeSlackReviewerAction({ ...base, finding: id });
    const tags = slackFindingTags(row);
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `*#${id}* · ${row.severity}${tags.length ? ` · _${tags.join(", ")}_` : ""} · \`${slackFindingWhere(row)}\``,
        },
      ],
    });
    const elements: unknown[] = [button("👍", "up", ref), button("👎", "down", ref)];
    if (input.dismiss) {
      elements.push({
        type: "static_select",
        action_id: slackReviewerActionId("dismiss"),
        placeholder: { type: "plain_text", text: "Dismiss…", emoji: true },
        options: DISMISS_OPTIONS.map((option) => {
          const full = encodeSlackReviewerAction({ ...base, finding: id, reason: option.reason });
          return {
            text: { type: "plain_text", text: option.label, emoji: true },
            value: full.length <= OPTION_VALUE_MAX ? full : `${id}:${option.reason}`,
          };
        }),
      });
    }
    if (input.fix) elements.push(button("🔧 Fix", "fix", ref));
    if (input.explain) elements.push(button("Explain", "explain", ref));
    blocks.push({ type: "actions", block_id: `${baseId}|f${id}`, elements });
  });
  if (shown < input.findings.length) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `Buttons for #1–#${shown}. Reply \`fix #${shown + 1}\`, \`won't fix #${shown + 1}\` or \`#${shown + 1} 👍\` for the rest.`,
        },
      ],
    });
  }
  const footer: unknown[] = [];
  if (input.rereview) {
    footer.push(button("Re-review", "rereview", baseId));
    footer.push(button("Full re-review", "full", baseId));
  }
  if (input.assistance && input.explain)
    footer.push(button("QA plan", "qa", baseId), button("Deployment", "deploy", baseId));
  footer.push(button("Stop watching", "stop", baseId));
  blocks.push({ type: "actions", block_id: `${baseId}|footer`, elements: footer });
  return blocks.slice(0, SLACK_MESSAGE_BLOCKS_MAX);
}

// ---------------------------------------------------------------------------------------------
// Fix requests

/** `#n` as the dismissal parser reads it: not inside a word, a link path or an HTML entity. */
const FINDING_ID = /(?:^|[^\w&/])#(\d{1,2})(?!\d)/g;
/** What may sit around the ids of a fix request: connectors, "please", punctuation. */
const FIX_FILLER =
  /\b(?:and|or|also|too|please|pls|thanks|thank you|for me|now|both)\b|[\s,&+/.!?;:]+/gi;

function parseFixRest(rest: string): { ids: number[] } | { all: true } | undefined {
  const trimmed = rest.trim();
  if (
    /^(?:them\s+)?(?:all|everything|every finding|all (?:of )?(?:them|the findings|findings))\b/i.test(
      trimmed,
    )
  ) {
    const after = trimmed
      .replace(
        /^(?:them\s+)?(?:all|everything|every finding|all (?:of )?(?:them|the findings|findings))/i,
        "",
      )
      .replace(FIX_FILLER, "");
    return after ? undefined : { all: true };
  }
  const ids = [...trimmed.matchAll(FINDING_ID)].map((match) => Number(match[1]));
  if (!ids.length) return undefined;
  // Only ids and connectors: "fix #2 by renaming it" is advice to a person, not a request.
  const left = trimmed.replace(FINDING_ID, " ").replace(/#/g, "").replace(FIX_FILLER, "");
  if (left) return undefined;
  const valid = ids.filter((n) => n >= 1);
  return valid.length ? { ids: [...new Set(valid)] } : undefined;
}

/**
 * A thread reply asking the reviewer to fix findings: "fix #2", "fix #1 and #3", "fix all",
 * "@Locus please fix #2", "can you fix #1, #3?". It must start with the request (after a mention
 * or "please"), so "won't fix #2", "I'll fix #2" and "fixed #2" don't count, and hold nothing but
 * ids and connectors after it. Ids are read like a dismissal's (links, inline code and "#1–#3"
 * ranges don't count). Matched with a regex, not a model.
 */
export function parseSlackFixRequest(
  raw: string | undefined,
): { ids: number[] } | { all: true } | undefined {
  if (!raw) return undefined;
  const text = slackDismissText(raw)
    .replace(/^[\s,:]+/, "")
    .trim();
  const match =
    /^(?:(?:hey|hi|ok|okay)[\s,!]+)?(?:please[\s,]+)?(?:(?:can|could|would|will) you[\s,]+(?:please[\s,]+)?)?(?:go ahead and\s+)?fix\s+(.+)$/is.exec(
      text,
    );
  return match ? parseFixRest(match[1]!) : undefined;
}

/** "@locus fix #2", "locus fix all" as a PR comment (only the `locus fix` forms). */
export const SLACK_PR_FIX_COMMAND = /^\s*@?locus\s+fix\s+([^\n]+)/i;

export function parseSlackPrFixCommand(
  body: string | undefined,
): { ids: number[] } | { all: true } | undefined {
  const match = body ? SLACK_PR_FIX_COMMAND.exec(body) : null;
  return match ? parseFixRest(match[1]!.replace(/`[^`\n]*`/g, " ")) : undefined;
}

/** One finding as the fix agent gets it. */
export interface SlackFixFinding {
  id: number;
  path: string;
  line: number;
  startLine?: number;
  severity: string;
  category?: string;
  body: string;
  suggestion?: string;
  /** `proveFindings`: a test that fails at the PR head because of this finding. */
  failingTest?: { path: string; command: string; cwd?: string; content: string };
  /** `fixLoop`: why it is still open after the last fix attempt, for the next round's prompt. */
  note?: string;
}

/** Findings picked by a fix request, numbered as in the review. */
export function slackFixFindings(
  findings: SlackPriorFinding[] | undefined,
  request: { ids: number[] } | { all: true },
): SlackFixFinding[] {
  const rows = findings ?? [];
  const ids = "all" in request ? rows.map((_, i) => i + 1) : request.ids;
  return ids.flatMap((id) => {
    const row = rows[id - 1];
    if (!row) return [];
    return [
      {
        id,
        path: row.path,
        line: row.line,
        ...(row.startLine ? { startLine: row.startLine } : {}),
        severity: row.severity,
        ...(row.category ? { category: row.category } : {}),
        body: row.body,
        ...(row.suggestion ? { suggestion: row.suggestion } : {}),
        ...(row.failingTest ? { failingTest: row.failingTest } : {}),
      },
    ];
  });
}

/**
 * The fix prompt's findings section. Fenced as untrusted data: findings are model output about PR
 * code and may quote it.
 */
export function formatSlackFixFindings(findings: SlackFixFinding[]): string {
  if (!findings.length) return "";
  const list = findings
    .map((row) => {
      const where = `${row.path}${row.line ? `:${row.startLine ? `${row.startLine}-` : ""}${row.line}` : ""}`;
      const head = `#${row.id} [${row.severity}${row.category ? `/${row.category}` : ""}] ${where}: ${row.body}`;
      const withSuggestion = row.suggestion
        ? `${head}\n  Suggested replacement:\n${row.suggestion}`
        : head;
      const test = row.failingTest;
      const withTest = test
        ? `${withSuggestion}\n  Failing test that reproduces it, \`${test.path}\` (run \`${test.cwd ? `cd ${test.cwd} && ` : ""}${test.command}\`):\n${test.content}`
        : withSuggestion;
      return row.note
        ? `${withTest}\n  Still open after the last fix attempt: ${row.note}`
        : withTest;
    })
    .join("\n\n");
  const tested = findings.some((row) => row.failingTest);
  return [
    `Fix ${findings.length === 1 ? "this finding" : `these ${findings.length} findings`} from the Locus PR reviewer, and only these. Check each against the code first: if one is wrong, leave it and say why. A suggested replacement is a hint, not a patch to apply blindly.${tested ? " A finding with a failing test was reproduced in a sandbox: add that test to the repo at its path (adjust it to fit if needed), make it pass with your fix, and keep it." : ""}`,
    wrapUntrusted({ kind: "pr-text", source: "review-findings", text: list }),
  ].join("\n");
}

/** "#2", "#1 and #3", "#1, #2 and #4". */
export function formatSlackFindingIds(ids: number[]): string {
  const items = ids.map((id) => `#${id}`);
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

// ---------------------------------------------------------------------------------------------
// Forge reactions

/** One of the reviewer's inline PR comments with the 👍 / 👎 reactions people left on it. */
export interface SlackForgeCommentReactions {
  body: string;
  path?: string;
  /** Commit the comment was posted on, where the forge says (GitHub, GitLab). */
  commitId?: string;
  reactions: Array<{ user: string; vote: SlackFindingVote; bot?: boolean }>;
}

/** A forge login that is a bot (GitHub Apps `name[bot]`, `-bot` / `_bot`, GitLab project bots). */
export function isSlackForgeBotLogin(login: string): boolean {
  return /(?:\[bot\]|[-_]bot)$/i.test(login) || /^project_\d+_bot/i.test(login);
}

/** `**#2 · major**: …` → 2. */
export function slackForgeCommentFindingId(body: string): number | undefined {
  const match = /^\*\*#(\d{1,2}) · (?:blocker|major|minor|nit)\b/.exec(body.trimStart());
  return match ? Number(match[1]) : undefined;
}

/**
 * Votes from reactions on the reviewer's inline comments of the review at `sha`, as
 * `{ user, id, vote }` with `user` = `forge:<login>`. A comment counts when its number names a
 * finding of `findings` on the same path and (where the forge says) it was posted on `sha`. Bots,
 * `selfLogins` and anyone who left both 👍 and 👎 on one comment don't count.
 */
export function slackForgeReactionVotes(
  comments: SlackForgeCommentReactions[],
  findings: SlackPriorFinding[],
  opts: { sha?: string; selfLogins?: Array<string | undefined> } = {},
): Array<{ user: string; id: number; vote: SlackFindingVote }> {
  const self = new Set(
    (opts.selfLogins ?? []).filter(Boolean).map((login) => login!.toLowerCase()),
  );
  const out = new Map<string, { user: string; id: number; vote: SlackFindingVote }>();
  for (const comment of comments) {
    const id = slackForgeCommentFindingId(comment.body);
    const finding = id ? findings[id - 1] : undefined;
    if (!id || !finding) continue;
    if (comment.path && comment.path !== finding.path) continue;
    if (comment.commitId && opts.sha) {
      const a = comment.commitId.toLowerCase();
      const b = opts.sha.toLowerCase();
      if (!a.startsWith(b) && !b.startsWith(a)) continue;
    }
    const byUser = new Map<string, Set<SlackFindingVote>>();
    for (const reaction of comment.reactions) {
      const login = reaction.user.trim().toLowerCase();
      if (!login || reaction.bot || self.has(login) || isSlackForgeBotLogin(login)) continue;
      const set = byUser.get(login) ?? new Set<SlackFindingVote>();
      set.add(reaction.vote);
      byUser.set(login, set);
    }
    for (const [login, votes] of byUser) {
      if (votes.size !== 1) continue;
      const user = `forge:${login}`;
      out.set(`${id}:${user}`, { user, id, vote: [...votes][0]! });
    }
  }
  return [...out.values()];
}
