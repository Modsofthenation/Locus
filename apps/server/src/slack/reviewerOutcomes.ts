/**
 * Outcome watch (`outcomeWatch`): when a watched thread's PR is seen merged, it is kept in the
 * reviewer's state for `days` days. Each poll checks at most `SLACK_OUTCOME_CHECKS_PER_POLL` of
 * them, each at most every `SLACK_OUTCOME_CHECK_MS`: the base branch's commits since the merge for
 * a revert or a bug fix of lines the PR added (`findSlackBenchmarkLaterBugs`, one listing and at
 * most `SLACK_OUTCOME_DIFFS_PER_CHECK` diffs), and Sentry for issues first seen after the merge in
 * a changed file. New outcomes are posted in the review thread, counted in the accuracy ledger,
 * kept in `outcomes`, and misses are added to the reviewer's `Escaped bugs` benchmark set. The
 * pure parts are in `@locus/shared` (`slackReviewOutcomes.ts`).
 */
import {
  addSlackOutcomeWatch,
  dueSlackOutcomeWatches,
  expireSlackOutcomeWatches,
  formatSlackOutcome,
  integrationHasToken,
  mergeSlackEscapedExpected,
  mergeSlackOutcomes,
  parsePullUrl,
  parseSlackOutcomeSentryIssues,
  slackEscapedBugCase,
  slackOutcomeFindings,
  slackOutcomeFromBug,
  slackOutcomeFromSentry,
  slackOutcomeSentrySearches,
  slackOutcomeStatsDelta,
  slackOutcomeWatchEntry,
  slackReviewProductionFiles,
  slackReviewPullKey,
  slackReviewPullLabel,
  SLACK_ESCAPED_BUGS_SET,
  SLACK_OUTCOME_CHECK_MS,
  SLACK_OUTCOME_DIFFS_PER_CHECK,
  SLACK_OUTCOME_SENTRY_MAX,
  type GitForgeAccount,
  type IntegrationAccount,
  type LocusConfig,
  type ParsedPullUrl,
  type PullRequestDetail,
  type SlackBenchmarkBugHit,
  type SlackBenchmarkCase,
  type SlackProductionIssue,
  type SlackReviewer,
  type SlackReviewOutcomeRecord,
} from "@locus/shared";
import { IntegrationsClient } from "../integrations/integrations.js";
import type { SlackReviewBenchmarks } from "./reviewBenchmark.js";
import { findSlackBenchmarkLaterBugs, forgeBenchmarkHistory } from "./reviewBenchmarkBugs.js";
import type { SlackReviewerForge } from "./reviewerDeps.js";
import { recordReviewerStats, type ReviewerState } from "./reviewerState.js";

/** Sentry lookups of one check together. */
const OUTCOME_SENTRY_TIMEOUT_MS = 10_000;

type SentryClient = {
  call: (
    name: "sentry_search",
    args: Record<string, unknown>,
    rows: IntegrationAccount[] | undefined,
  ) => Promise<{ ok: boolean; output: string }>;
};

/**
 * Start watching a PR the reviewer reviewed, once it is seen merged. Needs a review that ran to
 * the end and a merge time from the forge. Returns whether the state changed.
 */
export function watchMergedPull(
  rs: ReviewerState,
  reviewer: Pick<SlackReviewer, "outcomeWatch">,
  pr: ParsedPullUrl,
  pull: Pick<PullRequestDetail, "state" | "mergedAt" | "baseRef" | "title"> | undefined,
  opts: { url: string; threadTs?: string; now: number },
): boolean {
  if (!reviewer.outcomeWatch.enabled || pull?.state !== "merged") return false;
  const key = slackReviewPullKey(pr);
  const reviewed = rs.reviewed[key];
  if (!reviewed?.reviewedSha) return false;
  if (rs.outcomeWatch?.some((row) => row.key === key)) return false;
  const entry = slackOutcomeWatchEntry({
    key,
    url: opts.url,
    pr: slackReviewPullLabel(pr),
    title: pull.title ?? "",
    ...(opts.threadTs ? { threadTs: opts.threadTs } : {}),
    ...(pull.mergedAt ? { mergedAt: pull.mergedAt } : {}),
    ...(pull.baseRef ? { baseRef: pull.baseRef } : {}),
    findings: slackOutcomeFindings({
      ...(reviewed.findings ? { findings: reviewed.findings } : {}),
      ...(reviewed.dismissed ? { dismissed: reviewed.dismissed } : {}),
    }),
    days: reviewer.outcomeWatch.days,
    now: opts.now,
  });
  if (!entry) return false;
  rs.outcomeWatch = addSlackOutcomeWatch(rs.outcomeWatch, entry);
  return true;
}

