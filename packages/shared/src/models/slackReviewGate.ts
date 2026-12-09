/**
 * Merge gate (`mergeGate`): the commit status a Slack reviewer sets on a PR head so branch
 * protection can require it. Pure: which findings block, the state and description, the gate
 * settings a repo override picks, and the thread link. The server sets it
 * (`apps/server/src/slack/reviewerGate.ts`).
 */
import {
  SLACK_REVIEW_SEVERITIES,
  type SlackReviewer,
  type SlackReviewMergeGate,
  type SlackReviewGateSeverity,
  type SlackReviewSeverity,
} from "./slackReviewerConfig.js";
import { matchesDismissedFinding, type SlackPriorFinding } from "./slackReviewPrompt.js";
import { slackReviewerRepoAllowed } from "./slackReviewRequests.js";

/** What the status says, in forge-neutral terms. */
export type SlackGateState = "pending" | "success" | "failure";

export interface SlackGateStatus {
  state: SlackGateState;
  /** At most `SLACK_GATE_DESCRIPTION_MAX` characters. */
  description: string;
}

/** What the gate reads of a finding (a saved one or a fresh review comment). */
export type SlackGateFinding = Pick<SlackPriorFinding, "path" | "line" | "severity" | "body">;

/** GitHub caps a status description at 140 characters; the others allow more. */
export const SLACK_GATE_DESCRIPTION_MAX = 140;

/** Why a gate is left pending (or failed with `failOnError`). */
export type SlackGatePendingReason = "reviewing" | "new-commits" | "error";

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= SLACK_GATE_DESCRIPTION_MAX
    ? flat
    : `${flat.slice(0, SLACK_GATE_DESCRIPTION_MAX - 1).trimEnd()}…`;
}

function rank(severity: SlackReviewSeverity): number {
  return SLACK_REVIEW_SEVERITIES.indexOf(severity);
}

/** Findings still open (not dismissed) at or above `blockOn`. */
export function slackGateBlocking(
  findings: readonly SlackGateFinding[] | undefined,
  dismissed: SlackPriorFinding[] | undefined,
  blockOn: SlackReviewGateSeverity,
): SlackGateFinding[] {
  return (findings ?? []).filter(
    (row) => rank(row.severity) <= rank(blockOn) && !matchesDismissedFinding(row, dismissed),
  );
}

function countText(n: number, word: string): string {
  return `${n} ${word}`;
}

/**
 * The gate after a review that ran to the end (or after a dismissal): failure while findings at
 * or above `blockOn` are open, else success.
 */
export function slackGateStatus(input: {
  blockOn: SlackReviewGateSeverity;
  findings: readonly SlackGateFinding[] | undefined;
  dismissed?: SlackPriorFinding[];
}): SlackGateStatus {
  const blocking = slackGateBlocking(input.findings, input.dismissed, input.blockOn);
  if (blocking.length) {
    const parts = (["blocker", "major", "minor"] as const)
      .map(
        (severity) =>
          [severity, blocking.filter((row) => row.severity === severity).length] as const,
      )
      .filter(([, n]) => n > 0)
      .map(([severity, n]) => countText(n, severity));
    const list =
      parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!;
    const noun = blocking.length === 1 ? "finding" : "findings";
    return {
      state: "failure",
      description: clip(`${list} ${noun} open: fix or dismiss to unblock`),
    };
  }
  const open = (input.findings ?? []).filter(
    (row) => !matchesDismissedFinding(row, input.dismissed),
  ).length;
  return {
    state: "success",
    description: clip(
      open
        ? `No blocking findings (${open} below ${input.blockOn} open)`
        : "Review passed: no open findings",
    ),
  };
}

/**
 * A review running, new commits not reviewed yet, or a review that didn't finish. An unfinished
 * review fails the gate with `failOnError`, else leaves it pending.
 */
