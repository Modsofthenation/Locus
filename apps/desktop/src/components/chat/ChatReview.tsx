import { useMemo, useState } from "react";
import { operatorVisibleText, type AgentSession } from "@locus/shared";
import { activityDigest, chapters, contextHints } from "@/lib/chatReview";
import { latestTurnOutcome, turnOutcomeHeadline } from "@/lib/turnOutcome";
import type { ChatMessage } from "@locus/shared";
import { screenshotSrc } from "./GuestTimeline";

type Navigation = { session: AgentSession; jump: (id: string) => void };
export function CatchUp({
  session,
  marker,
  jump,
  latest,
}: Navigation & { marker: string; latest: () => void }) {
  const [closed, close] = useState(false);
  // Freeze the end of the unread range while new work streams in.
  const [end] = useState(() => session.messages.at(-1)?.id);
  const digest = useMemo(() => {
    if (closed) return null;
    const first = session.messages.findIndex((row) => row.id === marker);
    const last = session.messages.findIndex((row) => row.id === end);
    return first >= 0 && last >= first
      ? activityDigest(session.messages.slice(first, last + 1))
      : null;
  }, [session.messages, marker, end, closed]);
  if (!digest || closed) return null;
  const { checks, files, approvals, reply, calls } = digest;
  const failed = checks.filter((check) => !check.passed || check.outdated);
  return (
    <div className="chat-catchup">
      <details>
        <summary>
          Since you left{approvals.length > 0 && " · Approval requested"}
          {failed.length > 0 && " · Checks need attention"}
          {files.length > 0 && (files.length === 1 ? " · 1 file" : " · " + files.length + " files")}
          {!approvals.length &&
            !failed.length &&
            reply &&
            " · " + operatorVisibleText(reply.role, reply.content).trim().slice(0, 72)}
          {checks.length > 0 &&
            " · " + (checks.length - failed.length) + "/" + checks.length + " checks passed"}
        </summary>
        {calls > 0 && <small>{calls === 1 ? "1 tool call" : calls + " tool calls"}</small>}
        {reply && <p>{operatorVisibleText(reply.role, reply.content).slice(0, 360)}</p>}
        {files.length > 0 && <p>{files.map((f) => f.path).join(", ")}</p>}
        {approvals.map(({ call, id }) => (
          <button type="button" className="btn small" key={call.id} onClick={() => jump(id)}>
            Review {call.name}
          </button>
        ))}
        {failed.map((check) => (
          <button
            type="button"
            className="btn small"
            key={check.command}
            onClick={() => jump(check.id)}
          >
            {check.outdated ? "Outdated" : "Failed"} · {check.command}
          </button>
        ))}
        <button type="button" className="btn small" onClick={() => jump(marker)}>
          First unread
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            latest();
            close(true);
          }}
        >
          Latest
        </button>
      </details>
      <button
        type="button"
        className="btn small ghost"
        aria-label="Dismiss catch-up"
        onClick={() => close(true)}
      >
        ×
      </button>
    </div>
  );
}

