/**
 * Per-repo context a Slack review reads before it is resolved (`resolveEffectiveSlackReviewer`):
 * the repo's `.locus/review.yml` and nested `AGENTS.md` / `REVIEW.md` files from the base branch
 * (or from the clone, skipping files the PR changes, when the forge can't read files), the linked
 * repo's review prompt, and options in the request text.
 */
import {
  hasSlackReviewRequestOptions,
  matchLinkedRepo,
  parseSlackRepoReviewConfig,
  parseSlackReviewRequestOptions,
  slackNestedGuidelineCandidates,
  SLACK_REPO_REVIEW_CONFIG_PATHS,
  SLACK_REVIEW_NESTED_GUIDELINES_MAX,
  SLACK_REVIEW_NESTED_GUIDELINE_NAMES,
  type GitForgeAccount,
  type LinkedRepo,
  type ParsedPullUrl,
  type SlackRepoReviewConfig,
  type SlackReviewer,
  type SlackReviewRequestOptions,
} from "@locus/shared";
import type { SlackReviewerForge } from "./reviewerDeps.js";
import { readCheckoutText } from "./reviewerHelpers.js";

export interface RepoConfigRead {
  config?: SlackRepoReviewConfig;
  error?: string;
}

/** `.locus/review.yml` (then `.yaml`, `.json`) on the base branch. Undefined when there is none. */
export async function repoConfigFromForge(
  forge: SlackReviewerForge,
  account: GitForgeAccount,
  pr: Pick<ParsedPullUrl, "owner" | "repo">,
  baseRef: string,
): Promise<RepoConfigRead | undefined> {
  if (!forge.readFile || !baseRef) return undefined;
  for (const path of SLACK_REPO_REVIEW_CONFIG_PATHS) {
    const text = await forge
      .readFile(account, pr.owner, pr.repo, path, baseRef)
      .catch(() => undefined);
    if (text !== undefined) return parseSlackRepoReviewConfig(path, text);
  }
  return undefined;
}

/** The same from the clone, skipping a file the PR changes (it would be the author's version). */
export async function repoConfigFromCheckout(
  dir: string,
  changed: Set<string>,
): Promise<RepoConfigRead | undefined> {
  for (const path of SLACK_REPO_REVIEW_CONFIG_PATHS) {
    if (changed.has(path)) return undefined;
    const text = await readCheckoutText(dir, changed, path);
    if (text !== undefined) return parseSlackRepoReviewConfig(path, text);
  }
  return undefined;
}

/**
 * For each folder holding a changed file, the nearest `AGENTS.md` / `REVIEW.md` above it (below
 * the repo root), nearest first and once each. `read` returns undefined for a missing file. At
 * most `maxReads` reads (forge calls) and `SLACK_REVIEW_NESTED_GUIDELINES_MAX` files.
 */
export async function nestedGuidelines(
  paths: string[],
  read: (path: string) => Promise<string | undefined>,
  maxReads = SLACK_REVIEW_NESTED_GUIDELINES_MAX,
): Promise<Array<{ path: string; text: string }>> {
  const cache = new Map<string, string | undefined>();
  const out: Array<{ path: string; text: string }> = [];
  let reads = 0;
  for (const chain of slackNestedGuidelineCandidates(paths, SLACK_REVIEW_NESTED_GUIDELINE_NAMES)) {
    for (const candidate of chain) {
      if (!cache.has(candidate)) {
        if (reads >= maxReads) break;
        reads++;
        cache.set(candidate, await read(candidate).catch(() => undefined));
      }
      const text = cache.get(candidate);
      if (!text?.trim()) continue;
      if (!out.some((row) => row.path === candidate)) out.push({ path: candidate, text });
      break;
    }
    if (out.length >= SLACK_REVIEW_NESTED_GUIDELINES_MAX || reads >= maxReads) break;
  }
  return out;
}

/** Nested guidelines from the base branch through the forge. */
export function nestedGuidelinesFromForge(
  forge: SlackReviewerForge,
  account: GitForgeAccount,
  pr: Pick<ParsedPullUrl, "owner" | "repo">,
  baseRef: string,
  paths: string[],
): Promise<Array<{ path: string; text: string }>> {
  const readFile = forge.readFile;
  if (!readFile || !baseRef) return Promise.resolve([]);
  return nestedGuidelines(paths, (path) => readFile(account, pr.owner, pr.repo, path, baseRef));
}

/** Nested guidelines from the clone, skipping files the PR changes. Local reads, so no read cap. */
export function nestedGuidelinesFromCheckout(
  dir: string,
  changed: Set<string>,
  paths: string[],
): Promise<Array<{ path: string; text: string }>> {
  return nestedGuidelines(paths, (path) => readCheckoutText(dir, changed, path), 200);
}

/** The review prompt of the linked repo (Settings → Repos) that matches the PR's repo URL. */
export function linkedRepoReviewPrompt(
  repos: LinkedRepo[],
  pr: Pick<ParsedPullUrl, "repoUrl">,
): string | undefined {
  return matchLinkedRepo(repos, pr.repoUrl)?.reviewPrompt;
}

/** Options in a request's text, or undefined when it has none. */
export function requestOptionsFor(
  reviewer: Pick<SlackReviewer, "requestModels">,
  text: string | undefined,
): SlackReviewRequestOptions | undefined {
  const options = parseSlackReviewRequestOptions(text, Object.keys(reviewer.requestModels ?? {}));
  return hasSlackReviewRequestOptions(options) ? options : undefined;
}
