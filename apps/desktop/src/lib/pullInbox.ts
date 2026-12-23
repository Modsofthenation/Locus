import {
  isDraftPull,
  isOpenInboxPull,
  type GitForgeAccount,
  type IssueRef,
  type LinkedRepo,
  type PullRequestRef,
} from "@locus/shared";

/** What a pull request is waiting for, from most to least urgent for the person looking. */
export type PullNeed = "review" | "changes" | "failing" | "ready" | "waiting" | "draft" | "done";

/** The signed-in name on the forge this repo reads through, or undefined. */
export function forgeUser(
  repo: Pick<LinkedRepo, "checkout">,
  forges: readonly GitForgeAccount[] | undefined,
): string | undefined {
  const rows = (forges ?? []).filter((row) => row.kind === repo.checkout.forge && row.username);
  const picked = rows.find((row) => row.id === repo.checkout.accountId) ?? rows[0];
  return picked?.username?.trim().replace(/^@/, "") || undefined;
}

export function sameUser(a?: string, b?: string): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

export function pullNeed(row: PullRequestRef, me?: string): PullNeed {
  if (!isOpenInboxPull(row)) return "done";
  if (isDraftPull(row)) return "draft";
  if (
    me &&
    !sameUser(row.author, me) &&
    row.reviewDecision !== "approved" &&
    row.reviewers?.some((name) => sameUser(name, me))
  )
    return "review";
  if (row.reviewDecision === "changes_requested") return "changes";
  if (row.checkState === "failure") return "failing";
  if (row.reviewDecision === "approved" && row.checkState !== "pending") return "ready";
  return "waiting";
}

export const PULL_NEED_LABEL: Record<PullNeed, string> = {
  review: "Needs your review",
  changes: "Changes requested",
  failing: "Checks failing",
  ready: "Ready to merge",
  waiting: "Waiting for review",
  draft: "Draft",
  done: "Closed",
};

const NEED_ORDER: PullNeed[] = [
  "review",
  "ready",
  "failing",
  "changes",
  "waiting",
  "draft",
  "done",
];

/** Most urgent first, then the most recently updated. */
export function sortPullsByNeed<T extends { row: PullRequestRef; need: PullNeed }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      NEED_ORDER.indexOf(a.need) - NEED_ORDER.indexOf(b.need) ||
      b.row.updatedAt.localeCompare(a.row.updatedAt),
  );
}

export const PULL_FILTERS = ["any", "review", "mine", "failing", "ready"] as const;
export type PullFilter = (typeof PULL_FILTERS)[number];

export function filterPulls(
  rows: readonly PullRequestRef[],
  input: { query?: string; filter?: PullFilter; me?: string },
): PullRequestRef[] {
  const words = (input.query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filter = input.filter ?? "any";
  return rows.filter((row) => {
    if (filter === "mine" && !sameUser(row.author, input.me)) return false;
    if (filter === "failing" && row.checkState !== "failure") return false;
    if ((filter === "review" || filter === "ready") && pullNeed(row, input.me) !== filter)
      return false;
    const hay =
      `#${row.number} ${row.title} ${row.author ?? ""} ${row.headRef} ${row.baseRef}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}

export function filterIssues(
  rows: readonly IssueRef[],
  input: { query?: string; label?: string },
): IssueRef[] {
  const words = (input.query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (input.label && !row.labels?.includes(input.label)) return false;
    const hay =
      `#${row.number} ${row.title} ${row.author ?? ""} ${(row.labels ?? []).join(" ")} ${(row.assignees ?? []).join(" ")}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}

/** Every label in the list, most used first. */
export function issueLabels(rows: readonly IssueRef[]): string[] {
  const counts = new Map<string, number>();
  for (const row of rows)
    for (const label of row.labels ?? []) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}
