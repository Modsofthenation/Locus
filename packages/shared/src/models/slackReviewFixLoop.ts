/**
 * "Fix until clean" (`fixLoop`): after "fix #2" starts a fix agent, wait for its push, re-review
 * the new commits, check each picked finding (and rerun its proving test), and send what is still
 * open back to the agent, up to `maxRounds`. The server side is `apps/server/src/slack/reviewerFixLoop.ts`;
 * these are its decisions and messages, kept pure for tests.
 */
import type { SlackFixFinding } from "./slackReviewerActions.js";
import type { SlackReviewFixLoop } from "./slackReviewerConfig.js";
import { formatSlackFindingIds } from "./slackReviewerActions.js";

/** How often a thread with a fix loop has its PR read for the agent's push. */
export const SLACK_FIX_LOOP_POLL_MS = 2 * 60_000;
/** Characters of a "still open" reason in the thread and in the next round's prompt. */
export const SLACK_FIX_LOOP_REASON_MAX = 160;

/** A fix loop on one PR's review thread. Saved on the thread entry. */
export interface SlackFixLoopState {
  /** The findings this round works on, numbered as in the review that raised them. */
  findings: SlackFixFinding[];
  /** 1 for the first fix, counting up to `maxRounds`. */
  round: number;
  /** PR head when this round's fix started: a different head means the agent pushed. */
  startSha: string;
  /** When this round's fix started (ISO). `waitMinutes` counts from here. */
  startedAt: string;
  /** The fix agent's session in Locus. */
  sessionId?: string;
  /** Who asked for the fix. */
  requestedBy?: { userId?: string; userName?: string };
  /** A moved head seen at the last check; acted on once a later check sees the same head. */
  seenSha?: string;
  /** The head a verifying re-review was queued for, so it is queued once. */
  queuedSha?: string;
}

/** Two SHAs name the same commit (a forge may report a short one). */
export function sameSlackSha(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
}

/** A new loop for a fix that just started. */
export function startSlackFixLoop(input: {
  findings: SlackFixFinding[];
  headSha: string;
  now: number;
  round?: number;
  sessionId?: string;
  requestedBy?: { userId?: string; userName?: string };
}): SlackFixLoopState {
  return {
    findings: input.findings,
    round: input.round ?? 1,
    startSha: input.headSha,
    startedAt: new Date(input.now).toISOString(),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.requestedBy && (input.requestedBy.userId || input.requestedBy.userName)
      ? { requestedBy: input.requestedBy }
      : {}),
  };
}

export type SlackFixLoopCheck =
  /** Nothing to do yet; save `loop` (it may record a head seen moving). */
  | { action: "wait"; loop: SlackFixLoopState }
  /** The head moved and held still for one check: queue the verifying re-review. */
  | { action: "verify"; loop: SlackFixLoopState }
  /** `waitMinutes` passed with no push (`pushed: false`) or no verdict on the push. */
  | { action: "timeout"; pushed: boolean };

/**
 * One check of the PR head while a loop waits. Debounce: an agent often pushes a few commits in a
 * row, so a moved head is only acted on when the next check (about `SLACK_FIX_LOOP_POLL_MS` later)
 * sees the same head. Each head is verified once. `waitMinutes` after the round started with no
 * push, or with a push whose re-review never finished, the loop gives up.
 */
export function slackFixLoopCheck(
  loop: SlackFixLoopState,
  headSha: string | undefined,
  now: number,
  waitMinutes: number,
): SlackFixLoopCheck {
  const moved = Boolean(headSha) && !sameSlackSha(headSha, loop.startSha);
  if (moved && !sameSlackSha(headSha, loop.queuedSha)) {
    if (sameSlackSha(headSha, loop.seenSha)) {
      return { action: "verify", loop: { ...loop, queuedSha: headSha! } };
    }
    return { action: "wait", loop: { ...loop, seenSha: headSha! } };
  }
  if (slackFixLoopTimedOut(loop, now, waitMinutes)) return { action: "timeout", pushed: moved };
  return { action: "wait", loop };
}

/** `waitMinutes` have passed since the round started. */
export function slackFixLoopTimedOut(
  loop: Pick<SlackFixLoopState, "startedAt">,
  now: number,
  waitMinutes: number,
): boolean {
  const started = Date.parse(loop.startedAt);
  return Number.isFinite(started) && now - started >= waitMinutes * 60_000;
}

/** A rerun of a finding's proving test at the fix's head. */
export type SlackFixLoopProof =
  | { status: "passed" }
  | { status: "failed"; output?: string }
  /** It couldn't run (no Docker, proving off, no clone); `reason` says why. */
  | { status: "error"; reason: string };

