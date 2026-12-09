/**
 * Stacked PRs (`stackedPrs`, on by default). A PR whose base branch is another open PR's head
 * branch is one layer of a stack: its diff is already only that layer, but the model should know
 * that the code underneath belongs to the lower PRs, dismissals made on a lower PR should hold for
 * the layers above it, and when a lower PR merges and the base is retargeted, an unchanged layer
 * shouldn't be reviewed again. Pure helpers: finding the stack in an open-PR listing, the layer's
 * fingerprint, the prompt note, the Slack line, merging dismissals and the retarget check.
 */
import type { SlackPriorFinding } from "./slackReviewPrompt.js";

/** Lower PRs followed at most, nearest first. */
export const SLACK_REVIEW_STACK_DEPTH_MAX = 5;

/** One PR below this one in the stack. */
export interface SlackReviewStackLayer {
  number: number;
  headRef: string;
  baseRef: string;
  title?: string;
}

/** The PRs under this one, nearest (its base) first. Never empty. */
export interface SlackReviewStack {
  layers: SlackReviewStackLayer[];
}

/** What a finished review of a stacked PR remembers, for the retarget check. */
export interface SlackReviewStackMemo {
  /** The base branch the layer was reviewed against (the lower PR's head). */
  base: string;
  /** The lower PR's number. */
  parent: number;
  /** `slackStackLayerFingerprint` of the reviewed layer. */
  fingerprint: string;
}

/**
 * The open PRs under `pull`: the one whose head branch is `pull`'s base, then the one under that,
 * at most `SLACK_REVIEW_STACK_DEPTH_MAX`, stopping at a loop. A PR into the same base as `pull`
 * (say a fork's `main` into `main`) is not a parent. Undefined when `pull` isn't stacked.
 */
export function findSlackReviewStack(
  pull: { number: number; baseRef: string },
  open: ReadonlyArray<SlackReviewStackLayer & { state?: string }>,
): SlackReviewStack | undefined {
  const layers: SlackReviewStackLayer[] = [];
  const seen = new Set<number>([pull.number]);
  let base = pull.baseRef;
  for (let depth = 0; depth < SLACK_REVIEW_STACK_DEPTH_MAX && base; depth++) {
    const parent = open.find(
      (row) =>
        !seen.has(row.number) &&
        (row.state === undefined || row.state === "open") &&
        row.headRef === base &&
        row.baseRef !== base,
    );
    if (!parent) break;
    seen.add(parent.number);
    layers.push({
      number: parent.number,
      headRef: parent.headRef,
      baseRef: parent.baseRef,
      ...(parent.title ? { title: parent.title } : {}),
    });
    base = parent.baseRef;
  }
  return layers.length ? { layers } : undefined;
}

/** FNV-1a, 32 bits, as 8 hex digits. */
function fnv1a(text: string, seed = 0x811c9dc5): number {
  let hash = seed;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * A fingerprint of what the layer changes: each file's path, status and added / removed lines,
 * without hunk headers or context, so a rebase that only moves the layer onto a new base (the
 * lower PR merged) keeps it. Files in path order.
 */
export function slackStackLayerFingerprint(
  files: ReadonlyArray<{ path: string; status?: string; patch?: string }>,
): string {
  const rows = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => {
      const changed = (file.patch ?? "")
        .split("\n")
        .filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line))
        .map((line) => line.replace(/\s+$/, ""))
        .join("\n");
      return `${file.path}\u0000${file.status ?? ""}\u0000${changed}`;
    })
    .join("\u0001");
  const a = fnv1a(rows).toString(16).padStart(8, "0");
  const b = fnv1a(rows, 0x9e3779b9).toString(16).padStart(8, "0");
  return `${a}${b}`;
}

function codeSpan(text: string): string {
  return `\`${text.replace(/`/g, "'")}\``;
}

function slackSafe(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** "\n:books: Stacked on #480 (`feat/auth-base`); reviewing only this layer." (leading line break). */
export function formatSlackStackLine(stack: SlackReviewStack | undefined): string {
  const first = stack?.layers[0];
  if (!first) return "";
  const deeper = stack!.layers.length > 1 ? `, ${stack!.layers.length} PRs deep` : "";
  return `\n:books: Stacked on #${first.number} (${slackSafe(codeSpan(first.headRef))})${deeper}; reviewing only this layer.`;
}

/** The note for the user message: lower layers are out of scope. */
export function slackReviewStackNote(stack: SlackReviewStack): string {
  const chain = stack.layers
    .map((row) => `#${row.number} (${codeSpan(row.headRef)} → ${codeSpan(row.baseRef)})`)
    .join(", then ");
  return `This PR is stacked: its base branch is the head of another open PR, ${chain}. The diff is only this layer. Changes that belong to the lower PRs are out of scope: don't flag code this diff doesn't change, and don't repeat concerns about the lower PRs. You may read their code for context.`;
}

/**
 * Dismissals from the lower PRs added to this PR's own, once each (same path, line and body),
 * own first. A team that said "won't fix" on the base PR shouldn't hear it again on the next.
 */
export function mergeSlackStackDismissals(
  own: SlackPriorFinding[],
  lower: Array<SlackPriorFinding[] | undefined>,
): SlackPriorFinding[] {
  const out = [...own];
  for (const list of lower) {
    for (const row of list ?? []) {
      if (
        out.some((old) => old.path === row.path && old.line === row.line && old.body === row.body)
      )
        continue;
      out.push(row);
    }
  }
  return out;
}

/**
 * Why to skip a stacked PR whose base moved (the lower PR merged and the base was retargeted)
 * while the layer itself didn't change, or undefined to review. Only when the last finished review
 * was of the stacked layer and the fingerprint still matches.
 */
export function slackStackRetargetSkip(
  memo: SlackReviewStackMemo | undefined,
  pull: { baseRef: string },
  fingerprint: string,
  reviewedSha?: string,
): string | undefined {
  if (!memo || memo.base === pull.baseRef || memo.fingerprint !== fingerprint) return undefined;
  return `its base moved from ${codeSpan(memo.base)} to ${codeSpan(pull.baseRef)} after #${memo.parent}, but this layer is unchanged${reviewedSha ? ` since ${codeSpan(reviewedSha.slice(0, 7))}` : ""}`;
}
