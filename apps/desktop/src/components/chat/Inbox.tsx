import { useState } from "react";
import { type AgentSession } from "@locus/shared";
import { useStore } from "@/state/store";
import { api } from "@/lib/api";
import { askPrompt, askConfirm } from "@/lib/dialog";
import { pref, savePref } from "@/lib/chatWorkspace";
import { dialogue, handover } from "@/lib/conversation";
import { groupsFor, relativeDate } from "@/lib/chatTools";
import { latestTurnOutcome } from "@/lib/turnOutcome";

export function Inbox({
  session,
  close,
  insert,
}: {
  session: AgentSession;
  close: () => void;
  insert: (s: string) => void;
}) {
  const { state, dispatch } = useStore();
  const [q, query] = useState(""),
    [tab, setTab] = useState("All"),
    [selected, pick] = useState<string[]>([]),
    [error, warn] = useState(""),
    [busy, setBusy] = useState(false);
  const [stars, favourite] = useState(() => pref<string[]>("stars", [])),
    [pins, pin] = useState(() => pref<string[]>("pinnedChats", [])),
    [muted, mute] = useState(() => pref<string[]>("muted", []));
  function toggle(key: string, ids: string[], update: (ids: string[]) => void, id: string) {
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [id, ...ids];
    update(next);
    savePref(key, next);
  }
  function visit(id: string) {
    dispatch({ type: "select", id });
    close();
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      warn(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function patch(ids: string[], input: Parameters<typeof api.patchSession>[1]) {
    for (const id of ids) dispatch({ type: "session", session: await api.patchSession(id, input) });
    pick([]);
  }
  async function fresh(temporary: boolean) {
    const created = await api.fork(session.id);
    const next = await api.patchSession(created.id, {
      title: temporary ? "Temporary chat" : "New conversation",
      ...(temporary ? { chatLibrary: { temporary: true } } : {}),
    });
    dispatch({ type: "session", session: next });
    visit(next.id);
  }
  const folders = new Map<string, AgentSession[]>();
  const targets = new Set([""]);
  const all = [...state.sessions].sort(
    (a, b) =>
      Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  for (const s of all) {
    const folder = s.chatLibrary?.folder ?? "";
    if (folder) targets.add(folder);
    const project = state.projects.find((p) => p.id === s.projectId)?.title;
    if (Boolean(s.archived) !== (tab === "Archived")) continue;
    if (
      tab === "Favourites"
        ? !stars.includes(s.id)
        : !["All", "Archived"].includes(tab) && !groupsFor(s, state.unreadIds).includes(tab)
    )
      continue;
    if (
      ![s.title, s.model, project, folder, ...(s.chatLibrary?.tags ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(q.toLowerCase()) &&
      !(q && dialogue(s.messages).some((m) => m.content.toLowerCase().includes(q.toLowerCase())))
    )
      continue;
    const group = pins.includes(s.id)
      ? "Pinned"
      : [project, folder].filter(Boolean).join(" / ") || "Recent";
    const list = folders.get(group) ?? [];
    list.push(s);
    folders.set(group, list);
  }
  return (
    <>
      <div className="desk-row">
        <button disabled={busy} onClick={() => void run(() => fresh(false))}>
          New chat
        </button>
        <button disabled={busy} onClick={() => void run(() => fresh(true))}>
          Temporary chat
        </button>
      </div>
      <small>Temporary chats keep their history here with memory disabled.</small>
      <input
        aria-label="Search conversations"
        placeholder="Search conversations"
        value={q}
        onChange={(e) => query(e.target.value)}
      />
      <div className="desk-row">
        {["All", "Favourites", "Running", "Needs attention", "Unread", "Archived"].map((x) => (
          <button
            key={x}
            aria-pressed={tab === x}
            onClick={() => {
              setTab(x);
              pick([]);
            }}
          >
            {x}
          </button>
        ))}
      </div>
      <h4>{selected.length ? "Move selected chats to" : "Folders"}</h4>
      <div className="desk-row">
        {[...targets].map((folder) => (
          <button
            key={folder}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const id = e.dataTransfer.getData("application/x-locus-chat");
              if (all.some((a) => a.id === id))
                void run(() =>
                  patch(selected.includes(id) ? selected : [id], { chatLibrary: { folder } }),
                );
            }}
            onClick={() => {
              if (selected.length) void run(() => patch(selected, { chatLibrary: { folder } }));
              else query(folder);
            }}
          >
            {folder || "Unfiled"}
          </button>
        ))}
      </div>
      {selected.length > 0 && (
        <div className="desk-row">
          <strong>{selected.length} selected</strong>
          <button
            onClick={() =>
              void run(async () => {
                const folder = await askPrompt({ title: "Move to folder", value: "" });
                if (folder != null) await patch(selected, { chatLibrary: { folder } });
              })
            }
          >
            Move…
          </button>
          <button
            onClick={() =>
              void run(async () => {
                if (
                  tab === "Archived" ||
                  (await askConfirm({
                    title: "Archive selected conversations?",
                    body: "You can restore them in Archived.",
                    confirmLabel: "Archive",
                  }))
                )
                  await patch(selected, { archived: tab !== "Archived" });
              })
            }
          >
            {tab === "Archived" ? "Restore" : "Archive"}
          </button>
          <button onClick={() => pick([])}>Clear</button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!folders.size && <small>No conversations here.</small>}
      {[...folders].map(([group, list]) => (
        <details key={group} open>
          <summary>
            {group} · {list.length}
          </summary>
          {list.map((s) => (
            <article
              className="inbox-item"
              key={s.id}
              draggable
              onDragStart={(e) => e.dataTransfer.setData("application/x-locus-chat", s.id)}
              data-selected={s.id === session.id}
            >
              <div className="desk-row">
                <input
                  type="checkbox"
                  aria-label={"Select " + s.title}
                  checked={selected.includes(s.id)}
                  onChange={(e) =>
                    pick(
                      e.target.checked ? [...selected, s.id] : selected.filter((id) => id !== s.id),
                    )
                  }
                />
                <button
                  disabled={s.archived}
                  className="inbox-title"
                  title={dialogue(s.messages.slice(-5)).at(-1)?.content.slice(0, 300)}
                  onClick={() => visit(s.id)}
                >
                  {s.title}
                </button>
                <button
                  aria-label={"Favourite " + s.title}
                  aria-pressed={stars.includes(s.id)}
                  onClick={() => toggle("stars", stars, favourite, s.id)}
                >
                  {stars.includes(s.id) ? "★" : "☆"}
                </button>
              </div>
              <small title={s.updatedAt}>
                {[...groupsFor(s, state.unreadIds), s.model, relativeDate(s.updatedAt)].join(" · ")}
              </small>
              <div className="desk-row">
                <button onClick={() => toggle("pinnedChats", pins, pin, s.id)}>
                  {pins.includes(s.id) ? "Unpin" : "Pin"}
                </button>
                <button onClick={() => toggle("muted", muted, mute, s.id)}>
                  {muted.includes(s.id) ? "Unmute" : "Mute"}
                </button>
                <button
                  onClick={() =>
                    void run(async () => {
                      const title = await askPrompt({
                        title: "Conversation title",
                        value: s.title,
                      });
                      if (title?.trim()) await patch([s.id], { title: title.trim() });
                    })
                  }
                >
                  Rename
                </button>
                <button
                  onClick={() =>
                    void run(async () => {
                      const full = await api.session(s.id);
                      insert(handover(full, latestTurnOutcome(full)));
                      close();
                    })
                  }
                >
                  Handover
                </button>
              </div>
            </article>
          ))}
        </details>
      ))}
    </>
  );
}