/** What a check needs from the service. Tests swap any of it. */
export interface OutcomeWatchHost {
  forge: SlackReviewerForge;
  readPull(pr: ParsedPullUrl): Promise<Omit<PullRequestDetail, "repoId"> | undefined>;
  forgeAccount(config: LocusConfig, pr: ParsedPullUrl): Promise<GitForgeAccount>;
  postInThread(reviewer: SlackReviewer, threadTs: string, text: string): Promise<unknown>;
  /** Add missed outcomes to the `Escaped bugs` set; see `addEscapedBugCase`. */
  benchmarks?: Pick<
    SlackReviewBenchmarks,
    "listSets" | "getSet" | "createSet" | "addCase" | "updateCase"
  >;
  sentry?: SentryClient;
  fetchFn?: typeof fetch;
  now(): number;
}

/**
 * Check the watched merged PRs that are due. Returns whether the state changed. Never throws for
 * one PR: a failed read waits for the next check.
 */
export async function pollOutcomeWatch(
  host: OutcomeWatchHost,
  reviewer: SlackReviewer,
  rs: ReviewerState,
  config: LocusConfig,
): Promise<boolean> {
  if (!rs.outcomeWatch?.length) return false;
  const now = host.now();
  let dirty = false;
  const kept = expireSlackOutcomeWatches(rs.outcomeWatch, now);
  if (kept.length !== rs.outcomeWatch.length) {
    rs.outcomeWatch = kept;
    dirty = true;
  }
  for (const key of Object.keys(rs.monitoring ?? {})) {
    if (!kept.some((e) => e.url === key)) {
      delete rs.monitoring![key];
      dirty = true;
    }
  }
  if (!reviewer.outcomeWatch.enabled) return dirty;
  for (const entry of dueSlackOutcomeWatches(rs.outcomeWatch, now)) {
    entry.nextCheck = new Date(now + SLACK_OUTCOME_CHECK_MS).toISOString();
    dirty = true;
    const pr = parsePullUrl(entry.url);
    if (!pr) continue;
    let degraded = false;
    const fail = () => {
      if (degraded) return;
      degraded = true;
      const failures = (rs.monitoring?.[entry.url]?.failures ?? 0) + 1;
      (rs.monitoring ??= {})[entry.url] = { at: new Date(now).toISOString(), failures };
      entry.nextCheck = new Date(
        now + Math.min(SLACK_OUTCOME_CHECK_MS, 900000 * 2 ** Math.min(5, failures - 1)),
      ).toISOString();
    };
    const pull = await host.readPull(pr).catch(() => undefined);
    if (!pull) {
      fail();
      continue;
    }
    const hits = reviewer.outcomeWatch.commits
      ? await laterBugs(host, config, pr, pull, entry.mergedAt, fail).catch(() => {
          fail();
          return [];
        })
      : [];
    const issues = reviewer.outcomeWatch.sentry
      ? await newSentryIssues(host, reviewer, config, pr, pull, entry.mergedAt, fail).catch(() => {
          fail();
          return [];
        })
      : [];
    if (!degraded && rs.monitoring) delete rs.monitoring[entry.url];
    const freshHits = hits.filter((hit) => !entry.seen.includes(hit.sha));
    const freshIssues = issues.filter((issue) => !entry.seen.includes(`sentry:${issue.shortId}`));
    if (!freshHits.length && !freshIssues.length) continue;
    entry.seen = [
      ...entry.seen,
      ...freshHits.map((hit) => hit.sha),
      ...freshIssues.map((issue) => `sentry:${issue.shortId}`),
    ].slice(-100);
    const records: SlackReviewOutcomeRecord[] = [
      ...freshHits.map((hit) =>
        slackOutcomeFromBug({
          entry,
          hit,
          prFiles: pull.files,
          ...(hit.at ? { committedAt: hit.at } : {}),
          now,
        }),
      ),
      ...freshIssues.map((issue) => slackOutcomeFromSentry({ entry, issue, now })),
    ];
    rs.outcomes = mergeSlackOutcomes(rs.outcomes, records);
    recordReviewerStats(rs, slackOutcomeStatsDelta(records), now);
    if (reviewer.outcomeWatch.postInThread && entry.threadTs) {
      for (const row of records) {
        await host
          .postInThread(reviewer, entry.threadTs, formatSlackOutcome(row))
          .catch(() => undefined);
      }
    }
    if (reviewer.outcomeWatch.addToBenchmark && host.benchmarks) {
      const missed = records.filter((row) => row.verdict === "missed");
      const missedHits = freshHits.filter((hit) =>
        missed.some((row) => row.kind !== "sentry" && hit.sha.startsWith(row.ref)),
      );
      const missedSentry = missed
        .filter((row) => row.kind === "sentry" && row.path)
        .map((row) => ({ path: row.path!, ref: row.ref, subject: row.subject }));
      const baseSha = pull.commits[0]?.parents?.[0];
      const made =
        baseSha && pull.headSha
          ? slackEscapedBugCase({
              url: entry.url,
              title: entry.title,
              baseSha,
              headSha: pull.headSha,
              hits: missedHits,
              sentry: missedSentry,
              prFiles: pull.files,
            })
          : undefined;
      if (made) {
        await addEscapedBugCase(host.benchmarks, reviewer.id, made).catch(() => undefined);
      }
    }
  }
  return dirty;
}

