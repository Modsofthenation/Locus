import { useState } from "react";
import { type AgentSession } from "@locus/shared";
import { useStore } from "@/state/store";
import { api } from "@/lib/api";
import { dialogue } from "@/lib/conversation";
import { askConfirm, askPrompt } from "@/lib/dialog";
import { pref, savePref } from "@/lib/chatWorkspace";
import { validateAssignment, assignByRole, type Work, type Board } from "@/lib/chatPlan";

export function TeamPlan({
  session,
  insert,
}: {
  session: AgentSession;
  insert: (s: string) => void;
}) {
  const { state, dispatch } = useStore();
  const agents = state.sessions.filter((a) => !a.archived);
  const key = "board." + session.id;
  const empty: Board = { tasks: [], budget: 0, parallel: 2 };
  function initial() {
    try {
      const saved = JSON.parse(session.chatLibrary?.teamPlan ?? "null") as Board | null;
      return saved ?? empty;
    } catch {
      return empty;
    }
  }
  const [board, set] = useState(() => pref(key, initial())),
    [busy, lock] = useState(false),
    [error, warn] = useState(""),
    [presets, save] = useState(() => pref<{ name: string; board: Board }[]>("teamPresets", []));
  const tasks = board.tasks;
  function change(part: Partial<Board>) {
    const next = { ...board, ...part };
    set(next);
    if (!savePref(key, next)) warn("Board is in memory only.");
  }
  function update(id: string, part: Partial<Work>) {
    change({ tasks: tasks.map((t) => (t.id === id ? { ...t, ...part } : t)) });
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    lock(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }
  function add(title: string, depends: string[] = []) {
    return {
      id: crypto.randomUUID(),
      title,
      owner: assignByRole(title, agents),
      state: "Ready" as const,
      depends,
      limit: 0,
      paths: "",
      report: "",
    };
  }
  async function assign(task: Work) {
    const owner = agents.find((a) => a.id === task.owner)!;
    const issue = validateAssignment(task, board, agents);
    if (issue) throw Error(issue);
    const prompt = [
      task.title,
      task.paths && "Planned files · " + task.paths,
      ...tasks
        .filter((t) => task.depends.includes(t.id))
        .map((t) => "Verified handover · " + t.title + "\n" + t.report),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (
      !(await askConfirm({
        title: "Send to " + owner.title + "?",
        body:
          prompt +
          (task.limit
            ? "\nThis sets the agent’s per-turn spending limit to $" +
              task.limit +
              " until changed."
            : ""),
        confirmLabel: "Approve and send",
      }))
    )
      return;
    const fresh = await api.session(owner.id);
    if (fresh.status === "running" || fresh.status === "provisioning")
      throw Error("Agent started another task.");
    if (task.limit > 0) {
      if (fresh.maxUsd && fresh.maxUsd < task.limit)
        throw Error("Choose a limit within the agent’s existing cap.");
      dispatch({
        type: "session",
        session: await api.patchSession(owner.id, { maxUsd: task.limit }),
      });
    }
    await api.chat(owner.id, prompt);
    update(task.id, { state: "Assigned" });
  }
  return (
    <fieldset disabled={busy} className="plan-board">
      <div className="desk-row">
        <button onClick={() => change({ tasks: [...tasks, add("")] })}>Add task</button>
        <button
          onClick={() => {
            const a = add("Implement the change"),
              b = add("Review the implementation", [a.id]),
              c = add("Test the reviewed changes", [b.id]);
            change({ tasks: [...tasks, a, b, c] });
          }}
        >
          Implementation → Review → Tests
        </button>
      </div>
      <div className="desk-row">
        <label>
          Parallel tasks{" "}
          <input
            type="number"
            min={1}
            max={8}
            value={board.parallel}
            onChange={(e) =>
              change({ parallel: Math.max(1, Math.min(8, Math.floor(+e.target.value))) })
            }
          />
        </label>
        <label>
          Budget (USD){" "}
          <input
            type="number"
            step=".1"
            min="0"
            value={board.budget}
            onChange={(e) => change({ budget: +e.target.value })}
          />
        </label>
      </div>
      <small>
        A budget of zero keeps existing limits. Each assignment reserves its turn limit. Actual
        charges may differ. Conflict checks use declared paths.
      </small>
      <div className="desk-row">
        <button
          onClick={() =>
            void run(async () => {
              const name = await askPrompt({ title: "Preset name", value: "" });
              if (!name?.trim()) return;
              const next = [
                {
                  name,
                  board: {
                    ...board,
                    tasks: tasks.map((t) => ({ ...t, state: "Ready" as const, report: "" })),
                  },
                },
                ...presets.filter((p) => p.name !== name),
              ];
              save(next);
              savePref("teamPresets", next);
            })
          }
        >
          Save preset
        </button>
        {presets.map((p) => (
          <button
            key={p.name}
            disabled={tasks.some((t) => t.state === "Assigned")}
            onClick={async () => {
              if (
                !tasks.length ||
                (await askConfirm({
                  title: "Replace this board?",
                  body: p.name,
                  confirmLabel: "Load",
                }))
              )
                change(p.board);
            }}
          >
            Load {p.name}
          </button>
        ))}
        <button
          onClick={() =>
            void run(async () => {
              const updated = await api.patchSession(session.id, {
                chatLibrary: { teamPlan: JSON.stringify(board) },
              });
              dispatch({ type: "session", session: updated });
              warn("Shared with this session.");
            })
          }
        >
          Share board
        </button>
        {session.chatLibrary?.teamPlan && (
          <button onClick={() => change(initial())}>Load shared</button>
        )}
      </div>
      {error && <p role="status">{error}</p>}
      <h4>Assign a new task</h4>
      <small>Choose an agent below or drag a ready task onto its name.</small>
      <div className="desk-row">
        {agents.slice(0, 12).map((a) => (
          <button
            key={a.id}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const id = e.dataTransfer.getData("application/x-locus-task");
              if (tasks.some((t) => t.id === id && t.state === "Ready"))
                update(id, { owner: a.id });
            }}
            onClick={() => change({ tasks: [...tasks, { ...add(""), owner: a.id }] })}
          >
            + {a.title}
          </button>
        ))}
      </div>
      <h4>Tasks · {tasks.length}</h4>
      {tasks.map((t, i) => {
        const agent = agents.find((a) => a.id === t.owner);
        const issue = validateAssignment(t, board, agents);
        return (
          <article
            key={t.id}
            className="desk-card"
            draggable={t.state === "Ready"}
            onDragStart={(e) => e.dataTransfer.setData("application/x-locus-task", t.id)}
          >
            <strong>
              {t.depends.map((id) => "#" + (tasks.findIndex((x) => x.id === id) + 1) + " → ")}#
              {i + 1} · {t.state} · {agent?.status}
            </strong>
            <fieldset disabled={t.state !== "Ready"}>
              <textarea
                aria-label={"Task " + (i + 1)}
                value={t.title}
                onChange={(e) => update(t.id, { title: e.target.value })}
              />
              <div className="desk-row">
                <select
                  aria-label="Assign agent"
                  value={t.owner}
                  onChange={(e) => update(t.id, { owner: e.target.value })}
                >
                  <option value="">Choose agent</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
                </select>
                <button onClick={() => update(t.id, { owner: assignByRole(t.title, agents) })}>
                  Match role
                </button>
              </div>
              <input
                aria-label="File paths"
                placeholder="Paths separated by commas"
                value={t.paths}
                onChange={(e) => update(t.id, { paths: e.target.value })}
              />
              <label>
                Turn USD{" "}
                <input
                  type="number"
                  min="0"
                  step=".1"
                  value={t.limit}
                  onChange={(e) => update(t.id, { limit: +e.target.value })}
                />
              </label>
              {tasks.slice(0, i).map((a) => (
                <label key={a.id}>
                  <input
                    type="checkbox"
                    checked={t.depends.includes(a.id)}
                    onChange={(e) =>
                      update(t.id, {
                        depends: e.target.checked
                          ? [...t.depends, a.id]
                          : t.depends.filter((x) => x !== a.id),
                      })
                    }
                  />
                  After {a.title}
                </label>
              ))}
            </fieldset>
            {t.state === "Ready" ? (
              <>
                <small>{issue}</small>
                <div className="desk-row">
                  <button disabled={!!issue} onClick={() => void run(() => assign(t))}>
                    Approve assignment
                  </button>
                  <button
                    disabled={tasks.some((a) => a.depends.includes(t.id))}
                    onClick={() => change({ tasks: tasks.filter((x) => x !== t) })}
                  >
                    Remove
                  </button>
                </div>
              </>
            ) : (
              <>
                <textarea
                  aria-label="Handover report"
                  value={t.report}
                  disabled={t.state === "Verified"}
                  onChange={(e) => update(t.id, { report: e.target.value })}
                />
                {t.state === "Assigned" && (
                  <div className="desk-row">
                    <button
                      onClick={() =>
                        void run(async () => {
                          const latest = await api.session(t.owner);
                          update(t.id, {
                            report:
                              dialogue(latest.messages)
                                .filter((m) => m.role === "assistant")
                                .at(-1)?.content ?? "",
                          });
                        })
                      }
                    >
                      Load latest reply
                    </button>
                    <button
                      disabled={!t.report.trim() || agent?.status === "running"}
                      onClick={() => update(t.id, { state: "Verified" })}
                    >
                      Mark verified
                    </button>
                    <button onClick={() => update(t.id, { state: "Ready" })}>Reopen task</button>
                  </div>
                )}
              </>
            )}
          </article>
        );
      })}
      {tasks.length > 0 && (
        <button
          onClick={() =>
            insert(
              "Summarise implementation, verification evidence and remaining risks.\n" +
                tasks.map((t) => t.title + " · " + t.state + "\n" + t.report).join("\n\n"),
            )
          }
        >
          Draft combined report
        </button>
      )}
    </fieldset>
  );
}
