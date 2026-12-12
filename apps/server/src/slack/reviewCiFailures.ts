/**
 * CI failures (`ciFailures`): read the failing checks at the PR head before the model runs. Each
 * of the most relevant (at most `maxJobs`) gets its job log through the forge's CI report (GitHub
 * Actions job logs, GitLab job traces), cut down to the error section by `condenseCiLog`. With
 * `flaky`, a check that also passed on a re-run of the head commit, or fails on the base branch's
 * latest commit too, is marked "likely flaky / pre-existing". Other forges are skipped with a
 * trace note. Never throws: a failed read leaves the section out.
 */
import {
  buildSlackReviewCiFailures,
  forgeLabel,
  formatSlackCiFailuresNote,
  rankSlackCiFailures,
  slackCiFailureRow,
  slackCiFlaky,
  type CiCheckAttempt,
  type CiFailure,
  type GitForgeAccount,
  type ParsedPullUrl,
  type PullCheck,
  type SlackCiFailureRead,
  type SlackCiFlakyKind,
  type SlackReviewCiFailures,
  type SlackReviewCiFailuresRecord,
} from "@locus/shared";
import type { SlackReviewerForge } from "./reviewerDeps.js";

/** What `readCiFailures` found: the fenced prompt section, the run record, and a trace note. */
export interface CiFailuresRead {
  section: string;
  record?: SlackReviewCiFailuresRecord;
  note: string;
}

export const NO_CI_FAILURES: CiFailuresRead = { section: "", note: "" };

/** Forges whose job logs the CI report can read. */
const LOG_FORGES = new Set<GitForgeAccount["kind"]>(["github", "gitlab"]);

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 160);
}

export async function readCiFailures(input: {
  forge: SlackReviewerForge;
  account: GitForgeAccount;
  pr: ParsedPullUrl;
  pull: { headSha: string; baseRef: string; checks: PullCheck[] };
  settings: SlackReviewCiFailures;
}): Promise<CiFailuresRead> {
  const { forge, account, pr, pull, settings } = input;
  const failing = pull.checks.filter((row) => row.status === "failure" || row.status === "error");
  if (!failing.length) return NO_CI_FAILURES;
  if (!LOG_FORGES.has(account.kind) || !forge.ciReport) {
    return {
      ...NO_CI_FAILURES,
      note: `CI failures: skipped, job logs aren't available on ${forgeLabel(account.kind)}`,
    };
  }
  try {
    const flaky = settings.flaky ? await readFlaky(forge, account, pr, pull, failing) : new Map();
    const ranked = rankSlackCiFailures(failing, flaky);
    const picked = ranked.slice(0, settings.maxJobs);
    const reads = await Promise.all(
      picked.map(async (check): Promise<SlackCiFailureRead> => {
        const failure = await readOne(forge, account, pr, pull, check, settings.maxLogChars);
        const kind = flaky.get(check.name);
        return { failure, ...(kind ? { flaky: kind } : {}) };
      }),
    );
    const skipped = ranked.length - picked.length;
    const record: SlackReviewCiFailuresRecord = {
      checks: reads.map(slackCiFailureRow),
      ...(skipped > 0 ? { skipped } : {}),
    };
    return {
      section: buildSlackReviewCiFailures(reads, {
        headSha: pull.headSha,
        maxLogChars: settings.maxLogChars,
      }),
      record,
      note: formatSlackCiFailuresNote(record),
    };
  } catch (err) {
    return { ...NO_CI_FAILURES, note: `CI failures: read failed (${errorText(err)})` };
  }
}

/** The failing check's condensed log: the CI report scoped to its name, the exact match kept. */
async function readOne(
  forge: SlackReviewerForge,
  account: GitForgeAccount,
  pr: ParsedPullUrl,
  pull: { headSha: string; checks: PullCheck[] },
  check: PullCheck,
  maxChars: number,
): Promise<CiFailure> {
  const fallback: CiFailure = {
    name: check.name,
    status: check.status,
    ...(check.url ? { url: check.url } : {}),
    source: "other",
    logAvailable: false,
  };
  try {
    const report = await forge.ciReport!(account, pr.owner, pr.repo, {
      number: pr.number,
      headSha: pull.headSha,
      checks: pull.checks,
      check: check.name,
      maxChars,
      // `check` is a substring filter: read a few so the exact name gets its log.
      maxLogs: 3,
    });
    const want = check.name.trim().toLowerCase();
    const exact = report.failures.find((row) => row.name.trim().toLowerCase() === want);
    return (
      exact ??
      report.failures[0] ?? { ...fallback, note: "The forge listed no such failing check." }
    );
  } catch (err) {
    return { ...fallback, note: `Log fetch failed: ${errorText(err)}` };
  }
}

/**
 * Failing checks that look flaky or pre-existing: every run at the head commit (re-runs
 * included) and at the base branch's latest commit. A forge that can't list them marks none.
 */
async function readFlaky(
  forge: SlackReviewerForge,
  account: GitForgeAccount,
  pr: ParsedPullUrl,
  pull: { headSha: string; baseRef: string },
  failing: PullCheck[],
): Promise<Map<string, SlackCiFlakyKind>> {
  const out = new Map<string, SlackCiFlakyKind>();
  if (!forge.ciAttempts) return out;
  const attempts = (sha: string): Promise<CiCheckAttempt[] | undefined> =>
    forge.ciAttempts!(account, pr.owner, pr.repo, sha).catch(() => undefined);
  const baseSha = async () => {
    if (!pull.baseRef || !forge.latestCommitSha) return undefined;
    const sha = await forge
      .latestCommitSha(account, pr.owner, pr.repo, pull.baseRef)
      .catch(() => undefined);
    return sha && sha !== pull.headSha ? attempts(sha) : undefined;
  };
  const [head, base] = await Promise.all([attempts(pull.headSha), baseSha()]);
  for (const check of failing) {
    const kind = slackCiFlaky(check.name, head, base);
    if (kind) out.set(check.name, kind);
  }
  return out;
}
