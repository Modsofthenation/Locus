import {
  type AgentSession,
  isHiddenChatMessage,
  operatorVisibleText,
  toolCallState,
} from "@locus/shared";
import { dialogue } from "@/lib/conversation";
import { relativeDate } from "@/lib/chatTools";
import { latestTurnOutcome, turnTestsLabel } from "@/lib/turnOutcome";

export function Trust({
  session,
  insert,
  jump,
}: {
  session: AgentSession;
  insert: (text: string) => void;
  jump: (id: string) => void;
}) {
  const rows = session.messages.filter((m) => !isHiddenChatMessage(m));
  let last = rows.length - 1;
  while (last >= 0 && (rows[last]?.role !== "user" || rows[last]?.steer)) last--;
  const calls = [
    ...new Map(
      rows
        .slice(Math.max(0, last))
        .flatMap((m) => (m.toolCalls ?? []).map((c) => [c.id, { c, m }] as const)),
    ).values(),
  ];
  const outcome = latestTurnOutcome(session);
  const reply = dialogue(rows.slice(Math.max(0, last)))
    .filter((m) => m.role === "assistant")
    .at(-1);
  const tests = turnTestsLabel(outcome?.tests ?? []);
  return (
    <>
      <article className="desk-card">
        <strong>Objective</strong>
        <p>
          {last < 0
            ? "No prompt yet"
            : operatorVisibleText("user", rows[last]!.content).slice(0, 600)}
        </p>
        <small>
          {session.status} · {relativeDate(session.updatedAt)}
        </small>
      </article>
      <details open>
        <summary>Workspace and permissions</summary>
        <p>
          {session.hostDir || session.runtime} · {session.autonomy || "Default autonomy"}
        </p>
        <p>
          Network · {session.offline ? "Offline" : (session.network ?? "Runtime default")}{" "}
          {session.allowHosts?.join(", ")}
        </p>
        <p>Tools · {session.allowedTools?.join(", ") || "Runtime defaults"}</p>
        {session.maxUsd && <small>Turn limit · USD {session.maxUsd}</small>}
      </details>
      <h4>Planned work</h4>
      {!(session.taskList ?? session.plan?.items)?.length && (
        <small>No tasks recorded for this chat.</small>
      )}
      {(session.taskList ?? session.plan?.items ?? []).map((t) => (
        <div key={t.id}>
          {t.status} · {t.text}
        </div>
      ))}
      <h4>Observed tool activity · {calls.length}</h4>
      {!calls.length && <small>No tool calls recorded for this turn.</small>}
      {calls.map(({ c, m }) => (
        <details key={c.id}>
          <summary>
            {toolCallState(c)} · {c.name} {String(c.arguments?.path ?? "")}
          </summary>
          <p>
            {String(
              c.arguments?.reason ??
                c.arguments?.description ??
                c.arguments?.command ??
                "No reason provided by the agent.",
            )}
          </p>
          {c.error && (
            <button
              onClick={() =>
                insert("Diagnose this failure before retrying.\n" + c.name + " · " + c.error)
              }
            >
              Prepare recovery
            </button>
          )}
          <button onClick={() => jump(m.id)}>View in thread</button>
        </details>
      ))}
      <article className="desk-card">
        <strong>Recorded checks</strong>
        <p>{tests?.text ?? "No recorded test result this turn."}</p>
        {outcome?.tests.map((t, i) => (
          <small key={i}>
            {t.outdated ? "Passed before latest edits" : t.passed ? "Passed" : "Failed"} ·{" "}
            {t.command}
          </small>
        ))}
      </article>
      {reply && (
        <details>
          <summary>Agent report · verify against the checks above</summary>
          <p>{reply.content}</p>
          <button
            onClick={() =>
              insert(
                "List your assumptions, unresolved decisions and claims that still need independent verification.",
              )
            }
          >
            Ask about assumptions
          </button>
        </details>
      )}
    </>
  );
}
