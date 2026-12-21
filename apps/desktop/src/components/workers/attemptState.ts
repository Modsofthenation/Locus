import type {
  WorkerBoardRow,
  WorkerRanking,
  WorkerTestState,
  WorkerVerification,
} from "@locus/shared";
import { rankById } from "@/lib/workerCompare";

/** An attempt that changed at least one file: the only kind that can be picked or PR'd. */
export function attemptHasChanges(row: Pick<WorkerBoardRow, "stat">): boolean {
  return row.stat.files > 0;
}

/** Tests for an attempt: a re-run from Verify beats the last run in its transcript. */
export function attemptTests(
  row: Pick<WorkerBoardRow, "id" | "tests">,
  verification: readonly WorkerVerification[],
): WorkerTestState | undefined {
  const check = verification
    .find((result) => result.id === row.id)
    ?.checks.find((item) => item.step === "test");
  if (check?.status === "passed") return "pass";
  if (check?.status === "failed") return "fail";
  return row.tests;
}

/**
 * The attempt to pick: ranked first, with changes, no error and no failing tests.
 * Undefined until ranked, so no card claims the primary action on a guess.
 */
export function recommendedAttempt(
  rows: readonly WorkerBoardRow[],
  ranking: WorkerRanking | null,
  verification: readonly WorkerVerification[],
): WorkerBoardRow | undefined {
  const ranks = rankById(ranking);
  const first = rows.find((row) => ranks.get(row.id)?.rank === 1);
  if (!first || !attemptHasChanges(first) || first.status === "error") return undefined;
  if (attemptTests(first, verification) === "fail") return undefined;
  return first;
}

/** Every attempt stopped with no changes, an error, or failing tests. */
export function noAttemptFixed(
  rows: readonly WorkerBoardRow[],
  verification: readonly WorkerVerification[],
): boolean {
  if (!rows.length || rows.some((row) => row.status === "running")) return false;
  return rows.every(
    (row) =>
      !attemptHasChanges(row) ||
      row.status === "error" ||
      attemptTests(row, verification) === "fail",
  );
}
