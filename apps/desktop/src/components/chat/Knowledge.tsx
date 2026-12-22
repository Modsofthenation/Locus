import { taskBrief } from "@/lib/chatReview";
import { useState } from "react";
import type { AgentSession } from "@locus/shared";
import { dialogue, handover } from "@/lib/conversation";
import { latestTurnOutcome } from "@/lib/turnOutcome";
import { notesFor, relativeDate, type Note } from "@/lib/chatTools";
import { pref, savePref, jumpRequests } from "@/lib/chatWorkspace";
import { useStore } from "@/state/store";
import { api } from "@/lib/api";

export function Knowledge({
  session,
  insert,
  jump,
}: {
  session: AgentSession;
  insert: (s: string) => void;
  jump: (id: string) => void;
}) {
  const { state, dispatch } = useStore();
  const initial = {
    scope: "chat." + session.id,
    topic: "Decision",
    text: "",
    at: 0,
    id: "",
    session: session.id,
  };
  const [draft, edit] = useState<Note>(initial),
    [notes, setNotes] = useState(() => notesFor(session)),
    [notice, warn] = useState("");
  const messages = dialogue(session.messages);
  const latest = messages.at(-1);
  const suggestions = messages
    .slice(-40)
    .filter(
      (m) =>
        m.role === "user" &&
        /\b(decided|always|never|agreed|prefer|decision|must|todo|remaining)\b/i.test(m.content) &&
        !notes.some((n) => n.message === m.id),
    )
    .slice(-5);
  function store(n: Note, remove = false) {
    const all = pref<Note[]>("knowledge", []).filter((v) => v.id !== n.id);
    if (!remove)
      all.unshift({ ...n, text: n.text.trim(), id: n.id || crypto.randomUUID(), at: Date.now() });
    if (!savePref("knowledge", all)) {
      warn("Storage unavailable.");
      return;
    }
    setNotes(notesFor(session));
    edit(initial);
    warn(remove ? "Forgotten." : "Approved and saved.");
  }
  if (session.chatLibrary?.temporary) return null;
  return (
    <>
      <details>
        <summary>Current understanding</summary>
        <p>From visible chat history. Review before saving or sharing.</p>
        <pre className="understanding">{taskBrief(session)}</pre>
        {session.compactSummary && (
          <small>
            Earlier messages have been summarised. See Context for the retained summary.
          </small>
        )}
        <button
          onClick={() =>
            edit({
              ...initial,
              scope: session.projectId ? "project." + session.projectId : initial.scope,
              text: taskBrief(session),
            })
          }
        >
          Draft task summary
        </button>
      </details>
      <h4>New note</h4>
      <div className="desk-row">
        <select
          aria-label="Note scope"
          value={draft.scope}
          onChange={(e) => edit({ ...draft, scope: e.target.value })}
        >
          <option value={initial.scope}>Chat</option>
          {session.projectId && <option value={"project." + session.projectId}>Project</option>}
          <option value="personal">Personal</option>
        </select>
        <select
          aria-label="Category"
          value={draft.topic}
          onChange={(e) => edit({ ...draft, topic: e.target.value })}
        >
          {["Decision", "Architecture", "Convention", "Issue", "Preference"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
      <textarea
        aria-label="Memory note"
        placeholder="Record a decision or preference"
        value={draft.text}
        onChange={(e) => edit({ ...draft, text: e.target.value })}
      />
      <div className="desk-row">
        <button disabled={!draft.text.trim()} onClick={() => insert(draft.text)}>
          Add to draft
        </button>
        <button disabled={!draft.text.trim()} onClick={() => store(draft)}>
          Approve & save
        </button>
        <button onClick={() => edit(initial)}>Clear</button>
      </div>
      {notice && <small role="status">{notice}</small>}
      {suggestions.length > 0 && (
        <details open>
          <summary>Suggested from this chat</summary>
          {suggestions.map((m) => (
            <button
              key={m.id}
              className="chat-result"
              onClick={() => edit({ ...initial, text: m.content, message: m.id })}
            >
              {m.content.slice(0, 120)}
            </button>
          ))}
        </details>
      )}
      <h4>Saved notes · {notes.length}</h4>
      {!notes.length && <small>No saved notes for this chat yet.</small>}
      {notes.map((n) => (
        <article key={n.id} className="desk-card">
          <strong>
            {n.topic} · {n.scope.split(".")[0]}
          </strong>{" "}
          <small>{relativeDate(new Date(n.at).toISOString())}</small>
          <p>{n.text}</p>
          {Date.now() - n.at > 90 * 86400000 && <small>Review this older note.</small>}
          {notes.some(
            (v) =>
              v.id !== n.id &&
              v.topic === n.topic &&
              v.text.toLowerCase().replace(/\b(not|never|always)\s+/g, "") ===
                n.text.toLowerCase().replace(/\b(not|never|always)\s+/g, ""),
          ) && <small>Possible overlap or contradiction</small>}
          {messages.some((m) => m.role === "user" && m.content.includes(n.text)) && (
            <small>Included in a previous prompt</small>
          )}
          <div className="desk-row">
            <button onClick={() => insert("Saved " + n.topic + "\n" + n.text)}>Use</button>
            {n.message && state.sessions.some((s) => s.id === n.session) && (
              <button
                onClick={() => {
                  if (n.session === session.id) jump(n.message!);
                  else {
                    jumpRequests.set(n.session, n.message!);
                    dispatch({ type: "select", id: n.session });
                  }
                }}
              >
                Source
              </button>
            )}
            <button onClick={() => edit(n)}>Edit</button>
            <button onClick={() => store(n, true)}>Forget</button>
          </div>
        </article>
      ))}
      <button onClick={() => insert(handover(session, latestTurnOutcome(session)))}>
        Resume from handover
      </button>
      {latest && notes.length > 1 && (
        <button
          onClick={async () => {
            try {
              const result = await api.discuss(
                session.id,
                {
                  model: session.model,
                  providerId: session.providerId,
                  prompt:
                    "Check these notes for contradictions and outdated assumptions. Cite the relevant notes.\n" +
                    notes.map((n) => n.text).join("\n"),
                },
                AbortSignal.timeout(120000),
              );
              warn(result.text);
            } catch (e) {
              warn(String(e));
            }
          }}
        >
          Check visible notes with {session.model}
        </button>
      )}
    </>
  );
}
