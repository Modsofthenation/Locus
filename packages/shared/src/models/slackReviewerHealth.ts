/**
 * Slack PR reviewer setup health check (Reviews → Reviewers → Health,
 * `GET /api/slack/reviewers/:id/health`): cheap checks of what the reviewer needs to work, each
 * `ok`, `warn` or `fail` with a fix. No model call. Types and pure helpers;
 * `apps/server/src/slack/reviewerHealth.ts` runs the checks.
 */
import type { SlackReviewer } from "./slackReviewer.js";

export type SlackReviewerHealthStatus = "ok" | "warn" | "fail";

export interface SlackReviewerHealthCheck {
  /** Stable id, e.g. `slack-signed-in`, `forge-repo:acme/api`. */
  id: string;
  status: SlackReviewerHealthStatus;
  title: string;
  detail: string;
  /** What to do about a `warn` or `fail`. */
  fix?: string;
}

export interface SlackReviewerHealthReport {
  reviewerId: string;
  /** When the checks ran (ISO). */
  at: string;
  /** The worst status of any check. */
  status: SlackReviewerHealthStatus;
  checks: SlackReviewerHealthCheck[];
}

const RANK: Record<SlackReviewerHealthStatus, number> = { ok: 0, warn: 1, fail: 2 };

/** The worst status in `checks` (`ok` when empty). */
export function slackReviewerHealthStatus(
  checks: readonly Pick<SlackReviewerHealthCheck, "status">[],
): SlackReviewerHealthStatus {
  let worst: SlackReviewerHealthStatus = "ok";
  for (const row of checks) if (RANK[row.status] > RANK[worst]) worst = row.status;
  return worst;
}

/** A Slack OAuth scope a reviewer setting needs, and on which token. */
export interface SlackReviewerScopeNeed {
  scope: string;
  token: "bot" | "user";
  why: string;
  /** A missing scope that stops the reviewer (`fail`) rather than one feature (`warn`). */
  required: boolean;
}

/**
 * Scopes the reviewer's settings need: `chat:write` on the token it posts with, `reactions:write`
 * on the user token with `reactions`, and `users:read` on the user token when it maps or filters
 * people (`authorSlackIds`, `allowedRequesters`, `excludedUsers`) so Settings can list members.
 */
export function slackReviewerNeededScopes(
  reviewer: Pick<
    SlackReviewer,
    "postAs" | "reactions" | "authorSlackIds" | "allowedRequesters" | "excludedUsers"
  > &
    Partial<Pick<SlackReviewer, "visualCheck">>,
): SlackReviewerScopeNeed[] {
  const out: SlackReviewerScopeNeed[] = [
    {
      scope: "chat:write",
      token: reviewer.postAs === "bot" ? "bot" : "user",
      why: "post replies and the review summary",
      required: true,
    },
  ];
  if (reviewer.visualCheck?.enabled) {
    out.push({
      scope: "files:write",
      token: reviewer.postAs === "bot" ? "bot" : "user",
      why: "post visual check screenshots in the thread (`visualCheck`)",
      required: false,
    });
  }
  if (reviewer.reactions) {
    out.push({
      scope: "reactions:write",
      token: "user",
      why: "react on the PR post (`reactions`)",
      required: false,
    });
  }
  if (
    Object.keys(reviewer.authorSlackIds).length ||
    reviewer.allowedRequesters.length ||
    reviewer.excludedUsers.length
  ) {
    out.push({
      scope: "users:read",
      token: "user",
      why: "list workspace members for the people pickers",
      required: false,
    });
  }
  return out;
}

/** One `fixLoop` health line, before the server adds it to the report. */
export interface SlackFixLoopHealthNote {
  id: string;
  status: SlackReviewerHealthStatus;
  title: string;
  detail: string;
  fix?: string;
}

/**
 * "Fix until clean" (`fixLoop`) problems: it needs fixes from the thread, and `requireProof` only
 * verifies findings `proveFindings` reproduced, which needs proving on and an API model.
 * Empty when the loop is off.
 */
export function slackFixLoopHealth(
  reviewer: Pick<SlackReviewer, "fixLoop" | "fixInThread" | "proveFindings">,
  opts: { cliModel?: boolean } = {},
): SlackFixLoopHealthNote[] {
  const loop = reviewer.fixLoop;
  if (!loop.enabled) return [];
  const title = "Fix until clean";
  if (!reviewer.fixInThread) {
    return [
      {
        id: "fix-loop",
        status: "warn",
        title,
        detail: "Fix until clean is on, but fixes from the thread are off, so no loop ever starts.",
        fix: "Turn on Fix findings from the thread, or turn Fix until clean off.",
      },
    ];
  }
  const rounds = `up to ${loop.maxRounds} round${loop.maxRounds === 1 ? "" : "s"}`;
  if (loop.requireProof && (!reviewer.proveFindings.enabled || opts.cliModel)) {
    const why = reviewer.proveFindings.enabled
      ? "proving needs an API model, not a CLI agent"
      : "Prove findings is off";
    return [
      {
        id: "fix-loop",
        status: "warn",
        title,
        detail: `Fix until clean runs ${rounds} and needs proof, but ${why}: no finding gets a failing test, so fixes are judged by the re-review alone.`,
        fix: "Turn on Prove findings (with Docker on this machine), or turn off Require proof.",
      },
    ];
  }
  return [
    {
      id: "fix-loop",
      status: "ok",
      title,
      detail: `Re-reviews the fix agent's push and sends back what is still open, ${rounds}${
        loop.requireProof ? "; proved findings must pass their test" : ""
      }.`,
    },
  ];
}