export function slackGatePending(
  reason: SlackGatePendingReason,
  input: { sha?: string; detail?: string; failOnError?: boolean } = {},
): SlackGateStatus {
  const short = input.sha ? input.sha.slice(0, 7) : "";
  if (reason === "reviewing") {
    return { state: "pending", description: clip(`Locus is reviewing${short ? ` ${short}` : ""}`) };
  }
  if (reason === "new-commits") {
    return {
      state: "pending",
      description: clip(`New commits${short ? ` (${short})` : ""} wait for a review`),
    };
  }
  const detail = input.detail ? `: ${input.detail}` : "";
  return {
    state: input.failOnError ? "failure" : "pending",
    description: clip(`Review didn't finish${detail}`),
  };
}

/** The gate settings for a PR: the first matching repo override's, else the reviewer's. */
export function slackMergeGateFor(
  reviewer: Pick<SlackReviewer, "mergeGate" | "repoOverrides">,
  repo: { host?: string; owner: string; repo: string },
): SlackReviewMergeGate {
  const override = (reviewer.repoOverrides ?? []).find((row) =>
    slackReviewerRepoAllowed({ repos: row.repos }, repo),
  );
  return override?.mergeGate ?? reviewer.mergeGate;
}

/**
 * A Slack thread link that opens in the signed-in workspace (`slack.com/archives` redirects), or
 * undefined without a thread.
 */
export function slackGateThreadUrl(
  channelId: string | undefined,
  ts: string | undefined,
): string | undefined {
  if (!channelId || !ts || !/^[A-Z0-9]+$/.test(channelId) || !/^\d+\.\d+$/.test(ts))
    return undefined;
  return `https://slack.com/archives/${channelId}/p${ts.replace(".", "")}`;
}

/** One `mergeGate` health line, before the server adds it to the report. */
export interface SlackMergeGateHealthNote {
  id: "merge-gate";
  status: "ok" | "warn";
  title: string;
  detail: string;
  fix?: string;
}

/**
 * Merge gate health: a refusal from the forge (most often a token without status permission),
 * forge accounts that can't take a status, or a note on requiring the check. Empty when off.
 */
export function slackMergeGateHealth(
  reviewer: Pick<SlackReviewer, "mergeGate" | "repoOverrides">,
  opts: { forgeKinds: readonly string[]; lastError?: { at: string; pr: string; message: string } },
): SlackMergeGateHealthNote[] {
  const gates = [
    reviewer.mergeGate,
    ...(reviewer.repoOverrides ?? []).flatMap((row) => (row.mergeGate ? [row.mergeGate] : [])),
  ];
  const on = gates.filter((gate) => gate.enabled);
  if (!on.length) return [];
  const contexts = [...new Set(on.map((gate) => gate.context))]
    .map((name) => `\`${name}\``)
    .join(", ");
  const title = "Merge gate";
  if (opts.lastError) {
    return [
      {
        id: "merge-gate",
        status: "warn",
        title,
        detail: `The forge refused the last ${contexts} status (${opts.lastError.pr}, ${opts.lastError.at.slice(0, 16).replace("T", " ")}): ${opts.lastError.message}`,
        fix: 'Give the forge token permission to set commit statuses: GitHub classic `repo:status` (or `repo`), fine-grained or GitHub App "Commit statuses: write"; GitLab a token with `api` and the Developer role; Bitbucket `repository:write`.',
      },
    ];
  }
  if (opts.forgeKinds.includes("azuredevops")) {
    return [
      {
        id: "merge-gate",
        status: "warn",
        title,
        detail:
          "Azure DevOps PRs don't get a merge gate status: only GitHub, Gitea / Forgejo, GitLab and Bitbucket are supported.",
      },
    ];
  }
  return [
    {
      id: "merge-gate",
      status: "ok",
      title,
      detail: `Sets ${contexts} on each reviewed PR head. It only blocks merges once branch protection requires it.`,
      fix: "GitHub: Settings → Branches (or Rules) → require status checks → add the name after its first review. GitLab: require pipelines to succeed. Bitbucket: require passing builds.",
    },
  ];
}
