import { useState } from "react";
import {
  applySlackEmoji,
  formatSlackReviewFindings,
  formatSlackReviewerMessage,
  formatSlackReviewUsage,
  formatSlackRiskVar,
  formatSlackReleaseNoteLine,
  formatSlackSuggestedReviewers,
  formatSlackTestPlanVar,
  formatSlackTriageDetail,
  formatSlackWalkthroughVar,
  renderSlackReviewerStatus,
  reviewPlural,
  slackMrkdwnToMarkdown,
  slackReviewOutcomeReaction,
  slackReviewOutcomesFor,
  type SlackReviewer,
  type SlackReviewOutcome,
  type SlackReviewTriage,
  type SlackSuggestReviewersMode,
} from "@locus/shared";
import { APP_VERSION } from "@/lib/appInfo";
import { formatMarkdown } from "@/lib/markdown";

/** Sample PR the preview reviews. Real messages carry each review's own values. */
export const SLACK_PREVIEW_PR = {
  url: "https://github.com/acme/api/pull/482",
  label: "acme/api#482",
};

const OUTCOME_CHIPS: Record<SlackReviewOutcome, string> = {
  commented: "Left comments",
  approved: "Approved",
  changesRequested: "Changes requested",
  clean: "No issues",
  skipped: "Skipped",
  failed: "Failed",
  answered: "Answered",
};

/** The sample review's findings, in the order the final reply numbers them. */
const SAMPLE_FINDINGS = [
  {
    path: "src/auth/refresh.ts",
    line: 42,
    severity: "major" as const,
    body: "Refresh runs after logout clears the session, so it can mint a token for a signed-out user.",
  },
  {
    path: "src/http/retry.ts",
    line: 18,
    severity: "minor" as const,
    body: "Retries 401s with no backoff.",
  },
  {
    path: "src/http/retry.ts",
    line: 31,
    severity: "nit" as const,
    body: "Name the retry limit.",
  },
];

/** Findings the sample reply shows for an outcome. */
function sampleFindingCount(outcome: SlackReviewOutcome): number {
  return outcome === "changesRequested" ? 2 : outcome === "commented" ? 3 : 0;
}

/** One row of the final reply's buttons: a finding's label (none for the footer) and its buttons. */
export interface SlackPreviewButtonRow {
  label?: string;
  buttons: string[];
}

/**
 * The buttons the final reply carries with this reviewer's settings, as `buildSlackReviewBlocks`
 * lays them out: a row per finding and a footer. Empty when it posts text only.
 */
export function slackPreviewButtons(
  reviewer: Pick<
    SlackReviewer,
    | "interactiveButtons"
    | "postAs"
    | "dismissInThread"
    | "fixInThread"
    | "answerQuestions"
    | "rereviewOnThreadReply"
  >,
  outcome: SlackReviewOutcome,
): SlackPreviewButtonRow[] {
  if (!reviewer.interactiveButtons || reviewer.postAs !== "bot") return [];
  if (outcome === "skipped" || outcome === "failed" || outcome === "answered") return [];
  const perFinding = [
    "👍",
    "👎",
    ...(reviewer.dismissInThread ? ["Dismiss…"] : []),
    ...(reviewer.fixInThread ? ["🔧 Fix"] : []),
    ...(reviewer.answerQuestions ? ["Explain"] : []),
  ];
  const rows: SlackPreviewButtonRow[] = SAMPLE_FINDINGS.slice(0, sampleFindingCount(outcome)).map(
    (row, i) => ({
      label: `#${i + 1} · ${row.severity} · ${row.path}:${row.line}`,
      buttons: perFinding,
    }),
  );
  rows.push({
    buttons: [
      ...(reviewer.rereviewOnThreadReply ? ["Re-review", "Full re-review"] : []),
      "Stop watching",
    ],
  });
  return rows;
}

/** Sample triage the preview shows: risk follows the outcome. */
export function slackPreviewTriage(outcome: SlackReviewOutcome): SlackReviewTriage {
  return {
    risk:
      outcome === "changesRequested"
        ? { level: "high", reason: "Changes how tokens are refreshed and revoked." }
        : outcome === "commented"
          ? { level: "medium", reason: "Touches token refresh and HTTP retries." }
          : { level: "low", reason: "Small change with tests." },
    walkthrough: [
      { path: "src/auth/refresh.ts", note: "Refreshes the access token on a 401." },
      { path: "src/http/retry.ts", note: "Retries a failed request once after refreshing." },
    ],
    testPlan: [
      "Log out while a refresh is in flight; no new token is issued.",
      "Unit test: a second 401 after refresh is not retried.",
    ],
  };
}

/** Sample suggested reviewers the preview shows. */
const PREVIEW_SUGGESTED = [
  { name: "bob", login: "bob", reason: "owns `src/auth/**`" },
  { name: "carol", login: "carol", reason: "last changed `retry.ts`" },
];

