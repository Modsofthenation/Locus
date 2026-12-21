import { useState } from "react";
import {
  type AgentSession,
  isHiddenChatMessage,
  operatorVisibleText,
  sessionRuntime,
} from "@locus/shared";
import { api } from "@/lib/api";
import { useStore } from "@/state/store";
import { Modal } from "../layout/Modal";
import { plainText } from "@/lib/chatTools";
import { dialogue } from "@/lib/conversation";
import { jumpRequests, outline } from "@/lib/chatWorkspace";
import { HighlightQuery } from "@/lib/queryMark";

function latestVisible(messages: AgentSession["messages"]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i];
    if (item && !isHiddenChatMessage(item)) return item;
  }
}

export function ChatLibrary({
  session,
  close,
  jump,
  insert,
}: {
  session: AgentSession;
  close: () => void;
  jump: (id: string) => void;
  insert: (s: string) => void;
}) {
  const { state, dispatch } = useStore();
  const [tab, setTab] = useState("Outline");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [title, setTitle] = useState(session.title);
  const [folder, setFolder] = useState(session.chatLibrary?.folder ?? "");
  const [tags, setTags] = useState(session.chatLibrary?.tags?.join(", ") ?? "");
  const [other, setOther] = useState("");
  const [diff, setDiff] = useState<string>();
  const [loading, setLoading] = useState(false);
  const rows = outline(session.messages).filter((r) => !filter || filter === r.label);
  const sessions = state.sessions.filter((s) => !s.archived);
  const selected = sessions.find((s) => s.id === other);
  const q = query.trim().toLowerCase();
  const hits =
    tab === "All chats"
      ? sessions.flatMap((s) => {
          const meta = [
            s.title,
            state.config?.providers.find((p) => p.id === s.providerId)?.name ?? s.providerId,
            s.model,
            s.chatLibrary?.folder,
            s.chatLibrary?.tags?.join(" "),
            state.projects.find((p) => p.id === s.projectId)?.title,
          ]
            .filter(Boolean)
            .join(" · ");
          if (filter && !meta.toLowerCase().includes(filter.toLowerCase())) return [];
          const m =
            q || date
              ? s.messages.find(
                  (m) =>
                    !isHiddenChatMessage(m) &&
                    (!date || new Date(m.createdAt).toLocaleDateString("sv-SE") === date) &&
                    operatorVisibleText(m.role, m.content).toLowerCase().includes(q),
                )
              : undefined;
          if (!m && (date || !meta.toLowerCase().includes(q))) return [];
          const preview = m ?? latestVisible(s.messages);
          const text = preview ? operatorVisibleText(preview.role, preview.content) : "";
          const pos = Math.max(0, text.toLowerCase().indexOf(q) - 40);
          const snippet = text.slice(pos, pos + 180);
          const display = q ? snippet : plainText(snippet) || snippet;
          return [
            { s, meta, m, text: (pos ? "…" : "") + display + (text.length > pos + 180 ? "…" : "") },
          ];
        })
      : [];
  function visit(s: AgentSession, id?: string) {
    if (s.id === session.id) {
      if (id) jump(id);
    } else {
      if (id) jumpRequests.set(s.id, id);
      dispatch({ type: "select", id: s.id });
    }
    close();
  }
  async function act(action: () => Promise<void>) {
    setLoading(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not complete action.");
    } finally {
      setLoading(false);
    }
  }
  function lineage(s: AgentSession) {
    const result = new Set([s.id]);
    while (s.branchedFrom) {
      const parent = s.branchedFrom.sessionId;
      if (result.has(parent)) break;
      result.add(parent);
      const next = sessions.find((x) => x.id === parent);
      if (!next) break;
      s = next;
    }
    return [...result];
  }
  const root = lineage(session).at(-1);
  const family = sessions.filter((s) => lineage(s).at(-1) === root);
  const runtime = (s: AgentSession) =>
    s.worktree
      ? "Git worktree"
      : sessionRuntime(s) === "host"
        ? s.hostDir
          ? "Host · " + s.hostDir
          : "Host workspace"
        : sessionRuntime(s);
  const latest = (s: AgentSession) =>
    dialogue(s.messages)
      .filter((m) => m.role === "assistant")
      .at(-1)?.content;
  return (
    <Modal portal titleId="library-title" className="chat-studio" onClose={close}>
      <h2 id="library-title">Conversations</h2>
      <div className="chat-row">
        {["Outline", "All chats", "Branches", "Organise"].map((t) => (
          <button
            className="btn small"
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              setTab(t);
              setFilter("");
              setError("");
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="chat-studio-body" key={tab}>
        {tab === "Outline" && (
          <>
            <div className="chat-row">
              {["", "Prompt", "Failure", "Approval"].map((t) => (
                <button
                  key={t}
                  className="btn small ghost"
                  aria-pressed={filter === t}
                  onClick={() => setFilter(t)}
                >
                  {t || "All"}
                </button>
              ))}
            </div>
            {rows.length === 0 && (
              <p role="status">
                {filter
                  ? "No matching entries in this chat."
                  : "Prompts and tool issues appear here."}
              </p>
            )}
            {rows.map((r) => (
              <button className="chat-result" key={r.id} onClick={() => visit(session, r.id)}>
                <strong>{r.label}</strong> {r.text.slice(0, 180)}
              </button>
            ))}
          </>
        )}
        {tab === "All chats" && (
          <>
            <input
              aria-label="Search all chats"
              placeholder="Search messages or titles"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="chat-row">
              <input
                placeholder="Project, model, agent, folder or tag"
                aria-label="Filter conversations"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <input
                type="date"
                aria-label="Message date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <p className="hint" role="status">
              {hits.length === 0
                ? "No chats found"
                : hits.length === 1
                  ? "1 chat"
                  : hits.length + " chats"}{" "}
              · Searches loaded history. Open a chat for complete tool output.
            </p>
            {(query || date || filter) && (
              <button
                className="btn small"
                onClick={() => {
                  setQuery("");
                  setDate("");
                  setFilter("");
                }}
              >
                Clear filters
              </button>
            )}
            {hits.map(({ s, meta, m, text }) => (
              <button key={s.id} className="chat-result" onClick={() => visit(s, m?.id)}>
                <strong>
                  <HighlightQuery query={q} text={meta} />
                </strong>
                <br />
                <HighlightQuery query={q} text={text} />
              </button>
            ))}
          </>
        )}
        {tab === "Organise" && (
          <>
            <label>
              Title
              <input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <button
              className="btn small"
              onClick={() =>
                setTitle(
                  dialogue(session.messages)
                    .find((m) => m.role === "user")
                    ?.content.split("\n")[0]
                    ?.slice(0, 80) || session.title,
                )
              }
            >
              Use first prompt
            </button>
            <label>
              Folder
              <input value={folder} onChange={(e) => setFolder(e.target.value)} />
            </label>
            <label>
              Tags, separated by commas
              <input value={tags} onChange={(e) => setTags(e.target.value)} />
            </label>
            <button
              disabled={!title.trim() || loading}
              className="btn primary"
              onClick={() =>
                void act(async () => {
                  dispatch({
                    type: "session",
                    session: await api.patchSession(session.id, {
                      title,
                      chatLibrary: { folder, tags: tags.split(",") },
                    }),
                  });
                  close();
                })
              }
            >
              Save details
            </button>
          </>
        )}
        {tab === "Branches" && (
          <>
            {family
              .sort((a, b) => lineage(a).length - lineage(b).length)
              .map((s) => {
                const parent = sessions.find((x) => x.id === s.branchedFrom?.sessionId);
                return (
                  <div
                    key={s.id}
                    className="branch-node"
                    style={{ marginLeft: Math.min(6, lineage(s).length - 1) * 14 }}
                  >
                    <strong>
                      {s.title}
                      {s.id === session.id ? " · current" : ""}
                    </strong>
                    <div className="hint">
                      {s.model} · {runtime(s)}
                    </div>
                    <div className="chat-row">
                      {parent && (
                        <button
                          className="btn small"
                          onClick={() => visit(parent, s.branchedFrom?.messageId)}
                        >
                          From {parent.title}
                        </button>
                      )}
                      {s.id !== session.id && (
                        <>
                          <button className="btn small" onClick={() => visit(s)}>
                            Open
                          </button>
                          <button
                            disabled={loading}
                            className="btn small"
                            onClick={() =>
                              void act(async () => {
                                const full = await api.session(s.id);
                                dispatch({ type: "session", session: full });
                                setOther(s.id);
                                setDiff(undefined);
                              })
                            }
                          >
                            Compare
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            {family.length === 1 && <p>Use the ••• menu on a message to branch from it.</p>}
            {selected && (
              <>
                <div className="chat-columns">
                  {[session, selected].map((s) => (
                    <div key={s.id}>
                      <strong>{s.title}</strong>
                      <pre>{latest(s) || "No answer yet"}</pre>
                    </div>
                  ))}
                </div>
                {selected.hostDir && selected.hostDir === session.hostDir && (
                  <p>These chats share a Host folder.</p>
                )}
                <div className="chat-row">
                  <button
                    className="btn"
                    disabled={loading}
                    onClick={() =>
                      void act(async () => {
                        const patches = await Promise.all(
                          [session, selected].map(
                            async (s) =>
                              s.title +
                              "\n" +
                              ((await api.workspaceGitHunks(s.id)).items
                                .map((h) => h.patch)
                                .join("\n") || "No tracked changes"),
                          ),
                        );
                        setDiff(patches.join("\n\n"));
                      })
                    }
                  >
                    Compare working changes
                  </button>
                  <button
                    className="btn"
                    disabled={!latest(selected)}
                    onClick={() => {
                      insert(selected.title + "\n" + latest(selected));
                      close();
                    }}
                  >
                    Bring answer into chat
                  </button>
                </div>
                {diff && <pre>{diff}</pre>}
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="modal-actions">
        <button className="btn" onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}
