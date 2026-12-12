/**
 * Docs drift (`docsDrift`): when a PR removes or renames a public name, search the repo's docs in
 * the review clone (one `git grep` at HEAD over the doc globs) for mentions of the old name the PR
 * doesn't update, and report each as a finding on the doc line. With `linkedRepos`, the other
 * linked repos are fetched and searched the way cross-repo impact does it. Without a clone the
 * PR's own docs are skipped with a trace note. Never fails a review.
 */
import {
  buildSlackReviewDocsDrift,
  formatSlackDocsDriftNote,
  repoDisplayName,
  resolveForgeAccount,
  slackDocsDriftFindings,
  slackDocsDriftIsDoc,
  slackDocsDriftMentions,
  slackDocsDriftNames,
  slackDocsDriftPathspecs,
  slackDocsDriftPattern,
  type GitForgeAccount,
  type LinkedRepo,
  type ParsedPullUrl,
  type PullFile,
  type SlackDocsDriftLine,
  type SlackDocsDriftName,
  type SlackDocsDriftRecord,
  type SlackReviewComment,
  type SlackReviewDocsDrift,
} from "@locus/shared";
import { git, gitEnv } from "./reviewCheckout.js";
import {
  cloneAndGrepRepo,
  crossRepoTargets,
  parseCrossRepoGrep,
  type CrossRepoGrep,
  type CrossRepoGrepLine,
} from "./reviewerCrossRepo.js";

/** The whole search, own docs and linked repos. */
export const DOCS_DRIFT_TIMEOUT_MS = 60_000;
/** Matching lines kept per doc file (`git grep --max-count`). */
const MAX_PER_FILE = 10;

/** `git grep` the clone's docs at HEAD for any of `patterns`. Tests swap this. */
export type DocsDriftGrep = (input: {
  dir: string;
  patterns: string[];
  pathspecs: string[];
  signal: AbortSignal;
}) => Promise<CrossRepoGrepLine[]>;

export const grepCheckoutDocs: DocsDriftGrep = async ({ dir, patterns, pathspecs, signal }) => {
  const res = await git(
    [
      "grep",
      "-z",
      "-n",
      "-I",
      "-E",
      "--no-color",
      "--full-name",
      `--max-count=${MAX_PER_FILE}`,
      ...patterns.flatMap((pattern) => ["-e", pattern]),
      "HEAD",
      "--",
      ...pathspecs,
    ],
    { cwd: dir, env: gitEnv(), timeoutMs: DOCS_DRIFT_TIMEOUT_MS, signal },
  );
  if (res.code === 1) return [];
  if (res.code !== 0) throw new Error((res.stderr || "grep failed").trim().slice(0, 200));
  return parseCrossRepoGrep(res.stdout, "HEAD");
};

export interface ReviewDocsDriftRead {
  /** The fenced "Docs that mention changed names" section; empty with no mentions. */
  section: string;
  findings: SlackReviewComment[];
  names: SlackDocsDriftName[];
  /** For the trace. */
  note: string;
  /** For the usage line; empty with no mentions. */
  usage: string;
  /** For the run record; unset when no name changed. */
  record?: SlackDocsDriftRecord;
}

const EMPTY: ReviewDocsDriftRead = { section: "", findings: [], names: [], note: "", usage: "" };

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 160);
}