/** Values for every template placeholder, as one sample review would fill them. */
export function slackPreviewVars(
  outcome: SlackReviewOutcome,
  model: { model: string; provider: string },
  opts: {
    cloneRepo?: boolean;
    /** Off: `{risk}`, `{walkthrough}` and `{testPlan}` are empty, as in a real review. */
    triage?: boolean;
    suggestReviewers?: SlackSuggestReviewersMode;
    /** Slack ids by login, so `mention` shows who would be tagged. */
    authorSlackIds?: Record<string, string>;
    /** `releaseNotes`: a sample changelog line under the risk line. */
    releaseNotes?: boolean;
  } = {},
): Record<string, string> {
  const triage = opts.triage === false ? undefined : slackPreviewTriage(outcome);
  const suggested = PREVIEW_SUGGESTED.map((row) => ({
    ...row,
    ...(opts.authorSlackIds?.[row.login] ? { slackId: opts.authorSlackIds[row.login] } : {}),
  }));
  const comments = sampleFindingCount(outcome);
  const summary =
    outcome === "changesRequested"
      ? "The refresh endpoint skips the session check, so a revoked token can still mint new ones."
      : outcome === "commented"
        ? "Token refresh can race with logout; two smaller notes on retries."
        : "Small, well-scoped change with tests.";
  return {
    title: "Refresh tokens on 401",
    author: "alice",
    sha: "3f9c2ab",
    model: model.model,
    provider: model.provider,
    files: "6 files (2 generated/lockfile skipped)",
    tokens: "9,840",
    checkout: opts.cloneRepo ? ", with the repo checked out to check callers and tests" : "",
    // Request options and per-repo settings only show when a request or repo applies them.
    options: "",
    config: "",
    comments: reviewPlural(comments, "comment"),
    summary,
    // A first review has no earlier findings; the preview shows the plain reply.
    progress: "",
    findings: formatSlackReviewFindings(
      SAMPLE_FINDINGS.slice(0, comments).map((row, i) => ({ ...row, id: i + 1 })),
    ),
    risk:
      formatSlackRiskVar(triage) +
      (opts.releaseNotes && outcome !== "failed" && outcome !== "skipped"
        ? formatSlackReleaseNoteLine(
            "Sessions now refresh on their own instead of logging you out.",
          )
        : ""),
    walkthrough: formatSlackWalkthroughVar(triage),
    testPlan: formatSlackTestPlanVar(triage),
    reviewers: formatSlackSuggestedReviewers(suggested, opts.suggestReviewers ?? "names"),
    ahead: "1 review",
    dismissed: "#2 (`src/http/retry.ts:18`)",
    part: "2 of 4",
    usage: formatSlackReviewUsage({
      model: model.model,
      inputTokens: 10_240,
      outputTokens: 640,
      cachedInputTokens: 3_100,
      usd: 0.05,
      elapsedMs: 21_000,
      ...(opts.cloneRepo ? { lookups: 14 } : {}),
    }),
    reason: outcome === "failed" ? "the model call failed (429 rate limited)" : "it is a draft",
  };
}

/** Slack mrkdwn as the Slack pane renders it: links, *bold*, _italic_, `code`, :emoji:. */
export function slackPreviewHtml(text: string): string {
  return applySlackEmoji(formatMarkdown(slackMrkdwnToMarkdown(text)));
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]!.toUpperCase())
      .join("") || "?"
  );
}

