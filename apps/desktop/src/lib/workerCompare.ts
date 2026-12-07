import {
  formatAttemptDuration,
  formatUsd,
  formatWorkerPickStat,
  type WorkerBoardRow,
  type WorkerPickStat,
  type WorktreeAgentSpec,
  type WorkerRankEntry,
  type WorkerRanking,
} from "@locus/shared";

/** "Tests pass" / "Tests fail" / "Not run". */
export function compareTestsLabel(row: Pick<WorkerBoardRow, "tests">): {
  text: string;
  tone: "ok" | "danger" | "muted";
} {
  if (row.tests === "pass") return { text: "Tests pass", tone: "ok" };
  if (row.tests === "fail") return { text: "Tests fail", tone: "danger" };
  return { text: "Tests not run", tone: "muted" };
}

export function compareCostLabel(row: Pick<WorkerBoardRow, "usd">): string {
  return typeof row.usd === "number" ? formatUsd(row.usd) : "—";
}

/** Rank entry per attempt id. */
export function rankById(ranking: WorkerRanking | null): Map<string, WorkerRankEntry> {
  return new Map((ranking?.entries ?? []).map((entry) => [entry.id, entry]));
}

/** Columns in rank order when ranked, else board order. */
export function orderByRank(
  rows: WorkerBoardRow[],
  ranking: WorkerRanking | null,
): WorkerBoardRow[] {
  if (!ranking) return rows;
  const ranks = rankById(ranking);
  return [...rows].sort(
    (a, b) =>
      (ranks.get(a.id)?.rank ?? Number.POSITIVE_INFINITY) -
      (ranks.get(b.id)?.rank ?? Number.POSITIVE_INFINITY),
  );
}

/** The attempts left after picking one; these are offered for discard. */
export function otherAttempts(rows: WorkerBoardRow[], pickedId: string): WorkerBoardRow[] {
  return rows.filter((row) => row.id !== pickedId);
}

/** "Discard 3 other attempts?" */
export function discardOthersTitle(count: number): string {
  return count === 1 ? "Discard the other attempt?" : `Discard ${count} other attempts?`;
}

/** "12m 5s" while known, "—" otherwise. */
export function compareTimeLabel(row: Pick<WorkerBoardRow, "durationMs">): string {
  return formatAttemptDuration(row.durationMs);
}

/** "Won 3 of 4 races here", or undefined before this model raced on the checkout. */
export function compareRecordLabel(row: Pick<WorkerBoardRow, "pickRecord">): string | undefined {
  return row.pickRecord
    ? formatWorkerPickStat({ providerId: "", model: "", ...row.pickRecord })
    : undefined;
}

/**
 * Prompt for the parent agent after Pick: push the merged result and open one pull request
 * whose description carries the comparison, so reviewers see why this attempt won.
 */
export function mergedPullRequestPrompt(
  picked: WorkerBoardRow,
  rows: WorkerBoardRow[],
  providerName: (id: string) => string,
): string {
  const table = rows.map((row) => {
    const mark = row.id === picked.id ? " (picked)" : "";
    const diff = `${row.stat.files} files, +${row.stat.insertions} −${row.stat.deletions}`;
    return `| ${row.role}${mark} | ${providerName(row.providerId)} · ${row.model} | ${compareTestsLabel(row).text} | ${diff} | ${compareTimeLabel(row)} | ${compareCostLabel(row)} |`;
  });
  return [
    `Attempt ${picked.role} was merged into this checkout from a race of ${rows.length} parallel agents.`,
    "Commit any remaining changes on a new branch, push it, and open a pull request against the base branch.",
    "Put this comparison in the pull request description under a heading “Parallel attempts”, then reply with the PR link.",
    "",
    "| Attempt | Agent | Tests | Diff | Time | Cost |",
    "| --- | --- | --- | --- | --- | --- |",
    ...table,
  ].join("\n");
}

/**
 * Rows for Run in parallel from past winners: the winners first, topped up from the current
 * rows so the race still has `size` agents.
 */
export function rowsFromPastWinners(
  winners: readonly WorkerPickStat[],
  current: readonly WorktreeAgentSpec[],
  size: number,
): WorktreeAgentSpec[] {
  const rows: WorktreeAgentSpec[] = winners.map((row) => ({
    providerId: row.providerId,
    model: row.model,
  }));
  for (const row of current) {
    if (rows.length >= size) break;
    rows.push({ ...row });
  }
  return rows.slice(0, Math.max(size, winners.length));
}