/** What the verifying re-review said about the earlier findings it was given. */
export interface SlackFixLoopReview {
  /** Each earlier finding the re-review checked, and whether it found it resolved. */
  previous: Array<{ path: string; line: number; body: string; resolved: boolean }>;
  /** The re-review's own findings, for why one is still open. */
  findings?: Array<{ path: string; line: number; body: string }>;
}

export type SlackFixLoopStatus = "fixed" | "unverified" | "open";

export interface SlackFixLoopVerdict {
  id: number;
  status: SlackFixLoopStatus;
  /** Fixed: its proving test passed at the new head. */
  proved?: boolean;
  /** Unverified or open: one line why. */
  reason?: string;
}

function oneLine(text: string): string {
  const first = text.replace(/\s+/g, " ").trim();
  // The report adds its own full stop.
  const sentence = (/^(.+?[.!?])(?:\s|$)/.exec(first)?.[1] ?? first).replace(/[.!?]+$/, "");
  return sentence.length > SLACK_FIX_LOOP_REASON_MAX
    ? `${sentence.slice(0, SLACK_FIX_LOOP_REASON_MAX - 1)}…`
    : sentence;
}

/** A re-review finding near the loop finding (same file, within 10 lines): why it is still open. */
function nearbyFinding(
  finding: SlackFixFinding,
  findings: SlackFixLoopReview["findings"],
): string | undefined {
  const near = (findings ?? [])
    .filter((row) => row.path === finding.path)
    .sort((a, b) => Math.abs(a.line - finding.line) - Math.abs(b.line - finding.line))[0];
  if (!near || Math.abs(near.line - finding.line) > 10) return undefined;
  return oneLine(near.body);
}

/**
 * Each loop finding after the verifying re-review:
 *
 * - `fixed`: the re-review says resolved and, with `requireProof` and a proving test, that test
 *   passes at the new head (without one, the re-review's word is enough).
 * - `unverified`: resolved, but its proving test couldn't run.
 * - `open`: the re-review says it still applies (or didn't say), or its proving test still fails.
 */
export function slackFixLoopVerdicts(
  loop: Pick<SlackFixLoopState, "findings">,
  review: SlackFixLoopReview,
  proofs: Partial<Record<number, SlackFixLoopProof>>,
  requireProof: boolean,
): SlackFixLoopVerdict[] {
  return loop.findings.map((finding): SlackFixLoopVerdict => {
    const status =
      review.previous.find(
        (row) =>
          row.path === finding.path && row.line === finding.line && row.body === finding.body,
      ) ?? review.previous.find((row) => row.path === finding.path && row.body === finding.body);
    if (!status?.resolved) {
      return {
        id: finding.id,
        status: "open",
        reason:
          nearbyFinding(finding, review.findings) ??
          (status ? "the re-review says it still applies" : "the re-review didn't check it"),
      };
    }
    if (!requireProof || !finding.failingTest) return { id: finding.id, status: "fixed" };
    const proof = proofs[finding.id];
    if (proof?.status === "passed") return { id: finding.id, status: "fixed", proved: true };
    if (proof?.status === "failed") {
      return { id: finding.id, status: "open", reason: "its failing test still fails" };
    }
    return {
      id: finding.id,
      status: "unverified",
      reason: proof?.reason ?? "its failing test didn't run",
    };
  });
}

export interface SlackFixLoopNext {
  /** `done`: nothing open. `next-round`: send `openIds` back. `stop`: out of rounds. */
  action: "done" | "next-round" | "stop";
  openIds: number[];
}

/** What follows a round: done, another round for what is open, or stop after `maxRounds`. */
export function slackFixLoopNext(
  loop: Pick<SlackFixLoopState, "round">,
  verdicts: SlackFixLoopVerdict[],
  cfg: Pick<SlackReviewFixLoop, "maxRounds">,
): SlackFixLoopNext {
  const openIds = verdicts.filter((row) => row.status === "open").map((row) => row.id);
  if (!openIds.length) return { action: "done", openIds };
  return { action: loop.round < cfg.maxRounds ? "next-round" : "stop", openIds };
}

/**
 * The open findings for the next round, each with why it is still open, so the agent's prompt
 * says what the last attempt missed.
 */
export function slackFixLoopNextFindings(
  loop: Pick<SlackFixLoopState, "findings">,
  verdicts: SlackFixLoopVerdict[],
): SlackFixFinding[] {
  return loop.findings.flatMap((finding) => {
    const verdict = verdicts.find((row) => row.id === finding.id);
    if (verdict?.status !== "open") return [];
    return [{ ...finding, note: verdict.reason ?? "the re-review says it still applies" }];
  });
}