function PreviewMessage(props: {
  name: string;
  time: string;
  text: string;
  hue: number;
  avatarUrl?: string;
  you?: boolean;
  app?: boolean;
  reactions?: string[];
  /** Block Kit buttons under the text, drawn inert. */
  buttons?: SlackPreviewButtonRow[];
  testId?: string;
}) {
  return (
    <article className={`slack-msg${props.you ? " you" : ""}`} data-testid={props.testId}>
      <span
        className="slack-avatar"
        style={{ background: `hsl(${props.hue} 28% 28%)` }}
        aria-hidden
      >
        {props.avatarUrl ? <img src={props.avatarUrl} alt="" /> : initials(props.name)}
      </span>
      <div className="slack-msg-body">
        <div className="slack-msg-meta">
          <strong className="slack-msg-name">{props.name}</strong>
          {props.app ? <span className="slack-reviewer-app-chip">App</span> : null}
          <time>{props.time}</time>
        </div>
        <div
          className="slack-md pr-md"
          dangerouslySetInnerHTML={{ __html: slackPreviewHtml(props.text) }}
        />
        {props.buttons?.length ? (
          <div className="slack-reviewer-preview-blocks" aria-label="Buttons on the reply">
            {props.buttons.map((row, i) => (
              <div key={row.label ?? `footer-${i}`} className="slack-reviewer-preview-block">
                {row.label ? (
                  <div className="slack-reviewer-preview-block-label">{row.label}</div>
                ) : null}
                <div className="slack-reviewer-preview-block-buttons">
                  {row.buttons.map((name) => (
                    <span key={name} className="slack-reviewer-preview-button">
                      {name}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {props.reactions?.length ? (
          <div className="slack-reactions">
            {props.reactions.map((name) => (
              <span key={name} className="slack-reaction" title={`:${name}:`}>
                <span dangerouslySetInnerHTML={{ __html: applySlackEmoji(`:${name}:`) }} />1
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </article>
  );
}

/**
 * A mock Slack thread showing exactly what this reviewer posts for one outcome: the request,
 * the "started" reply, and the final reply, with this reviewer's templates, identity, and
 * reactions. Text goes through the same renderer as the Slack pane.
 */
export function SlackReviewerPreview(props: {
  reviewer: SlackReviewer;
  model: { model: string; provider: string };
  /** Signed-in Slack user, for "post as me". */
  me?: { name?: string; avatarUrl?: string };
}) {
  const { reviewer } = props;
  const outcomes = slackReviewOutcomesFor(reviewer.forgeMode);
  const [outcome, setOutcome] = useState<SlackReviewOutcome>("commented");
  // Switching to comment-only hides Approved / Changes requested; fall back without an effect.
  const shown = (outcomes.includes(outcome) ? outcome : "commented") as Exclude<
    SlackReviewOutcome,
    "answered"
  >;
  // Final messages start with an @-mention of the author when the sample author is mapped.
  const mention =
    reviewer.mentionAuthor &&
    reviewer.authorSlackIds.alice &&
    shown !== "skipped" &&
    shown !== "failed"
      ? "*@alice* "
      : "";
  const vars = slackPreviewVars(shown, props.model, {
    cloneRepo: reviewer.cloneRepo,
    triage: reviewer.triage,
    suggestReviewers: reviewer.suggestReviewers,
    authorSlackIds: reviewer.authorSlackIds,
    releaseNotes: reviewer.releaseNotes,
  });
  // `triageDetail`: walkthrough and test plan follow the final reply in their own message.
  const detail =
    reviewer.triage && reviewer.triageDetail && shown !== "skipped" && shown !== "failed"
      ? formatSlackTriageDetail(slackPreviewTriage(shown))
      : "";
  // Skips are decided before the review starts, so they post no "started" line.
  const replies: Array<{ key: string; text: string; buttons?: SlackPreviewButtonRow[] }> = [
    ...(shown === "skipped"
      ? []
      : [
          {
            key: "started",
            text: renderSlackReviewerStatus(reviewer.status.started, SLACK_PREVIEW_PR, vars),
          },
        ]),
    {
      key: shown,
      text: `${mention}${renderSlackReviewerStatus(reviewer.status[shown], SLACK_PREVIEW_PR, vars)}`,
      buttons: slackPreviewButtons(reviewer, shown),
    },
    ...(detail ? [{ key: "triage-detail", text: detail }] : []),
  ];
  const asMe = reviewer.postAs === "user";
  const replyName = asMe ? props.me?.name || "You" : "Locus";
  const finalReaction = slackReviewOutcomeReaction(shown, reviewer.reactionMap);
  // Skips post nothing on the PR post; anything that started shows the pickup mark too.
  const pickup = shown === "skipped" ? "" : reviewer.reactionMap.pickup;
  const shownReactions = [pickup, finalReaction].filter((row): row is string => Boolean(row));
  const reactions = reviewer.reactions && shownReactions.length ? shownReactions : undefined;

  return (
    <div
      className="slack-reviewer-slack-preview"
      data-testid={`slack-reviewer-preview-${reviewer.id}`}
    >
      <div className="slack-reviewer-preview-head">
        <h4 className="slack-reviewer-section">Slack preview</h4>
        <div className="slack-reviewer-preview-chips" role="group" aria-label="Preview outcome">
          {outcomes.map((row) => (
            <button
              key={row}
              type="button"
              className={`btn small ghost${row === shown ? " on" : ""}`}
              aria-pressed={row === shown}
              data-testid={`slack-reviewer-preview-outcome-${row}`}
              onClick={() => setOutcome(row)}
            >
              {OUTCOME_CHIPS[row]}
            </button>
          ))}
        </div>
      </div>
      <div className="slack-reviewer-thread" aria-label="Slack thread preview">
        <PreviewMessage
          name="alice"
          time="10:02 AM"
          hue={200}
          text={`can someone take a look? ${SLACK_PREVIEW_PR.url}`}
          reactions={reactions}
          testId="slack-reviewer-preview-request"
        />
        <div className="slack-reviewer-thread-divider">
          <span>
            {replies.length} {replies.length === 1 ? "reply" : "replies"}
          </span>
        </div>
        {replies.map((reply, i) => (
          <PreviewMessage
            key={reply.key}
            name={replyName}
            time={i === 0 ? "10:02 AM" : "10:03 AM"}
            hue={asMe ? 28 : 265}
            avatarUrl={asMe ? props.me?.avatarUrl : undefined}
            you={asMe}
            app={!asMe}
            text={formatSlackReviewerMessage(reply.text, reviewer.includeLocusVersion, APP_VERSION)}
            buttons={reply.buttons}
            testId={`slack-reviewer-preview-reply-${reply.key}`}
          />
        ))}
      </div>
      <p className="hint">
        Sample PR and numbers. Real replies carry each review&apos;s model, files, findings, and
        usage.
        {reviewer.reactions ? " Reactions use your Slack account." : ""}
        {reviewer.interactiveButtons && reviewer.postAs === "user"
          ? " Buttons are only added to bot posts."
          : ""}
      </p>
    </div>
  );
}
