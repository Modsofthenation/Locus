import { useState } from "react";
import type { AgentSession } from "@locus/shared";
import {
  LANE_LABEL,
  PHASE_LABEL,
  formatElapsed,
  isLive,
  swarmStatusLine,
  type SwarmRun,
  type SwarmTarget,
} from "@/lib/agentSwarm";
import { canSteer, swarmAsk, type SwarmAsk } from "@/lib/swarmActions";
import type { SwarmAlert } from "@/lib/swarmAlerts";
import { formatDuration } from "@/lib/swarmMetrics";
import { api } from "@/lib/api";
import { showErrorNotice, showNotice } from "@/lib/notice";
import { useClock } from "@/lib/useClock";
import { SwarmRunChips } from "./SwarmStats";
import { previewText } from "@/lib/previewText";

/** Ticking "3m 12s" for one run, so the list around it does not re-render every second. */
export function Elapsed(props: { since: string; prefix?: string }) {
  const now = useClock(1000);
  return (
    <>
      {props.prefix}
      {formatElapsed(props.since, now)}
    </>
  );
}

type Busy = null | "approve" | "deny" | "send" | "stop" | "steer";

function useSessionAction(onSession?: (session: AgentSession) => void) {
  const [busy, setBusy] = useState<Busy>(null);
  const run = async (kind: Exclude<Busy, null>, work: () => Promise<unknown>, fail: string) => {
    if (busy) return false;
    setBusy(kind);
    try {
      const result = await work();
      if (result && typeof result === "object" && "messages" in result) {
        onSession?.(result as AgentSession);
      }
      return true;
    } catch (err) {
      showErrorNotice(err, fail);
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

/** Text box with a send button, for answers, replies, and steering notes. */
function ReplyForm(props: {
  placeholder: string;
  label: string;
  busy: boolean;
  submitLabel?: string;
  testId: string;
  onSend: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  return (
    <form
      className="swarm-reply-form"
      onSubmit={(event) => {
        event.preventDefault();
        const value = text.trim();
        if (!value) return;
        void props.onSend(value).then((ok) => ok && setText(""));
      }}
    >
      <input
        value={text}
        disabled={props.busy}
        onChange={(event) => setText(event.target.value)}
        placeholder={props.placeholder}
        aria-label={props.label}
        data-testid={`${props.testId}-input`}
      />
      <button
        type="submit"
        className="btn small primary"
        disabled={props.busy || !text.trim()}
        data-testid={`${props.testId}-send`}
      >
        {props.busy ? "Sending…" : (props.submitLabel ?? "Send")}
      </button>
    </form>
  );
}

/**
 * Act on a run from the swarm: approve or deny the tool call it is waiting on, answer its
 * question, reply to a stop, steer it, or stop it. `compact` is the roster's inline row: the
 * quick decisions only, with anything needing typing left to the detail card.
 */
export function SwarmQuickActions(props: {
  row: SwarmRun;
  session?: AgentSession;
  compact?: boolean;
  /** Stop is offered inline only for a run that is misbehaving (an alert). */
  alerting?: boolean;
  onSession?: (session: AgentSession) => void;
  onOpen?: (target: SwarmTarget) => void;
  onPin?: (key: string) => void;
}) {
  const { row, session, compact } = props;
  const { busy, run } = useSessionAction(props.onSession);
  const [confirmStop, setConfirmStop] = useState(false);
  const sessionId = session?.id;
  const ask: SwarmAsk | undefined = row.phase === "needs-you" ? swarmAsk(session) : undefined;
  const steerable = isLive(row) && row.phase !== "needs-you" && canSteer(session);
  const pin = () => props.onPin?.(row.key);

  const decide = (decision: "approved" | "denied", callId: string) =>
    run(
      decision === "approved" ? "approve" : "deny",
      () => api.resolveApproval(sessionId!, callId, decision),
      decision === "approved" ? "Could not approve" : "Could not deny",
    );
  const answer = (callId: string, value: string) =>
    run(
      "send",
      () => api.resolveApproval(sessionId!, callId, "approved", value),
      "Could not send the answer",
    );
  const reply = (value: string) =>
    run("send", () => api.chat(sessionId!, value), "Could not send the reply");
  const steer = (value: string) =>
    run(
      "steer",
      () => api.chat(sessionId!, value, { steer: true }),
      "Could not steer the run",
    ).then((ok) => {
      if (ok) showNotice("Sent. It reads your note before its next step.");
      return ok;
    });
  const stop = () =>
    run("stop", () => api.abortChat(sessionId!), "Could not stop the run").then((ok) => {
      setConfirmStop(false);
      return ok;
    });

  if (!sessionId) return null;
  const parts: React.ReactNode[] = [];

  if (ask?.type === "approval") {
    parts.push(
      <div key="approve" className="swarm-actions-row">
        {compact ? null : <p className="swarm-ask">{ask.label}</p>}
        <button
          type="button"
          className="btn small primary"
          disabled={Boolean(busy)}
          data-testid="swarm-approve"
          title={compact ? `Approve: ${ask.label}` : undefined}
          onClick={() => void decide("approved", ask.callId)}
        >
          {busy === "approve" ? "Approving…" : "Approve"}
        </button>
        <button
          type="button"
          className="btn small"
          disabled={Boolean(busy)}
          data-testid="swarm-deny"
          onClick={() => void decide("denied", ask.callId)}
        >
          {busy === "deny" ? "Denying…" : "Deny"}
        </button>
      </div>,
    );
  } else if (ask?.type === "question") {
    const choices = compact ? ask.choices.slice(0, 3) : ask.choices;
    parts.push(
      <div key="question" className="swarm-actions-col">
        {compact ? null : <p className="swarm-ask">{ask.question}</p>}
        {choices.length || compact ? (
          <div className="swarm-actions-row">
            {choices.map((choice) => (
              <button
                key={choice}
                type="button"
                className="btn small"
                disabled={Boolean(busy)}
                data-testid="swarm-choice"
                title={compact ? ask.question : undefined}
                onClick={() => void answer(ask.callId, choice)}
              >
                {choice}
              </button>
            ))}
            {compact && (ask.allowFreeText || ask.choices.length > choices.length) ? (
              <button type="button" className="btn small ghost" onClick={pin}>
                Answer…
              </button>
            ) : null}
          </div>
        ) : null}
        {!compact && ask.allowFreeText ? (
          <ReplyForm
            placeholder="Type an answer"
            label="Answer"
            busy={Boolean(busy)}
            testId="swarm-answer"
            onSend={(value) => answer(ask.callId, value)}
          />
        ) : null}
      </div>,
    );
  } else if (ask?.type === "form") {
    parts.push(
      <div key="form" className="swarm-actions-row">
        {compact ? null : <p className="swarm-ask">{ask.count} questions to answer</p>}
        <button
          type="button"
          className="btn small primary"
          onClick={() => props.onOpen?.({ type: "session", id: sessionId })}
        >
          Answer in chat
        </button>
      </div>,
    );
  } else if (ask?.type === "reply") {
    parts.push(
      compact ? (
        <div key="reply" className="swarm-actions-row">
          <button type="button" className="btn small" onClick={pin} title={ask.reason}>
            Reply…
          </button>
        </div>
      ) : (
        <div key="reply" className="swarm-actions-col">
          <p className="swarm-ask">{ask.reason}</p>
          <ReplyForm
            placeholder="Reply to the agent"
            label="Reply"
            busy={Boolean(busy)}
            testId="swarm-reply"
            onSend={reply}
          />
        </div>
      ),
    );
  }

  if (steerable && (!compact || props.alerting)) {
    parts.push(
      <div key="steer" className="swarm-actions-col">
        {compact ? null : (
          <ReplyForm
            placeholder="Steer it: a note it reads before its next step"
            label="Steer this run"
            busy={Boolean(busy)}
            submitLabel="Steer"
            testId="swarm-steer"
            onSend={steer}
          />
        )}
        <div className="swarm-actions-row">
          {confirmStop ? (
            <>
              <button
                type="button"
                className="btn small danger"
                disabled={Boolean(busy)}
                data-testid="swarm-stop-confirm"
                onClick={() => void stop()}
              >
                {busy === "stop" ? "Stopping…" : "Stop this turn"}
              </button>
              <button
                type="button"
                className="btn small ghost"
                onClick={() => setConfirmStop(false)}
              >
                Keep going
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn small ghost"
              disabled={Boolean(busy)}
              data-testid="swarm-stop"
              title="Stop the turn it is on. The chat stays; you can carry on from it."
              onClick={() => setConfirmStop(true)}
            >
              Stop
            </button>
          )}
        </div>
      </div>,
    );
  }

  if (!parts.length) return null;
  return (
    <div
      className={`swarm-actions${compact ? " is-compact" : ""}`}
      data-testid={compact ? "swarm-row-actions" : "swarm-card-actions"}
    >
      {parts}
    </div>
  );
}

/**
 * The run pinned from the canvas (click, or Enter on a focused flock): its recent tool calls
 * with times, the files it edited, its numbers, and what you can do about it.
 */
export function SwarmDetailCard(props: {
  row: SwarmRun;
  session?: AgentSession;
  alerts: SwarmAlert[];
  onClose: () => void;
  onOpen?: (target: SwarmTarget) => void;
  onSession?: (session: AgentSession) => void;
  /** Wall display: no actions, just the story. */
  passive?: boolean;
}) {
  const { row } = props;
  const now = useClock(5000);
  const stats = row.stats;
  const clashes = new Map((stats?.collisions ?? []).map((c) => [c.path, c.with]));
  const edited = stats?.files?.editedPaths ?? [];
  return (
    <aside
      className={`swarm-card phase-${row.phase} kind-${row.kind}`}
      data-testid="swarm-card"
      aria-label={`Details: ${row.title}`}
    >
      <header className="swarm-card-head">
        <span
          className={`swarm-roster-dot phase-${row.phase} kind-${row.kind}`}
          aria-hidden="true"
        />
        <div className="swarm-card-title">
          <strong>{row.title}</strong>
          <span>
            {PHASE_LABEL[row.phase]}
            {isLive(row) || row.phase === "needs-you" ? (
              <>
                {" · "}
                <Elapsed since={row.since} />
              </>
            ) : null}
            {(row.tag ?? row.model) ? ` · ${row.tag ?? row.model}` : ""}
          </span>
        </div>
        {props.passive ? null : (
          <button
            type="button"
            className="btn small ghost swarm-card-close"
            aria-label="Close details"
            title="Close (Esc)"
            onClick={props.onClose}
          >
            ×
          </button>
        )}
      </header>
      {row.activity ? (
        <p className="swarm-card-activity">{previewText(row.activity, 280)}</p>
      ) : null}
      {props.alerts.length ? (
        <ul className="swarm-card-alerts">
          {props.alerts.map((alert) => (
            <li key={alert.kind + alert.text} className={`is-${alert.level}`}>
              {alert.text}
            </li>
          ))}
        </ul>
      ) : null}
      <SwarmRunChips row={row} now={now} />
      {row.trail.length ? (
        <section className="swarm-card-section">
          <h4>Recent tool calls</h4>
          <ol className="swarm-card-trail">
            {[...row.trail].reverse().map((bead) => (
              <li
                key={bead.id}
                className={
                  bead.status === "failed"
                    ? "is-failed"
                    : bead.status === "open"
                      ? "is-open"
                      : undefined
                }
              >
                <i className={`swarm-bead lane-${bead.lane}`} aria-hidden="true" />
                <span className="swarm-card-trail-label" title={bead.label}>
                  {bead.label || LANE_LABEL[bead.lane]}
                </span>
                <span className="swarm-card-trail-time">
                  {bead.awaiting
                    ? "awaiting approval"
                    : bead.status === "open"
                      ? bead.at
                        ? `running ${formatDuration(Math.max(0, now - (Date.parse(bead.at) || now)))}`
                        : "running"
                      : bead.ms != null
                        ? formatDuration(bead.ms)
                        : ""}
                  {bead.status === "failed" ? " · failed" : ""}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {edited.length ? (
        <section className="swarm-card-section">
          <h4>Edited this turn</h4>
          <ul className="swarm-card-files">
            {edited.slice(0, 8).map((path) => (
              <li key={path} className={clashes.has(path) ? "is-clash" : undefined}>
                <code title={path}>{path}</code>
                {clashes.has(path) ? <span> · also {clashes.get(path)}</span> : null}
              </li>
            ))}
            {edited.length > 8 ? (
              <li className="swarm-card-more">and {edited.length - 8} more</li>
            ) : null}
          </ul>
        </section>
      ) : null}
      {row.subagents ? (
        <p className="swarm-card-note">
          {row.subagents} subagent{row.subagents === 1 ? "" : "s"} working
        </p>
      ) : null}
      {props.passive ? null : (
        <>
          <SwarmQuickActions
            row={row}
            session={props.session}
            onSession={props.onSession}
            onOpen={props.onOpen}
          />
          <footer className="swarm-card-foot">
            <span className="swarm-card-status">
              {swarmStatusLine({ ...row, activity: previewText(row.activity, 200) || undefined })}
            </span>
            {row.target && props.onOpen ? (
              <button
                type="button"
                className="btn small"
                data-testid="swarm-card-open"
                onClick={() => props.onOpen!(row.target!)}
              >
                {row.target.type === "session"
                  ? "Open chat"
                  : row.target.type === "run"
                    ? "View run"
                    : "Open thread"}
              </button>
            ) : null}
          </footer>
        </>
      )}
    </aside>
  );
}
