/**
 * Where a benchmark case's history comes from, per forge. A forge takes part by implementing
 * `ForgeAdapter.reviewHistory` (inline review comments with the commit each was made on, and the
 * PR's commits oldest first with their parents) and `compareCommits`: GitHub
 * (`githubReviewHistory`), GitLab (`gitlabReviewHistory`), Bitbucket Cloud
 * (`bitbucketReviewHistory`), Gitea / Forgejo (`giteaReviewHistory`) and Azure DevOps
 * (`azureReviewHistory`).
 * Everything after that read (picking the reviewed head, later fixes, expected findings) is
 * forge-neutral, in `reviewBenchmark.ts` and `@locus/shared`.
 */
import { forgeLabel, type GitForgeAccount, type ParsedPullUrl } from "@locus/shared";
import type { PullReviewHistory } from "../git/forgeAdapter.js";
import type { SlackReviewerForge } from "./reviewerDeps.js";

/**
 * The PR's review history, or why a case can't be built from it. A forge client without
 * `reviewHistory` (a test double) is read through `getPull`, which on GitHub carries the same.
 */
export async function readSlackBenchmarkHistory(
  forge: SlackReviewerForge,
  account: GitForgeAccount,
  pr: Pick<ParsedPullUrl, "owner" | "repo" | "number">,
): Promise<PullReviewHistory | string> {
  if (!forge.reviewHistory) {
    const pull = await forge.getPull(account, pr.owner, pr.repo, pr.number);
    return {
      title: pull.title,
      ...(pull.author ? { author: pull.author } : {}),
      comments: pull.comments,
      commits: pull.commits,
    };
  }
  const history = await forge.reviewHistory(account, pr.owner, pr.repo, pr.number);
  if (!history) {
    return `building cases from history isn't supported on ${forgeLabel(account.kind)}: add them by hand with their base and head SHA`;
  }
  return history;
}
