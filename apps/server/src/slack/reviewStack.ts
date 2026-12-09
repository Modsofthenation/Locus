/**
 * Stacked PRs (`stackedPrs`): find the open PRs under this one with one open-PR listing, carry
 * their dismissals, and skip a layer that didn't change when its base was retargeted. Never in the
 * way: a forge without a listing, an error or a timeout leaves the PR unstacked.
 */
import {
  findSlackReviewStack,
  mergeSlackStackDismissals,
  slackReviewPullKey,
  slackStackLayerFingerprint,
  slackStackRetargetSkip,
  type GitForgeAccount,
  type ParsedPullUrl,
  type SlackPriorFinding,
  type SlackReviewStack,
} from "@locus/shared";
import type { SlackReviewerForge } from "./reviewerDeps.js";
import type { ReviewedEntry, ReviewerState } from "./reviewerState.js";
import { errorText } from "./reviewerHelpers.js";

/** How long the open-PR listing may take before the review goes on unstacked. */
export const REVIEW_STACK_LOOKUP_MS = 8_000;

export interface ReviewStackRead {
  stack?: SlackReviewStack;
  /** Dismissals from the lower PRs (not this PR's own). */
  lowerDismissed: SlackPriorFinding[];
  /** The layer's fingerprint, when stacked or when the last review was of a stacked layer. */
  fingerprint?: string;
  /** Why to skip: the base moved but the layer is unchanged. */
  retargetSkip?: string;
  /** For the trace. */
  note?: string;
}

/** The stack under `pull`, what it carries, and whether a retarget leaves nothing to review. */
export async function readReviewStack(
  forge: Pick<SlackReviewerForge, "listPulls">,
  account: GitForgeAccount,
  pr: ParsedPullUrl,
  pull: {
    number: number;
    baseRef: string;
    files: ReadonlyArray<{ path: string; status?: string; patch?: string }>;
  },
  state: Pick<ReviewerState, "reviewed">,
  prior: ReviewedEntry | undefined,
  lastReviewed: string | undefined,
): Promise<ReviewStackRead> {
  let fingerprint: string | undefined;
  const layer = () => (fingerprint ??= slackStackLayerFingerprint(pull.files));
  if (prior?.stack && prior.stack.base !== pull.baseRef) {
    const retargetSkip = slackStackRetargetSkip(prior.stack, pull, layer(), lastReviewed);
    if (retargetSkip) return { lowerDismissed: [], fingerprint: layer(), retargetSkip };
  }
  if (!forge.listPulls) return { lowerDismissed: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const open = await Promise.race([
      forge.listPulls(account, pr.owner, pr.repo, "open"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), REVIEW_STACK_LOOKUP_MS);
      }),
    ]);
    const stack = findSlackReviewStack(pull, open);
    if (!stack) return { lowerDismissed: [] };
    const lowerDismissed = mergeSlackStackDismissals(
      [],
      stack.layers.map(
        (row) => state.reviewed[slackReviewPullKey({ ...pr, number: row.number })]?.dismissed,
      ),
    );
    return {
      stack,
      lowerDismissed,
      fingerprint: layer(),
      note: `Stacked on ${stack.layers.map((row) => `#${row.number}`).join(" → ")}${lowerDismissed.length ? `; ${lowerDismissed.length} dismissal(s) carried from lower PRs` : ""}`,
    };
  } catch (err) {
    return { lowerDismissed: [], note: `Couldn't check for a PR stack: ${errorText(err)}` };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
