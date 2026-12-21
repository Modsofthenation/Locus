import { useState, useEffect, useRef } from "react";
import { sessionDisplayName, type AgentSession } from "@locus/shared";
import { api } from "@/lib/api";
import { loadDraft, saveDraft, nextAssignment, teammates, type Assignment } from "@/lib/swarmPlan";
import { formatSpend } from "@/lib/swarmMetrics";
import { sessionNeedsYou } from "@/lib/mobileShell";

export function SwarmPlan({
  sessions,
  cost,
  visible,
}: {
  sessions: AgentSession[];
  cost: (s: AgentSession) => number | undefined;
  visible: boolean;
}) {
  const teams = [
    ...new Set(
      sessions
        .filter((s) => s.surface === "swarm" && !s.compare && !s.archived && s.projectId)
        .map((s) => s.projectId!),
    ),
  ];
  const [project, setProject] = useState("");
  const [tasks, setTasks] = useState<Assignment[]>([]);
  const [limit, setLimit] = useState(2);
  const [cap, setCap] = useState(0);
  const [notes, setNotes] = useState("");
  const [running, setRunning] = useState(false);
  const [retry, setRetry] = useState(false);
  const sending = useRef(false);
  const members = teammates(sessions, project);
  useEffect(() => {
    saveDraft(project, { tasks, notes, limit, cap, retry });
  }, [project, tasks, notes, limit, cap, retry]);
  const spend = members.reduce((v, s) => v + (cost(s) ?? 0), 0);
  const blocked = cap > 0 && (spend >= cap || members.some((s) => s.usage && cost(s) == null));
  function patch(id: number, change: Partial<Assignment>) {
    setTasks((old) => old.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }
  useEffect(() => {
    if (!visible) setRunning(false);
    for (const t of tasks) {
      if (t.status !== "working") continue;
      const s = members.find((m) => m.id === t.owner);
      if (!s || s.status === "error" || s.workerInterrupted || s.status === "stopped") {
        const reassign =
          retry &&
          s?.status === "error" &&
          t.tried.length < 2 &&
          members.some((m) => !t.tried.includes(m.id));
        patch(
          t.id,
          reassign
            ? { status: "queued", owner: "", note: "Retry pending" }
            : { status: "blocked", note: "Check failed attempt" },
        );
      } else if (s.status === "idle" && !sessionNeedsYou(s)) {
        const marker = s.messages.findIndex(
          (m) =>
            m.role === "user" && m.content.includes("[Swarm task " + t.id + " · " + t.note + "]"),
        );
        if (marker < 0) continue;
        const following = s.messages.slice(marker + 1);
        const end = following.findIndex((m) => m.role === "user" && !m.hidden);
        const result = following
          .slice(0, end < 0 ? following.length : end)
          .reverse()
          .find(
            (m) => m.role === "assistant" && !m.hidden && !m.toolCalls?.length && m.content.trim(),
          )?.content;
        if (!result && end < 0) continue;
        patch(t.id, {
          status: "review",
          result: result?.slice(0, 2000),
          note: "Verify before releasing dependencies",
        });
      }
    }
    if (!running || !visible || blocked || sending.current) return;
    const next = nextAssignment(
      tasks,
      members.filter((s) => !sessionNeedsYou(s) || s.status === "running"),
      limit,
    );
    if (!next) return;
    const { member, t } = next;
    const tag = crypto.randomUUID();
    sending.current = true;
    patch(t.id, { status: "sending", owner: member.id, tried: [...t.tried, member.id], note: tag });
    const reserved = tasks
      .filter((a) => a.path && ["working", "review", "sending"].includes(a.status))
      .map((a) => a.path);
    const prompt = [
      "[Swarm task " + t.id + " · " + tag + "]",
      t.task,
      t.after ? "Accepted prerequisite: " + tasks.find((a) => a.id === t.after)?.task : "",
      "Team board for reference only. Work only on your assigned task.\n" +
        tasks
          .map(
            (a) =>
              "#" +
              a.id +
              " " +
              (a.id === t.id ? "assigned to you" : a.status) +
              " " +
              a.task +
              (a.path ? " [" + a.path + "]" : ""),
          )
          .join("\n"),
      t.path ? "Your reserved file: " + t.path : "",
      reserved.length ? "Do not edit reserved files: " + reserved.join(", ") : "",
      notes ? "Team findings and decisions: " + notes : "",
      "Report changes, checks and any blockers. Use team_message for requests within this team.",
    ]
      .filter(Boolean)
      .join("\n");
    void api
      .chat(member.id, prompt)
      .then(() => patch(t.id, { status: "working" }))
      .catch(() => {
        patch(t.id, { status: "blocked", note: "Dispatch unconfirmed. Check chat." });
        setRunning(false);
      })
      .finally(() => {
        sending.current = false;
      });
  }, [visible, running, blocked, tasks, members, limit, notes, retry]);
  if (!teams.length && !project)
    return visible ? <p>Create a Swarm team in a project to queue assignments here.</p> : null;
  return (
    <div className="swarm-team" hidden={!visible}>
      <div className="swarm-tools">
        <strong>Team</strong>
        <select
          aria-label="Team"
          disabled={!!tasks.length}
          value={project}
          onChange={(e) => {
            setProject(e.target.value);
            const plan = loadDraft(e.target.value);
            setTasks(plan.tasks);
            setNotes(plan.notes);
            setLimit(plan.limit);
            setCap(plan.cap);
            setRetry(plan.retry);
            setRunning(false);
          }}
        >
          <option value="">Choose a Swarm team</option>
          {teams.map((id) => (
            <option key={id} value={id}>
              {teammates(sessions, id).map(sessionDisplayName).join(", ")}
            </option>
          ))}
        </select>
        {project && (
          <>
            <label>
              Parallel{" "}
              <input
                type="number"
                min="1"
                max="8"
                value={limit}
                onChange={(e) => setLimit(Math.min(8, Math.max(1, Math.floor(+e.target.value))))}
              />
            </label>
            <label>
              Stop dispatch at ${" "}
              <input
                type="number"
                min="0"
                step="0.1"
                value={cap}
                onChange={(e) => setCap(Math.max(0, +e.target.value))}
              />
            </label>
            <label>
              <input type="checkbox" checked={retry} onChange={(e) => setRetry(e.target.checked)} />{" "}
              Retry once with another teammate
            </label>
            <button disabled={!tasks.length} onClick={() => setRunning(!running)}>
              {running ? "Pause dispatch" : "Start dispatch"}
            </button>
          </>
        )}
      </div>
      {project && (
        <p>
          Reselect this team to recover its plan until the app reloads. Leaving this view pauses new
          assignments. File reservations apply within this queue. Team spend {formatSpend(spend)}{" "}
          includes earlier turns. Zero disables the limit.
        </p>
      )}
      {blocked && <strong>Dispatch paused. Team budget reached or usage unpriced.</strong>}
      {project && (
        <>
          <input
            placeholder="Shared findings and decisions for subsequent tasks"
            aria-label="Shared findings"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <form
            className="swarm-tools"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const task = String(data.get("task")).trim();
              if (!task) return;
              setTasks([
                ...tasks,
                {
                  id: (tasks.at(-1)?.id ?? 0) + 1,
                  task,
                  path: String(data.get("path")).trim().replaceAll("\\", "/").replace(/^\.\//, ""),
                  owner: String(data.get("owner")),
                  after: Number(data.get("after")),
                  tried: [],
                  status: "queued",
                },
              ]);
              e.currentTarget.reset();
            }}
          >
            <input required name="task" aria-label="Task" placeholder="Describe the work" />
            <input name="path" aria-label="Reserved file" placeholder="Reserve a file" />
            <select name="owner" aria-label="Assign to">
              <option value="">Auto assign</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {sessionDisplayName(m)}
                </option>
              ))}
            </select>
            <select name="after" aria-label="Depends on">
              <option value="0">No dependency</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  After #{t.id}
                </option>
              ))}
            </select>
            <button>Add task</button>
          </form>
          {tasks.map((t) => (
            <div key={t.id} className="swarm-entry">
              <strong>
                #{t.id} {t.status}
              </strong>
              <span>
                {t.task} {t.path} {t.after ? " · after #" + t.after : ""}{" "}
                {t.status === "blocked" ? t.note : ""}
              </span>
              {members
                .filter((m) => m.id === t.owner)
                .map(sessionDisplayName)
                .join("")}
              {t.result && (
                <details>
                  <summary>Agent report</summary>
                  <p>{t.result}</p>
                </details>
              )}
              {t.status === "review" && (
                <button onClick={() => patch(t.id, { status: "done" })}>Accept</button>
              )}
              {["review", "blocked"].includes(t.status) && (
                <button
                  onClick={() =>
                    patch(t.id, { status: "queued", tried: [], owner: "", result: undefined })
                  }
                >
                  Requeue
                </button>
              )}
            </div>
          ))}
          {!!tasks.length &&
            !running &&
            !tasks.some((t) => ["working", "sending"].includes(t.status)) && (
              <button onClick={() => setTasks([])}>Clear plan</button>
            )}
        </>
      )}
    </div>
  );
}
