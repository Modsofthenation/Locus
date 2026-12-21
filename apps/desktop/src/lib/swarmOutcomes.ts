import type { AgentSession, AutomationRun } from "@locus/shared";
import { sessionOutcome } from "./dashboard";
import { sampleRunMissed } from "./sampleTask";
import { latestTurnOutcome, turnTestsLabel } from "./turnOutcome";

/**
 * How a finished run ended, judged by evidence rather than by the chat going quiet:
 * - verified: its tests passed (or a job run reported success)
 * - changed: it changed files but nothing checked them
 * - unchanged: it only talked; no files changed and no tests ran
 * - missed: a sample run ended without the fix it was asked for (a near miss)
 * - failed: it errored or its tests failed
 */
export type RunVerdict = "verified" | "changed" | "unchanged" | "missed" | "failed";

/** A finished chat's verdict, or undefined while it is still going (or never really ran). */
export function sessionVerdict(session: AgentSession): RunVerdict | undefined {
  if (session.archived || session.status === "draft") return undefined;
  if (session.status === "error" || session.workerInterrupted) return "failed";
  if (session.status !== "idle" || !sessionOutcome(session)) return undefined;
  const turn = latestTurnOutcome(session);
  const tests = turn ? turnTestsLabel(turn.tests) : undefined;
  if (tests && !tests.ok) return "failed";
  if (sampleRunMissed(session)) return "missed";
  if (tests?.ok) return "verified";
  return turn?.files.length || turn?.prUrl ? "changed" : "unchanged";
}

export type SwarmTodayOutcomes = Record<RunVerdict, number> & {
  /** Everything that ended today, whatever its verdict. */
  ended: number;
  /** Chats with a pull request that were active today. */
  pulls: number;
};

function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** Today's finished chats and job runs, by what they showed for it. */
export function swarmTodayOutcomes(
  sessions: AgentSession[],
  runs: AutomationRun[] = [],
  now = Date.now(),
): SwarmTodayOutcomes {
  const from = startOfDay(now);
  const today = (at?: string) => (Date.parse(at ?? "") || 0) >= from;
  const out: SwarmTodayOutcomes = {
    verified: 0,
    changed: 0,
    unchanged: 0,
    missed: 0,
    failed: 0,
    ended: 0,
    pulls: 0,
  };
  for (const session of sessions) {
    if (session.archived || session.status === "draft" || !today(session.updatedAt)) continue;
    if (session.pull?.url) out.pulls++;
    // A race's parent only coordinates; its attempts are counted on their own.
    if (session.automationId || session.compare?.role === "parent") continue;
    const verdict = sessionVerdict(session);
    if (verdict) out[verdict]++;
  }
  for (const run of runs) {
    if (!today(run.finishedAt)) continue;
    if (run.status === "succeeded") out.verified++;
    else if (run.status === "failed") out.failed++;
  }
  out.ended = out.verified + out.changed + out.unchanged + out.missed + out.failed;
  return out;
}

/** "3 finished" and what they showed: "0 verified · No changes in 3". */
export function todaySummary(today: SwarmTodayOutcomes): {
  value: string;
  sub: string;
  /** good: some evidence of success; bad: failures and nothing verified; else neutral. */
  tone: "good" | "bad" | "neutral";
} {
  if (!today.ended) {
    return {
      value: "0 finished",
      sub: today.pulls ? `${today.pulls} with a PR` : "Nothing finished yet",
      tone: "neutral",
    };
  }
  const parts = [`${today.verified} verified`];
  if (today.failed) parts.push(`${today.failed} failed`);
  if (today.missed) parts.push(`${today.missed} missed the fix`);
  if (today.changed) parts.push(`${today.changed} changed, not tested`);
  if (today.unchanged) {
    parts.push(
      today.unchanged === today.ended
        ? `No changes in ${today.unchanged}`
        : `${today.unchanged} with no changes`,
    );
  }
  if (today.pulls) parts.push(`${today.pulls} with a PR`);
  return {
    value: `${today.ended} finished`,
    sub: parts.join(" · "),
    tone: today.verified ? "good" : today.failed ? "bad" : "neutral",
  };
}
