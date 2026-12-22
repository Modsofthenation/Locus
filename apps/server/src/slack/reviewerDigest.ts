/**
 * The daily channel digest and stale-PR nudges (`digest`, `staleNudge`). No model call: the
 * digest lists open PRs from the reviewer's state and one forge read each (bounded per digest),
 * and a nudge is one reply in a review thread after a PR sat idle. Both reach the service's Slack
 * posts through `SlackReviewerContext`; the text and timing are pure helpers in
 * `@locus/shared` (`slackReviewerDigest.ts`).
 */
import {
  formatSlackDigest,
  formatSlackSpotChecks,
  formatSlackRecommendations,
  slackReviewerRecommendations,
  summarizeSlackReviewStats,
  pickSlackSpotChecks,
  type SlackSpotCheck,
  formatSlackStaleNudge,
  matchesDismissedFinding,
  parsePullUrl,
  resolveForgeAccount,
  slackDigestDue,
  slackLocalDate,
  slackReviewAuthorMention,
  slackReviewPullKey,
  slackReviewPullLabel,
  slackStaleNudgeDue,
  SLACK_DIGEST_MAX_READS,
  SLACK_STALE_NUDGE_MAX_KEPT,
  SLACK_STALE_NUDGE_MAX_READS,
  SLACK_STALE_NUDGE_RECHECK_MS,
  type GitForgeAccount,
  type LocusConfig,
  type ParsedPullUrl,
  type PullCheck,
  type PullCommit,
  type PullRequestRef,
  type SlackDigestPull,
  type SlackReviewer,
} from "@locus/shared";
import { withFreshForgeToken } from "../git/forgeOauth.js";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import { autoReviewRepoList } from "./reviewerAutoReview.js";
import {
  legacyReviewedSha,
  recordReviewerStats,
  reviewerStateFor,
  SKIP_THREAD_KEY,
  type ReviewedEntry,
  type ReviewerState,
  type StateFile,
} from "./reviewerState.js";

/** Reviewed PRs (beyond watched threads) the digest looks at: reviewed in the last this long. */
export const SLACK_DIGEST_REVIEWED_MS = 14 * 24 * 60 * 60_000;
/** Nudge checks run at most this often per reviewer. */
export const SLACK_STALE_NUDGE_POLL_MS = 10 * 60_000;