/** "4h", "1h 30m", "45m". */
export function formatSlackFixLoopWait(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function idsOf(verdicts: SlackFixLoopVerdict[], status: SlackFixLoopStatus): number[] {
  return verdicts.filter((row) => row.status === status).map((row) => row.id);
}

/**
 * The thread's report on one round, e.g. `:repeat: Fix round 1 for acme/api#482: #2 fixed and
 * verified (its failing test now passes). #3 still open: … Sent #3 back to the fix agent (round 2
 * of 2).` `label` is the PR as Slack mrkdwn (a link). `startError`: the next round couldn't start.
 */
export function formatSlackFixLoopReport(input: {
  label: string;
  round: number;
  maxRounds: number;
  verdicts: SlackFixLoopVerdict[];
  next: SlackFixLoopNext;
  startError?: string;
}): string {
  const { verdicts, next } = input;
  const parts: string[] = [];
  for (const row of verdicts) {
    if (row.status === "fixed") {
      parts.push(
        row.proved
          ? `#${row.id} fixed and verified (its failing test now passes).`
          : `#${row.id} fixed (the re-review says it's resolved).`,
      );
    } else if (row.status === "unverified") {
      parts.push(
        `#${row.id} looks fixed but isn't verified: ${row.reason ?? "its test didn't run"}.`,
      );
    } else {
      parts.push(`#${row.id} still open: ${row.reason ?? "the re-review says it still applies"}.`);
    }
  }
  const open = formatSlackFindingIds(next.openIds);
  let tail: string;
  let icon: string;
  if (next.action === "done") {
    icon = idsOf(verdicts, "unverified").length ? ":ballot_box_with_check:" : ":white_check_mark:";
    tail = idsOf(verdicts, "unverified").length
      ? "Nothing left open; check the unverified ones by hand."
      : "All picked findings are fixed. :tada:";
  } else if (next.action === "next-round" && !input.startError) {
    icon = ":repeat:";
    tail = `Sent ${open} back to the fix agent (round ${input.round + 1} of ${input.maxRounds}).`;
  } else if (next.action === "next-round") {
    icon = ":warning:";
    tail = `Couldn't send ${open} back to the fix agent: ${input.startError}. Say \`fix ${next.openIds.map((id) => `#${id}`).join(" ")}\` to try again.`;
  } else {
    icon = ":warning:";
    tail = `Stopping after ${input.round} ${input.round === 1 ? "round" : "rounds"}: ${open} ${next.openIds.length === 1 ? "needs" : "need"} a person.`;
  }
  return `${icon} Fix round ${input.round} for ${input.label}: ${parts.join(" ")} ${tail}`;
}

/** The one line when the loop stops waiting for the agent. */
export function formatSlackFixLoopTimeout(input: {
  label: string;
  ids: number[];
  waitMinutes: number;
  pushed: boolean;
}): string {
  const wait = formatSlackFixLoopWait(input.waitMinutes);
  const again = `\`fix ${input.ids.map((id) => `#${id}`).join(" ")}\``;
  return input.pushed
    ? `:hourglass: The fix for ${formatSlackFindingIds(input.ids)} on ${input.label} was pushed, but its re-review didn't finish in ${wait}; stopped waiting. Say \`re-review\` to check it, or ${again} to try again.`
    : `:hourglass: No push from the fix agent for ${formatSlackFindingIds(input.ids)} on ${input.label} in ${wait}; stopped waiting. Say ${again} to try again.`;
}

/** Added to "Started a fix …" when the loop is on. */
export function formatSlackFixLoopStarted(cfg: Pick<SlackReviewFixLoop, "maxRounds">): string {
  return cfg.maxRounds > 1
    ? `I'll re-review when it pushes and send back anything still open (up to ${cfg.maxRounds} rounds).`
    : "I'll re-review when it pushes and say whether it's fixed.";
}

/**
 * Drop findings from a loop (dismissed in the thread or on the PR): matched by path and body, since
 * a later review may number them differently. Returns the loop, or undefined when none are left.
 */
export function dropSlackFixLoopFindings(
  loop: SlackFixLoopState,
  dropped: Array<{ path: string; body: string }>,
): SlackFixLoopState | undefined {
  const findings = loop.findings.filter(
    (row) => !dropped.some((old) => old.path === row.path && old.body === row.body),
  );
  if (findings.length === loop.findings.length) return loop;
  return findings.length ? { ...loop, findings } : undefined;
}

/** On a run in Recent reviews: this review verified a fix loop round. */
export interface SlackFixLoopRunRecord {
  round: number;
  fixed: number;
  unverified: number;
  open: number;
  next: SlackFixLoopNext["action"];
}

export function slackFixLoopRunRecord(
  round: number,
  verdicts: SlackFixLoopVerdict[],
  next: SlackFixLoopNext,
): SlackFixLoopRunRecord {
  return {
    round,
    fixed: idsOf(verdicts, "fixed").length,
    unverified: idsOf(verdicts, "unverified").length,
    open: idsOf(verdicts, "open").length,
    next: next.action,
  };
}