export function ChapterList({
  session,
  jump,
  insert,
}: Navigation & { insert?: (v: string) => void }) {
  const [expanded, expand] = useState(false);
  const rows = useMemo(
    () => (expanded ? chapters(session.messages) : []),
    [session.messages, expanded],
  );
  const [query, search] = useState("");
  return (
    <details className="chat-chapters" onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>Tasks and changes{expanded ? " · " + rows.length : ""}</summary>
      <input
        aria-label="Search tasks and files"
        placeholder="Task or changed file"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {rows.map(({ prompt, title, outcome, shots, reply, decisions }, i) => {
        const summary = reply ? operatorVisibleText(reply.role, reply.content).slice(0, 600) : "";
        const pending =
          i === rows.length - 1
            ? (session.taskList ?? session.plan?.items ?? [])
                .filter((t) => t.status !== "done")
                .map((t) => t.text)
            : [];
        const result = i === rows.length - 1 ? latestTurnOutcome(session) : outcome;
        const names = result?.files.map((f) => f.path) ?? [];
        if (
          ![title, summary, ...decisions, ...pending, ...names].some((s) =>
            s.toLowerCase().includes(query.trim().toLowerCase()),
          )
        )
          return null;
        return (
          <details key={prompt.id}>
            <summary>
              {new Date(prompt.createdAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}{" "}
              · {title}
            </summary>
            <button onClick={() => jump(prompt.id)}>Go to request</button>
            {reply && <button onClick={() => jump(reply.id)}>Go to reply</button>}
            {summary && <p>{summary}</p>}
            {!!decisions.length && (
              <details>
                <summary>Possible decisions and constraints</summary>
                {decisions.map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
              </details>
            )}
            {!!pending.length && <p>Remaining · {pending.join(" · ")}</p>}
            {insert && (
              <button
                onClick={() =>
                  insert(
                    [
                      "Check the current workspace before continuing from this earlier exchange. Avoid repeating completed actions.",
                      "Request",
                      operatorVisibleText(prompt.role, prompt.content),
                      "Reply excerpt",
                      summary,
                      ...names,
                      ...pending,
                    ].join("\n"),
                  )
                }
              >
                Continue from here in draft
              </button>
            )}
            {result && <p>{turnOutcomeHeadline(result)}</p>}
            {names.map((path) => (
              <div key={path}>{path}</div>
            ))}
            {result?.checks?.map((check) => (
              <details key={check.command}>
                <summary>
                  {check.outdated ? "Outdated" : check.passed ? "Passed" : "Failed"} ·{" "}
                  {check.command}
                </summary>
                <pre>{check.output}</pre>
              </details>
            ))}
            {shots.length >= 2 && (
              <details>
                <summary>Compare first and last capture</summary>
                <CaptureComparison
                  sessionId={session.id}
                  before={shots[0]!}
                  after={shots.at(-1)!}
                />
              </details>
            )}
          </details>
        );
      })}
    </details>
  );
}

export function DraftHints({
  session,
  text,
  paths,
  update,
}: {
  session: AgentSession;
  text: string;
  paths: string[];
  update: (s: string) => void;
}) {
  const refs = contextHints(session, text, paths);
  if (!refs.length) return null;
  return (
    <div className="chat-row chat-draft-hints" aria-label="Suggested references">
      {refs.map((ref) => (
        <button
          type="button"
          className="btn small"
          key={ref}
          title={ref}
          onClick={() => {
            const base = ref.startsWith("@")
              ? text
              : text.replace(/@(message|commit|branch)(?::[^\s]*)?$/i, "");
            update(
              base.trimEnd() +
                (base.trim() ? (ref.startsWith(">") ? "\n\n" : " ") : "") +
                ref +
                " ",
            );
          }}
        >
          {ref.slice(0, 65)}
        </button>
      ))}
    </div>
  );
}

function CaptureComparison({
  sessionId,
  before,
  after,
}: {
  sessionId: string;
  before: ChatMessage;
  after: ChatMessage;
}) {
  const [fraction, move] = useState(50);
  return (
    <figure>
      <div className="capture-compare">
        <img loading="lazy" src={screenshotSrc(sessionId, after)} alt="Last capture" />
        <img
          loading="lazy"
          src={screenshotSrc(sessionId, before)}
          style={{ clipPath: "inset(0 " + (100 - fraction) + "% 0 0)" }}
          alt="First capture"
        />
        <i style={{ left: fraction + "%" }} />
      </div>
      <input
        type="range"
        aria-label="Reveal first capture"
        min={0}
        max={100}
        value={fraction}
        onChange={(e) => move(Number(e.target.value))}
      />
      <figcaption>
        First · {new Date(before.createdAt).toLocaleTimeString()} / Last ·{" "}
        {new Date(after.createdAt).toLocaleTimeString()}
      </figcaption>
    </figure>
  );
}