async function laterBugs(
  host: OutcomeWatchHost,
  config: LocusConfig,
  pr: ParsedPullUrl,
  pull: Omit<PullRequestDetail, "repoId">,
  mergedAt: string,
  onReadFailure: () => void,
): Promise<SlackBenchmarkBugHit[]> {
  const history = forgeBenchmarkHistory(host.forge);
  if (!history) return [];
  const account = await host.forgeAccount(config, pr);
  // The watch keeps its own merge time: some forges stop reporting it on later reads.
  const merged = { ...pull, mergedAt: pull.mergedAt ?? mergedAt };
  const windowDays = Math.max(1, Math.ceil((host.now() - Date.parse(mergedAt)) / 86_400_000));
  return findSlackBenchmarkLaterBugs({
    history,
    account,
    pr,
    pull: merged,
    budget: { diffs: SLACK_OUTCOME_DIFFS_PER_CHECK },
    windowDays,
    onReadFailure,
  });
}

async function newSentryIssues(
  host: OutcomeWatchHost,
  reviewer: SlackReviewer,
  config: LocusConfig,
  pr: ParsedPullUrl,
  pull: Omit<PullRequestDetail, "repoId">,
  mergedAt: string,
  onReadFailure: () => void,
): Promise<Array<SlackProductionIssue & { firstSeen?: string }>> {
  const rows = config.integrations ?? [];
  if (!rows.some((row) => row.kind === "sentry" && integrationHasToken(row))) return [];
  const files = slackReviewProductionFiles(pull.files, { ignorePaths: reviewer.ignorePaths });
  if (!files.length) return [];
  const searches = slackOutcomeSentrySearches({
    files,
    settings: reviewer.productionContext,
    repo: pr,
    mergedAt,
    now: host.now(),
  });
  const client =
    host.sentry ??
    new IntegrationsClient((input, init) =>
      (host.fetchFn ?? fetch)(input, {
        ...init,
        signal: AbortSignal.timeout(OUTCOME_SENTRY_TIMEOUT_MS),
      }),
    );
  const found = await Promise.all(
    searches.map(async (search) => {
      const got = await client
        .call("sentry_search", { ...search.args }, rows)
        .catch(() => ({ ok: false, output: "" }));
      if (!got.ok) onReadFailure();
      return got.ok
        ? (parseSlackOutcomeSentryIssues(got.output, search.files, mergedAt) ?? [])
        : [];
    }),
  );
  const byId = new Map<string, SlackProductionIssue & { firstSeen?: string }>();
  for (const issue of found.flat()) if (!byId.has(issue.shortId)) byId.set(issue.shortId, issue);
  return [...byId.values()].slice(0, SLACK_OUTCOME_SENTRY_MAX);
}

/**
 * Add a missed outcome's case to the reviewer's `Escaped bugs` set, made on first use. A case for
 * the same PR and head gets the new expected findings merged in.
 */
export async function addEscapedBugCase(
  benchmarks: NonNullable<OutcomeWatchHost["benchmarks"]>,
  reviewerId: string,
  made: Omit<SlackBenchmarkCase, "id" | "pr">,
): Promise<void> {
  const sets = await benchmarks.listSets(reviewerId);
  const existing = sets.find((row) => row.name === SLACK_ESCAPED_BUGS_SET);
  if (!existing) {
    await benchmarks.createSet(reviewerId, { name: SLACK_ESCAPED_BUGS_SET, cases: [made] });
    return;
  }
  const { set } = await benchmarks.getSet(reviewerId, existing.id);
  const same = set.cases.find((row) => row.url === made.url && row.headSha === made.headSha);
  if (same) {
    await benchmarks.updateCase(reviewerId, set.id, same.id, {
      expected: mergeSlackEscapedExpected(same.expected, made.expected),
    });
    return;
  }
  await benchmarks.addCase(reviewerId, set.id, made);
}