/** `host/owner/repo#12` (a `slackReviewPullKey`) as a parsed PR. */
export function parseSlackPullKey(key: string): ParsedPullUrl | undefined {
  const match = /^([^/]+)\/(.+)\/([^/#]+)#(\d+)$/.exec(key.trim());
  if (!match) return undefined;
  const [, host, owner, repo, num] = match as unknown as [string, string, string, string, string];
  const number = Number(num);
  if (!Number.isInteger(number) || number <= 0) return undefined;
  return { host, owner, repo, number, repoUrl: `https://${host}/${owner}/${repo}` };
}

/** Open findings of the last review (dismissed ones left out), by severity. */
export function slackOpenFindings(entry: ReviewedEntry | undefined): {
  blockers: number;
  majors: number;
  open: number;
} {
  const open = (entry?.findings ?? []).filter(
    (row) => !matchesDismissedFinding(row, entry?.dismissed),
  );
  return {
    blockers: open.filter((row) => row.severity === "blocker").length,
    majors: open.filter((row) => row.severity === "major").length,
    open: open.length,
  };
}

function failing(checks: readonly PullCheck[] | undefined): boolean {
  return (checks ?? []).some((row) => row.status === "failure" || row.status === "error");
}

/** One digest row from what the reviewer remembers and what the forge says now. */
export function slackDigestRow(input: {
  key: string;
  pr: ParsedPullUrl;
  entry?: ReviewedEntry;
  pull: {
    url?: string;
    title?: string;
    author?: string;
    createdAt?: string;
    headSha?: string;
    checks?: readonly PullCheck[];
    checkState?: PullRequestRef["checkState"];
  };
}): SlackDigestPull {
  const { entry, pull } = input;
  const reviewedSha = entry?.reviewedSha ?? legacyReviewedSha(entry);
  return {
    key: input.key,
    url: pull.url || `${input.pr.repoUrl}/pull/${input.pr.number}`,
    label: slackReviewPullLabel(input.pr),
    ...(pull.title ? { title: pull.title } : {}),
    ...(pull.author ? { author: pull.author } : {}),
    ...(pull.createdAt ? { createdAt: pull.createdAt } : {}),
    ...(entry && entry.outcome !== "answered"
      ? { ...(entry.partial ? { partial: true } : {}), outcome: entry.outcome }
      : {}),
    ...slackOpenFindings(entry),
    ciFailing: failing(pull.checks) || pull.checkState === "failure",
    newCommits: Boolean(reviewedSha && pull.headSha && reviewedSha !== pull.headSha),
  };
}

async function freshAccount(
  ctx: SlackReviewerContext,
  resolved: GitForgeAccount,
): Promise<GitForgeAccount> {
  return ctx.deps.freshForgeToken
    ? ctx.deps.freshForgeToken(resolved)
    : withFreshForgeToken(ctx.store, resolved, ctx.deps.fetch ?? fetch);
}

/**
 * The open PRs the reviewer knows about: its watched threads, the PRs it reviewed in the last
 * 14 days, and, with `autoReview`, the open PRs of its repos (one listing per repo). Listed PRs
 * need no further read; the others are read one by one, at most `SLACK_DIGEST_MAX_READS`.
 * Drafts, merged and closed PRs are left out.
 */
export async function collectSlackDigestPulls(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  state: StateFile,
  config: LocusConfig,
): Promise<SlackDigestPull[]> {
  const rs = reviewerStateFor(state, reviewer);
  const out = new Map<string, SlackDigestPull>();
  const listedRepos = new Set<string>();
  if (reviewer.autoReview && reviewer.repos.length && ctx.forge.listPulls) {
    const resolved = resolveForgeAccount(config.forges ?? [], {});
    const account = resolved ? await freshAccount(ctx, resolved).catch(() => undefined) : undefined;
    if (account) {
      for (const full of await autoReviewRepoList(ctx, reviewer, account)) {
        const slash = full.indexOf("/");
        let rows: Array<Omit<PullRequestRef, "repoId">>;
        try {
          rows = await ctx.forge.listPulls(account, full.slice(0, slash), full.slice(slash + 1));
        } catch {
          continue;
        }
        listedRepos.add(full.toLowerCase());
        for (const row of rows) {
          const pr = parsePullUrl(row.url);
          if (!pr || row.draft || row.state !== "open") continue;
          const key = slackReviewPullKey(pr);
          out.set(key, slackDigestRow({ key, pr, entry: rs.reviewed[key], pull: row }));
        }
      }
    }
  }
  const candidates: Array<{ key: string; pr: ParsedPullUrl; at: number }> = [];
  const seen = new Set(out.keys());
  const add = (key: string, pr: ParsedPullUrl | undefined, at: string | undefined) => {
    if (!pr || seen.has(key)) return;
    seen.add(key);
    // A PR in a repo listed above that wasn't listed open is merged, closed or a draft.
    if (listedRepos.has(`${pr.owner}/${pr.repo}`.toLowerCase())) return;
    candidates.push({ key, pr, at: Date.parse(at ?? "") || 0 });
  };
  for (const [key, thread] of Object.entries(rs.threads ?? {})) {
    if (key.includes(SKIP_THREAD_KEY)) continue;
    add(key, parsePullUrl(thread.url), thread.at);
  }
  const since = ctx.now() - SLACK_DIGEST_REVIEWED_MS;
  for (const [key, entry] of Object.entries(rs.reviewed)) {
    if (Date.parse(entry.at) < since) continue;
    add(key, parseSlackPullKey(key), entry.at);
  }
  candidates.sort((a, b) => b.at - a.at);
  for (const row of candidates.slice(0, SLACK_DIGEST_MAX_READS)) {
    const pull = await ctx.readPull(row.pr);
    if (!pull || pull.state !== "open" || pull.draft) continue;
    out.set(
      row.key,
      slackDigestRow({ key: row.key, pr: row.pr, entry: rs.reviewed[row.key], pull }),
    );
  }
  return [...out.values()];
}

export interface SlackDigestResult {
  posted: boolean;
  /** The post's Slack ts. */
  ts?: string;
  /** Open PRs found. */
  pulls: number;
  text?: string;
  reason?: string;
}

/**
 * Build and post the digest. With nothing to list nothing is posted. Records the post so the
 * channel scan never takes its PR links for a request; `scheduled` also marks today as done.
 */
export async function postSlackDigest(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  state: StateFile,
  config: LocusConfig,
  scheduled: boolean,
): Promise<SlackDigestResult> {
  const pulls = await collectSlackDigestPulls(ctx, reviewer, state, config);
  const rs = reviewerStateFor(state, reviewer);
  const digest = (rs.digest ??= {});
  if (scheduled) digest.lastDate = slackLocalDate(new Date(ctx.now()));
  // An accuracy-watch drop since the last digest goes at the end, even with no PR to list.
  const watchNote = rs.accuracyWatch?.digestNote;
  const spotChecks = slackDigestSpotChecks(ctx, reviewer, rs);
  const spotText = formatSlackSpotChecks(spotChecks, (pick) =>
    pick.threadTs ? slackArchiveLink(reviewer.channelId, pick.threadTs) : undefined,
  );
  const tips = slackDigestTips(ctx, reviewer, rs);
  const text = [
    formatSlackDigest(pulls, ctx.now()),
    spotText,
    formatSlackRecommendations(tips),
    watchNote,
    reviewer.outcomeWatch.enabled && Object.keys(rs.monitoring ?? {}).length
      ? ":warning: Post-merge monitoring degraded. Failed sources will retry."
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  if (!text) return { posted: false, pulls: 0, reason: "No open PRs to list" };
  const ts = await ctx.postToChannel(reviewer, text);
  if (!ts) return { posted: false, pulls: pulls.length, text, reason: "Slack refused the post" };
  digest.lastTs = ts;
  if (watchNote) delete rs.accuracyWatch!.digestNote;
  markSpotChecks(rs, spotChecks, ctx.now());
  for (const tip of tips) (digest.tips ??= {})[tip.id] = new Date(ctx.now()).toISOString();
  return { posted: true, ts, pulls: pulls.length, text };
}

/**
 * Findings for the digest to ask about (`digest.spotChecks`): from PRs with a watched review
 * thread, where a `#N 👍` reply is counted, picked at random but the same for the same day.
 */
export function slackDigestSpotChecks(
  ctx: Pick<SlackReviewerContext, "now">,
  reviewer: SlackReviewer,
  rs: ReviewerState,
): SlackSpotCheck[] {
  const count = reviewer.digest.spotChecks ?? 0;
  if (count <= 0) return [];
  const candidates = Object.entries(rs.threads ?? {}).flatMap(([key, thread]) => {
    const entry = rs.reviewed[key];
    const pr = parsePullUrl(thread.url);
    return entry && pr
      ? [{ key, label: slackReviewPullLabel(pr), url: thread.url, threadTs: thread.ts, entry }]
      : [];
  });
  return pickSlackSpotChecks(candidates, {
    count,
    seed: `${reviewer.id}:${slackLocalDate(new Date(ctx.now()))}`,
    now: ctx.now(),
  });
}

/** A tip is repeated in the digest at most this often. */
export const SLACK_DIGEST_TIP_EVERY_MS = 7 * 24 * 60 * 60_000;

/** Feature tips for the digest: at most one, and none shown in the last week. */
export function slackDigestTips(
  ctx: Pick<SlackReviewerContext, "now">,
  reviewer: SlackReviewer,
  rs: ReviewerState,
): ReturnType<typeof slackReviewerRecommendations> {
  const stats = summarizeSlackReviewStats(rs.stats, { now: ctx.now() });
  return slackReviewerRecommendations(reviewer, stats)
    .filter((tip) => {
      const shown = rs.digest?.tips?.[tip.id];
      return !shown || ctx.now() - Date.parse(shown) >= SLACK_DIGEST_TIP_EVERY_MS;
    })
    .slice(0, 1);
}

/** Remember what was asked, so votes on exactly these findings count as the sample. */
function markSpotChecks(rs: ReviewerState, picks: SlackSpotCheck[], now: number): void {
  if (!picks.length) return;
  const at = new Date(now).toISOString();
  for (const pick of picks) {
    const entry = rs.reviewed[pick.key];
    if (!entry) continue;
    const ids = entry.spotCheck?.sha === pick.sha ? entry.spotCheck.ids : [];
    entry.spotCheck = { sha: pick.sha, ids: [...new Set([...ids, pick.id])], at };
  }
  recordReviewerStats(rs, { spotChecks: { asked: picks.length } }, now);
}

/** A link to a Slack message that opens in the user's workspace. */
export function slackArchiveLink(channelId: string, ts: string): string {
  return `https://slack.com/archives/${channelId}/p${ts.replace(".", "")}`;
}

/** Post today's digest when it is due. True when state changed. */
export async function pollSlackDigest(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  state: StateFile,
  config: LocusConfig,
): Promise<boolean> {
  const rs = reviewerStateFor(state, reviewer);
  if (!slackDigestDue(reviewer.digest, new Date(ctx.now()), rs.digest?.lastDate)) return false;
  await postSlackDigest(ctx, reviewer, state, config, true);
  return true;
}

/** The newest commit date in `commits` (ms), or NaN. */
function lastCommitAt(commits: readonly PullCommit[] | undefined): number {
  let out = Number.NaN;
  for (const row of commits ?? []) {
    const at = Date.parse(row.createdAt ?? "");
    if (Number.isFinite(at) && !(at <= out)) out = at;
  }
  return out;
}

/** The newest of the given times (ms), skipping unknown ones; NaN when none is known. */
function newest(...times: number[]): number {
  const known = times.filter(Number.isFinite);
  return known.length ? Math.max(...known) : Number.NaN;
}

/**
 * `staleNudge`: in each watched review thread whose last review, last reply and last nudge are
 * all older than `afterHours`, read the PR (at most `SLACK_STALE_NUDGE_MAX_READS` per call, each
 * thread at most hourly) and, when it is still open with no newer commit, post one nudge
 * mentioning the author through `authorSlackIds`. At most `maxPerPr` per PR. True when state
 * changed.
 */
export async function pollStaleNudges(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  state: StateFile,
  checked: Map<string, number>,
): Promise<boolean> {
  if (!reviewer.staleNudge.enabled) return false;
  const rs = reviewerStateFor(state, reviewer);
  const now = ctx.now();
  let reads = 0;
  let dirty = false;
  for (const [key, thread] of Object.entries(rs.threads ?? {})) {
    if (key.includes(SKIP_THREAD_KEY)) continue;
    const prior = rs.nudges?.[key];
    const count = prior?.count ?? 0;
    const local = newest(
      Date.parse(thread.at),
      Number(thread.cursor) * 1000,
      Date.parse(prior?.at ?? ""),
    );
    if (!slackStaleNudgeDue({ nudge: reviewer.staleNudge, now, lastActivity: local, count }))
      continue;
    const checkKey = `${reviewer.id}:${key}`;
    const last = checked.get(checkKey);
    if (last !== undefined && now - last < SLACK_STALE_NUDGE_RECHECK_MS) continue;
    if (reads >= SLACK_STALE_NUDGE_MAX_READS) break;
    reads++;
    checked.set(checkKey, now);
    const pr = parsePullUrl(thread.url);
    if (!pr) continue;
    const pull = await ctx.readPull(pr);
    if (!pull || pull.state !== "open") continue;
    const lastActivity = newest(local, lastCommitAt(pull.commits));
    if (!slackStaleNudgeDue({ nudge: reviewer.staleNudge, now, lastActivity, count })) continue;
    const text = formatSlackStaleNudge({
      url: thread.url,
      label: slackReviewPullLabel(pr),
      mention: slackReviewAuthorMention(reviewer, pull.author),
      idleMs: now - lastActivity,
      open: slackOpenFindings(rs.reviewed[key]).open,
    });
    const ts = await ctx.postInThread(reviewer, thread.ts, text);
    if (!ts) continue;
    recordNudge(rs, key, now);
    dirty = true;
  }
  return dirty;
}

function recordNudge(rs: ReviewerState, key: string, now: number): void {
  const nudges = (rs.nudges ??= {});
  nudges[key] = { count: (nudges[key]?.count ?? 0) + 1, at: new Date(now).toISOString() };
  const keys = Object.entries(nudges)
    .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
    .map(([row]) => row);
  for (const stale of keys.slice(SLACK_STALE_NUDGE_MAX_KEPT)) delete nudges[stale];
}
