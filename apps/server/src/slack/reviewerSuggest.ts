/**
 * Suggested human reviewers for one Slack review (`suggestReviewers`): CODEOWNERS from the base
 * branch (through the forge, else from the clone unless the PR changes it), and recent authors of
 * the changed files from the clone's history. Best effort: anything that fails just leaves that
 * source out, and nothing here can fail a review.
 */
import {
  parseCodeowners,
  parseSlackReviewHistory,
  suggestSlackReviewers,
  SLACK_CODEOWNERS_MAX,
  SLACK_CODEOWNERS_PATHS,
  type GitForgeAccount,
  type ParsedPullUrl,
  type SlackCodeownersRule,
  type SlackReviewer,
  type SlackSuggestedReviewer,
} from "@locus/shared";
import type { ReviewCheckout } from "./reviewCheckout.js";
import type { SlackReviewerForge } from "./reviewerDeps.js";
import { readCheckoutText } from "./reviewerHelpers.js";

/** CODEOWNERS on the base branch, the first of `SLACK_CODEOWNERS_PATHS` that exists. */
export async function codeownersFor(
  forge: SlackReviewerForge,
  account: GitForgeAccount,
  pr: Pick<ParsedPullUrl, "owner" | "repo">,
  baseRef: string,
  checkout: Pick<ReviewCheckout, "dir"> | undefined,
  changed: Set<string>,
): Promise<{ rules: SlackCodeownersRule[]; path: string } | undefined> {
  for (const path of SLACK_CODEOWNERS_PATHS) {
    let text: string | undefined;
    if (forge.readFile && baseRef) {
      text = await forge.readFile(account, pr.owner, pr.repo, path, baseRef).catch(() => undefined);
    } else if (checkout) {
      // Same rule as guidelines: the clone is the PR head, so a CODEOWNERS the PR edits is the
      // author's version and is skipped.
      text = await readCheckoutText(checkout.dir, changed, path);
    }
    if (text === undefined || text.length > SLACK_CODEOWNERS_MAX) continue;
    return { rules: parseCodeowners(text), path };
  }
  return undefined;
}

/**
 * Up to 3 people to ask for a human review, with why, or [] when `suggestReviewers` is off or
 * nothing points at anyone. `note` says what was read, for the trace.
 */
export async function suggestReviewersFor(input: {
  reviewer: Pick<SlackReviewer, "suggestReviewers" | "authorSlackIds">;
  forge: SlackReviewerForge;
  account: GitForgeAccount;
  pr: Pick<ParsedPullUrl, "owner" | "repo">;
  baseRef: string;
  changedPaths: string[];
  author?: string;
  checkout?: ReviewCheckout;
}): Promise<{ reviewers: SlackSuggestedReviewer[]; note: string }> {
  if (input.reviewer.suggestReviewers === "off") return { reviewers: [], note: "" };
  const changed = new Set(input.changedPaths);
  const [owners, log] = await Promise.all([
    codeownersFor(
      input.forge,
      input.account,
      input.pr,
      input.baseRef,
      input.checkout,
      changed,
    ).catch(() => undefined),
    input.checkout?.history
      ? input.checkout.history(input.changedPaths, { baseRef: input.baseRef }).catch(() => "")
      : Promise.resolve(""),
  ]);
  const history = log ? parseSlackReviewHistory(log) : [];
  const reviewers = suggestSlackReviewers({
    changedPaths: input.changedPaths,
    ...(owners ? { codeowners: owners.rules } : {}),
    history,
    ...(input.author ? { prAuthor: input.author } : {}),
    authorSlackIds: input.reviewer.authorSlackIds,
    exclude: input.account.username ? [input.account.username] : [],
  });
  const sources = [
    owners ? `${owners.path} (${owners.rules.length} rules)` : "",
    history.length ? `${history.length} recent commits` : "",
  ].filter(Boolean);
  const note = reviewers.length
    ? `Suggested reviewers from ${sources.join(" and ")}: ${reviewers.map((row) => `${row.name} (${row.reason})`).join(", ")}`
    : sources.length
      ? `No reviewers to suggest from ${sources.join(" and ")}`
      : "";
  return { reviewers, note };
}