export async function readDocsDrift(input: {
  settings: SlackReviewDocsDrift;
  files: PullFile[];
  /** The review clone at the PR head; the PR's own docs are skipped without it. */
  dir?: string;
  grep?: DocsDriftGrep;
  /** With `settings.linkedRepos`: the other linked repos to search. */
  linked?: {
    pr: Pick<ParsedPullUrl, "repoUrl">;
    repos: () => Promise<LinkedRepo[]>;
    patterns: string[];
    max: number;
    forges: GitForgeAccount[];
    freshToken?: (account: GitForgeAccount) => Promise<GitForgeAccount>;
    parentDir: string;
    grep?: CrossRepoGrep;
  };
  timeoutMs?: number;
}): Promise<ReviewDocsDriftRead> {
  const { settings } = input;
  const isDoc = (path: string) => slackDocsDriftIsDoc(path, settings);
  const names = slackDocsDriftNames(input.files, { max: settings.maxNames, isDoc });
  if (!names.length) {
    return { ...EMPTY, note: "Docs drift: no removed or renamed public names" };
  }
  const label = `Docs drift: ${names.length} changed name${names.length === 1 ? "" : "s"} (${names
    .slice(0, 5)
    .map((row) => `\`${row.name}\``)
    .join(", ")}${names.length > 5 ? ", …" : ""})`;
  const patterns = names.map(slackDocsDriftPattern);
  const controller = new AbortController();
  const timeoutMs = input.timeoutMs ?? DOCS_DRIFT_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const lines: SlackDocsDriftLine[] = [];
  const problems: string[] = [];
  let linkedSearched = 0;
  const own = async () => {
    if (!input.dir) {
      problems.push("this repo's docs skipped: no clone (turn on cloneRepo)");
      return;
    }
    try {
      const found = await (input.grep ?? grepCheckoutDocs)({
        dir: input.dir,
        patterns,
        pathspecs: slackDocsDriftPathspecs(settings),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) lines.push(...found);
    } catch (err) {
      if (!controller.signal.aborted) problems.push(`couldn't search docs (${errorText(err)})`);
    }
  };
  const linked = async () => {
    const opts = input.linked;
    if (!settings.linkedRepos || !opts) return;
    let repos: LinkedRepo[];
    try {
      repos = crossRepoTargets(await opts.repos(), opts.pr, {
        patterns: opts.patterns,
        max: opts.max,
      });
    } catch (err) {
      problems.push(`couldn't read linked repos (${errorText(err)})`);
      return;
    }
    const grep = opts.grep ?? cloneAndGrepRepo;
    // One at a time: a docs search is a side check, not worth three fetches at once.
    for (const repo of repos) {
      if (controller.signal.aborted) return;
      const name = repoDisplayName(repo.checkout.url, repo.name);
      try {
        const resolved = resolveForgeAccount(opts.forges, {
          ...(repo.checkout.accountId ? { accountId: repo.checkout.accountId } : {}),
          kind: repo.checkout.forge,
          url: repo.checkout.url,
        });
        const account =
          resolved && opts.freshToken
            ? await opts.freshToken(resolved).catch(() => resolved)
            : resolved;
        const found = await grep({
          target: {
            repo: name,
            url: repo.checkout.url,
            ...(repo.checkout.ref ? { ref: repo.checkout.ref } : {}),
            ...(account ? { account } : {}),
          },
          patterns,
          parentDir: opts.parentDir,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        linkedSearched++;
        for (const row of found) if (isDoc(row.path)) lines.push({ ...row, repo: name });
      } catch (err) {
        if (!controller.signal.aborted)
          problems.push(`couldn't search ${name} (${errorText(err)})`);
      }
    }
  };
  // An injected search may ignore the signal: the deadline holds either way.
  await Promise.race([
    Promise.all([own(), linked()]),
    new Promise<void>((resolve) => controller.signal.addEventListener("abort", () => resolve())),
  ]);
  clearTimeout(timer);
  const mentions = slackDocsDriftMentions(lines, names, { settings, files: input.files });
  const files = [...new Set(mentions.map((row) => (row.repo ? `${row.repo}:` : "") + row.path))];
  const note = [
    label,
    settings.linkedRepos && input.linked
      ? `searched ${linkedSearched} linked repo${linkedSearched === 1 ? "" : "s"}`
      : "",
    mentions.length
      ? `${mentions.length} stale mention${mentions.length === 1 ? "" : "s"} in ${files.slice(0, 5).join(", ")}${files.length > 5 ? ", …" : ""}`
      : "no stale mentions",
    ...problems,
    timedOut ? `stopped after ${Math.round(timeoutMs / 1000)}s` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return {
    section: buildSlackReviewDocsDrift(mentions, names),
    findings: slackDocsDriftFindings(mentions, names, settings.severity),
    names,
    note,
    usage: formatSlackDocsDriftNote(mentions.length),
    record: {
      names: names.length,
      mentions: mentions.length,
      ...(settings.linkedRepos && input.linked ? { linkedRepos: linkedSearched } : {}),
    },
  };
}
