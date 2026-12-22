/** Reviews: one review run as a row, and the small pieces the run lists share. */
import { Fragment, type ReactNode } from "react";
import type { SlackReviewOutcome, SlackReviewRun } from "@locus/shared";
import { formatAgo } from "@/lib/timeAgo";
import { SlackReviewTraceToggle } from "./SlackReviewTraceView";

export const OUTCOME_LABELS: Record<SlackReviewOutcome, string> = {
  approved: "Approved",
  commented: "Commented",
  changesRequested: "Changes requested",
  clean: "No issues",
  skipped: "Skipped",
  failed: "Failed",
  answered: "Answered a question",
};

/** A PR link styled with the theme, not the browser's default blue. */
export function PrLink(props: { url: string; pr: string }) {
  return (
    <a className="slack-reviewer-pr-link" href={props.url} target="_blank" rel="noreferrer">
      {props.pr}
    </a>
  );
}

/** "4m ago" with the full local date and time as a tooltip. */
export function Ago(props: { iso: string; prefix?: string }) {
  const t = Date.parse(props.iso);
  return (
    <time
      dateTime={props.iso}
      title={Number.isNaN(t) ? undefined : new Date(t).toLocaleString()}
      data-testid="slack-reviewer-ago"
    >
      {props.prefix}
      {formatAgo(props.iso)}
    </time>
  );
}

/** Muted "a · b · c" line; empty parts are dropped. */
export function MetaLine(props: { parts: ReactNode[]; className?: string }) {
  const parts = props.parts.filter((part) => part !== undefined && part !== null && part !== "");
  if (!parts.length) return null;
  return (
    <span className={`meta${props.className ? ` ${props.className}` : ""}`}>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i ? " · " : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** Opens a review's Slack thread in the Slack pane. Hidden for runs with no thread (dry runs). */
export function OpenChatButton(props: {
  channelId?: string;
  threadTs?: string;
  onOpenChat?: (channelId: string, threadTs: string) => void;
}) {
  const { channelId, threadTs, onOpenChat } = props;
  if (!channelId || !threadTs || !onOpenChat) return null;
  return (
    <button
      type="button"
      className="btn small ghost slack-reviewer-open-chat"
      data-testid="slack-reviewer-open-chat"
      onClick={() => onOpenChat(channelId, threadTs)}
    >
      Open in Slack
    </button>
  );
}

/** Opens a run in Reviews → Chats. */
export function ViewReviewButton(props: {
  conversationId?: string;
  onView?: (conversationId: string) => void;
}) {
  const { conversationId, onView } = props;
  if (!conversationId || !onView) return null;
  return (
    <button
      type="button"
      className="btn small ghost slack-reviewer-view-chat"
      data-testid="slack-reviewer-view-chat"
      onClick={() => onView(conversationId)}
    >
      View chat
    </button>
  );
}

/** "round 1: 1 fixed, 1 still open, sent back" for a run that checked a fix loop round. */
function fixLoopLine(loop: NonNullable<SlackReviewRun["fixLoop"]>): string {
  const parts = [
    loop.fixed ? `${loop.fixed} fixed` : "",
    loop.unverified ? `${loop.unverified} not verified` : "",
    loop.open ? `${loop.open} still open` : "",
  ].filter(Boolean);
  const next =
    loop.next === "next-round" ? ", sent back" : loop.next === "stop" ? ", needs a person" : "";
  return `fix round ${loop.round}: ${parts.join(", ") || "nothing checked"}${next}`;
}

export function SlackReviewRunRow(props: {
  run: SlackReviewRun;
  reviewerName?: string;
  onOpenChat?: (channelId: string, threadTs: string) => void;
  /** Read this run in Reviews → Chats. */
  onView?: (conversationId: string) => void;
}) {
  const { run } = props;
  const approx = run.usage?.estimated ? "~" : "";
  const tokens = run.usage
    ? `${approx}${run.usage.inputTokens.toLocaleString("en-US")} in${run.usage.cachedInputTokens ? ` (${run.usage.cachedInputTokens.toLocaleString("en-US")} cached)` : ""} / ${approx}${run.usage.outputTokens.toLocaleString("en-US")} out${run.usage.estimated ? " (estimated)" : ""}`
    : undefined;
  const cost =
    run.usd !== undefined
      ? `~$${run.usd < 0.01 ? run.usd.toFixed(4) : run.usd.toFixed(2)}`
      : undefined;
  return (
    <li className={`slack-reviewer-run slack-reviewer-run-rich ${run.outcome}`}>
      <div className="slack-reviewer-run-main">
        <div className="slack-reviewer-run-primary">
          <span className={`slack-reviewer-outcome ${run.partial ? "failed" : run.outcome}`}>
            {run.partial
              ? "Partial review"
              : run.fixLoop
                ? "Verified a fix"
                : OUTCOME_LABELS[run.outcome]}
          </span>
          <PrLink url={run.url} pr={run.pr} />
          <MetaLine
            className="slack-reviewer-run-result"
            parts={[
              props.reviewerName,
              run.comments !== undefined
                ? `${run.comments} comment${run.comments === 1 ? "" : "s"}`
                : undefined,
              run.votes && (run.votes.up || run.votes.down)
                ? `👍 ${run.votes.up} · 👎 ${run.votes.down}`
                : undefined,
              run.fixLoop ? fixLoopLine(run.fixLoop) : undefined,
              run.dryRun ? "dry run" : undefined,
              run.riskSummary,
              run.reason,
            ]}
          />
        </div>
        <MetaLine
          className="slack-reviewer-run-secondary"
          parts={[run.model, tokens, cost, <Ago key="at" iso={run.at} />]}
        />
      </div>
      <ViewReviewButton conversationId={run.conversationId} onView={props.onView} />
      <OpenChatButton
        channelId={run.channelId}
        threadTs={run.threadTs}
        onOpenChat={props.onOpenChat}
      />
      <SlackReviewTraceToggle traceId={run.traceId} />
    </li>
  );
}
