/**
 * What a reviewer remembers per repo (dismissed findings as notes, fixed findings as fixes,
 * people's comments the reviews missed as misses): read and forget them for Settings, and propose
 * the notes as conventions, and the misses as rules, in the repo's `REVIEW.md`.
 * Reaches the service's state and forge through `SlackReviewerContext`.
 */
import {
  buildSlackReviewConventions,
  buildSlackReviewMissRules,
  parseSlackRepoNotesKey,
  slackReviewConventionsBody,
  slackReviewConventionsBranch,
  slackReviewProposeSupported,
  SLACK_REVIEW_CONVENTIONS_PATH,
  SLACK_REVIEW_CONVENTIONS_TITLE,
  type SlackRepoFix,
  type SlackRepoMiss,
  type SlackRepoNote,
} from "@locus/shared";
import type { SlackReviewerContext, SlackReviewerForge } from "./reviewerDeps.js";

/** Findings a reviewer remembers as dismissed, per repo, for Settings. */
export async function reviewerRepoNotes(
  ctx: SlackReviewerContext,
  reviewerId: string,
): Promise<Record<string, SlackRepoNote[]>> {
  const state = await ctx.loadState();
  return structuredClone(state.reviewers[reviewerId]?.repoNotes ?? {});
}

/** Findings a reviewer remembers as fixed after a review, per repo, for Settings. */
export async function reviewerRepoFixes(
  ctx: SlackReviewerContext,
  reviewerId: string,
): Promise<Record<string, SlackRepoFix[]>> {
  const state = await ctx.loadState();
  return structuredClone(state.reviewers[reviewerId]?.repoFixes ?? {});
}

/** People's comments the reviews missed, per repo, for Settings. */
export async function reviewerRepoMisses(
  ctx: SlackReviewerContext,
  reviewerId: string,
): Promise<Record<string, SlackRepoMiss[]>> {
  const state = await ctx.loadState();
  return structuredClone(state.reviewers[reviewerId]?.repoMisses ?? {});
}

/**
 * Forget remembered misses: one (`index` into that repo's list), a whole repo, or all of a
 * reviewer's. Returns how many were removed.
 */
export async function forgetReviewerRepoMisses(
  ctx: SlackReviewerContext,
  reviewerId: string,
  repo?: string,
  index?: number,
): Promise<number> {
  const state = await ctx.loadState();
  const misses = state.reviewers[reviewerId]?.repoMisses;
  if (!misses) return 0;
  let removed = 0;
  if (repo === undefined) {
    removed = Object.values(misses).reduce((sum, rows) => sum + rows.length, 0);
    delete state.reviewers[reviewerId]!.repoMisses;
  } else if (index === undefined) {
    removed = misses[repo]?.length ?? 0;
    delete misses[repo];
  } else if (misses[repo]?.[index]) {
    misses[repo]!.splice(index, 1);
    if (!misses[repo]!.length) delete misses[repo];
    removed = 1;
  }
  if (removed) await ctx.saveState();
  return removed;
}

/**
 * Forget remembered fixes: one (`index` into that repo's list), a whole repo, or all of a
 * reviewer's. Returns how many were removed.
 */
export async function forgetReviewerRepoFixes(
  ctx: SlackReviewerContext,
  reviewerId: string,
  repo?: string,
  index?: number,
): Promise<number> {
  const state = await ctx.loadState();
  const fixes = state.reviewers[reviewerId]?.repoFixes;
  if (!fixes) return 0;
  let removed = 0;
  if (repo === undefined) {
    removed = Object.values(fixes).reduce((sum, rows) => sum + rows.length, 0);
    delete state.reviewers[reviewerId]!.repoFixes;
  } else if (index === undefined) {
    removed = fixes[repo]?.length ?? 0;
    delete fixes[repo];
  } else if (fixes[repo]?.[index]) {
    fixes[repo]!.splice(index, 1);
    if (!fixes[repo]!.length) delete fixes[repo];
    removed = 1;
  }
  if (removed) await ctx.saveState();
  return removed;
}

/**
 * Forget remembered dismissals: one note (`index` into that repo's list), a whole repo, or all
 * of a reviewer's. Returns how many were removed.
 */
export async function forgetReviewerRepoNotes(
  ctx: SlackReviewerContext,
  reviewerId: string,
  repo?: string,
  index?: number,
): Promise<number> {
  const state = await ctx.loadState();
  const notes = state.reviewers[reviewerId]?.repoNotes;
  if (!notes) return 0;
  let removed = 0;
  if (repo === undefined) {
    removed = Object.values(notes).reduce((sum, rows) => sum + rows.length, 0);
    delete state.reviewers[reviewerId]!.repoNotes;
  } else if (index === undefined) {
    removed = notes[repo]?.length ?? 0;
    delete notes[repo];
  } else if (notes[repo]?.[index]) {
    notes[repo]!.splice(index, 1);
    if (!notes[repo]!.length) delete notes[repo];
    removed = 1;
  }
  if (removed) await ctx.saveState();
  return removed;
}

