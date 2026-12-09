/**
 * Open-PR overlap (`overlapCheck`): list the repo's other open PRs, read each one's diff (cached
 * by head SHA, so a PR that hasn't moved is read once), and find clashes with the PR under review
 * (`findSlackReviewOverlaps`): same lines edited, a file removed or renamed under it, or uses of a
 * name one of them removes or renames. Read through the forge API only, no clone. Never fails a
 * review: an error or the time limit is a trace note.
 */
import {
  buildSlackReviewOverlap,
  findSlackReviewOverlaps,
  formatSlackOverlapForge,
  formatSlackOverlapVar,
  slackReviewOverlapUsage,
  slackReviewStackNumbers,
  type GitForgeAccount,
  type ParsedPullUrl,
  type PullFile,
  type PullRequestRef,
  type SlackReviewOpenPr,
  type SlackReviewOverlapCheck,
  type SlackReviewOverlapHit,
} from "@locus/shared";
import type { SlackReviewerForge } from "./reviewerDeps.js";

/** Everything: the listing and every diff read. */
export const OVERLAP_TIMEOUT_MS = 30_000;
/** Diffs read at once. */
export const OVERLAP_CONCURRENCY = 4;
/** Diffs kept in memory across reviews, oldest dropped first. */
const CACHE_MAX = 300;

const diffCache = new Map<string, PullFile[]>();

/** For tests. */
export function clearOverlapCache(): void {
  diffCache.clear();
}

export interface OverlapRead {
  /** The fenced "Other open PRs" section, or "". */
  section: string;
  /** For the usage line: `compared with 12 open PRs (2 overlaps)`. */
  usage: string;
  /** `{overlaps}` for the final reply, or "". */
  line: string;
  /** Section for the forge review body, or "". */
  forge: string;
  /** For the trace. */
  note: string;
  hits: SlackReviewOverlapHit[];
}

export const NO_OVERLAP: OverlapRead = {
  section: "",
  usage: "",
  line: "",
  forge: "",
  note: "",
  hits: [],
};

export interface OverlapInput {
  settings: SlackReviewOverlapCheck;
  forge: Pick<SlackReviewerForge, "getPull" | "listPulls" | "compareCommits">;
  account: GitForgeAccount;
  pr: ParsedPullUrl;
  pull: { number: number; headRef: string; baseRef: string; files: PullFile[] };
  timeoutMs?: number;
}

async function readDiff(
  input: OverlapInput,
  row: Omit<PullRequestRef, "repoId">,
): Promise<PullFile[]> {
  const { forge, account, pr } = input;
  const key = `${account.kind}:${pr.owner}/${pr.repo}#${row.number}@${row.headSha}`;
  const cached = diffCache.get(key);
  if (cached) {
    diffCache.delete(key);
    diffCache.set(key, cached);
    return cached;
  }
  // One call where the forge can compare (merge base to head); else the whole PR.
  let files =
    row.headSha && forge.compareCommits
      ? await forge.compareCommits(account, pr.owner, pr.repo, row.baseRef, row.headSha)
      : undefined;
  if (!files) files = (await forge.getPull(account, pr.owner, pr.repo, row.number)).files;
  if (row.headSha) {
    diffCache.set(key, files);
    while (diffCache.size > CACHE_MAX) diffCache.delete(diffCache.keys().next().value!);
  }
  return files;
}

async function readAll(input: OverlapInput, rows: Array<Omit<PullRequestRef, "repoId">>) {
  const out: Array<SlackReviewOpenPr | undefined> = new Array(rows.length);
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const index = next++;
      const row = rows[index]!;
      try {
        out[index] = {
          number: row.number,
          title: row.title,
          ...(row.draft || row.state === "draft" ? { draft: true } : {}),
          ...(row.author ? { author: row.author } : {}),
          files: await readDiff(input, row),
        };
      } catch {
        failed++;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(OVERLAP_CONCURRENCY, rows.length) }, () => worker()),
  );
  return { others: out.filter((row): row is SlackReviewOpenPr => Boolean(row)), failed };
}

/** Compare the PR with the repo's other open PRs. Never throws. */
export async function readOpenPrOverlap(input: OverlapInput): Promise<OverlapRead> {
  const { settings, forge, account, pr, pull } = input;
  if (!settings.sameLines && !settings.contracts) return NO_OVERLAP;
  if (!forge.listPulls) {
    return { ...NO_OVERLAP, note: "Open-PR overlap: this forge can't list open PRs; skipped" };
  }
  const listPulls = forge.listPulls.bind(forge);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), input.timeoutMs ?? OVERLAP_TIMEOUT_MS);
  });
  const work = (async () => {
    const open = (await listPulls(account, pr.owner, pr.repo, "open")).filter(
      (row) => row.state === "open" || row.state === "draft",
    );
    const stack = slackReviewStackNumbers(pull, open);
    const rows = open
      .filter((row) => row.number !== pull.number && !stack.has(row.number))
      // Same target branch only: a PR into another branch merges somewhere else.
      .filter((row) => row.baseRef === pull.baseRef)
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
      .slice(0, settings.maxPrs);
    const { others, failed } = await readAll(input, rows);
    return { others, failed, stacked: stack.size };
  })();
  try {
    const result = await Promise.race([work, timedOut]);
    if (result === "timeout") {
      work.catch(() => undefined);
      return { ...NO_OVERLAP, note: "Open-PR overlap: ran out of time reading open PRs" };
    }
    const { others, failed, stacked } = result;
    const hits = findSlackReviewOverlaps(pull.files, others, settings);
    const extra = [
      stacked ? `${stacked} stacked left out` : "",
      failed ? `${failed} couldn't be read` : "",
    ].filter(Boolean);
    const note = `Open-PR overlap: compared with ${others.length} open PR${others.length === 1 ? "" : "s"}${extra.length ? ` (${extra.join(", ")})` : ""}, ${hits.length} overlap${hits.length === 1 ? "" : "s"}${hits.length ? `: ${[...new Set(hits.map((hit) => `#${hit.pr}`))].join(", ")}` : ""}`;
    return {
      section: buildSlackReviewOverlap(hits, { others }),
      usage: slackReviewOverlapUsage(others.length, hits.length),
      line: formatSlackOverlapVar(hits),
      forge: formatSlackOverlapForge(hits),
      note,
      hits,
    };
  } catch (err) {
    return {
      ...NO_OVERLAP,
      note: `Open-PR overlap: couldn't list open PRs (${err instanceof Error ? err.message : String(err)})`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