/**
 * Open a PR that adds a repo's remembered dismissals to its `REVIEW.md` as conventions, and its
 * remembered misses as rules: read the file on the default branch, add the sections, commit it on
 * a new branch, open the PR. The notes and misses are kept; once the PR merges, the reviewer reads
 * them from REVIEW.md anyway. GitHub, GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps.
 */
export async function proposeReviewerRepoNotes(
  ctx: SlackReviewerContext,
  reviewerId: string,
  repo: string,
): Promise<{ url: string; number: number; branch: string; notes: number; misses: number }> {
  const state = await ctx.loadState();
  const notes = state.reviewers[reviewerId]?.repoNotes?.[repo] ?? [];
  const misses = state.reviewers[reviewerId]?.repoMisses?.[repo] ?? [];
  if (!notes.length && !misses.length) {
    throw new Error(`No remembered dismissals or misses for ${repo}`);
  }
  const created = await openRepoFilePull(
    ctx,
    repo,
    ({ existing }) => {
      const withNotes = notes.length ? buildSlackReviewConventions(notes, existing) : existing;
      const content = misses.length ? buildSlackReviewMissRules(misses, withNotes) : withNotes!;
      return {
        content,
        unchangedError: `${SLACK_REVIEW_CONVENTIONS_PATH} already has these conventions`,
      };
    },
    {
      path: SLACK_REVIEW_CONVENTIONS_PATH,
      title: SLACK_REVIEW_CONVENTIONS_TITLE,
      body: (owner, name) =>
        slackReviewConventionsBody(notes.length, `${owner}/${name}`, misses.length),
      branch: (taken) => slackReviewConventionsBranch(new Date(ctx.now()), taken),
    },
  );
  const { branch } = created;
  return {
    url: created.url,
    number: created.number,
    branch,
    notes: notes.length,
    misses: misses.length,
  };
}

/**
 * Commit one file to a new branch of a repo (`host/owner/repo` key) and open a PR from it, with the
 * forge account for that repo: read the file on the default branch, let `build` write the new
 * content from it, refuse when nothing changes, then commit and open the PR. Shared by the
 * REVIEW.md proposal above and rule suggestions (`reviewerRules.ts`). GitHub, GitLab, Bitbucket,
 * Gitea, Forgejo and Azure DevOps.
 */
export async function openRepoFilePull(
  ctx: SlackReviewerContext,
  repo: string,
  build: (input: { existing: string | undefined; base: string }) => {
    content: string;
    unchangedError: string;
  },
  opts: {
    path: string;
    title: string;
    body: (owner: string, name: string) => string;
    branch: (taken: string[]) => string;
  },
): Promise<{ url: string; number: number; branch: string }> {
  const target = parseSlackRepoNotesKey(repo);
  if (!target) throw new Error(`Not a repo: ${repo}`);
  const config = await ctx.store.loadConfig();
  const account = await ctx.forgeAccount(config, target);
  const { listBranches, createPull, commitFileToNewBranch, readFile } = ctx.forge;
  if (
    !slackReviewProposeSupported(account.kind) ||
    !listBranches ||
    !createPull ||
    !commitFileToNewBranch ||
    !readFile
  ) {
    throw new Error(
      `Proposing changes is not supported on this forge (${account.kind}). GitHub, GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps only.`,
    );
  }
  const forge = ctx.forge as Required<SlackReviewerForge>;
  const { owner, repo: name } = target;
  const branches = await forge.listBranches(account, owner, name);
  const base = branches.defaultBranch;
  if (!base) throw new Error(`Couldn't find the default branch of ${owner}/${name}`);
  const existing = await forge.readFile(account, owner, name, opts.path, base);
  const { content, unchangedError } = build({ existing, base });
  if (existing !== undefined && content.trim() === existing.replace(/\r\n/g, "\n").trim()) {
    throw new Error(`${unchangedError} (on ${base})`);
  }
  const branch = opts.branch(branches.branches);
  await forge.commitFileToNewBranch(account, owner, name, {
    branch,
    base,
    path: opts.path,
    content,
    message: opts.title,
    expectNew: existing === undefined,
  });
  const created = await forge.createPull(account, owner, name, {
    title: opts.title,
    body: opts.body(owner, name),
    head: branch,
    base,
  });
  return { url: created.url, number: created.number, branch };
}
