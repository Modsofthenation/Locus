import type { AgentSession } from "@locus/shared";
export type Assignment = {
  id: number;
  task: string;
  path: string;
  after: number;
  owner: string;
  tried: string[];
  status: "queued" | "sending" | "working" | "review" | "done" | "blocked";
  note?: string;
  result?: string;
};
export function teammates(sessions: AgentSession[], project: string) {
  return sessions.filter(
    (s) =>
      project &&
      s.projectId === project &&
      s.surface === "swarm" &&
      !s.archived &&
      !s.compare &&
      !s.automationId &&
      s.kind !== "board" &&
      s.kind !== "design",
  );
}
export function nextAssignment(tasks: Assignment[], members: AgentSession[], limit: number) {
  const active = tasks.filter((t) => t.status === "sending" || t.status === "working");
  const occupied = new Set(active.map((t) => t.owner));
  for (const s of members)
    if (s.status === "running" || s.status === "provisioning") occupied.add(s.id);
  if (occupied.size >= limit) return;
  for (const t of tasks) {
    if (
      t.status !== "queued" ||
      (t.after && !tasks.some((a) => a.id === t.after && a.status === "done"))
    )
      continue;
    if (
      t.path &&
      tasks.some((a) => a.path === t.path && ["sending", "working", "review"].includes(a.status))
    )
      continue;
    const member = members.find(
      (s) =>
        s.status === "idle" &&
        !s.needsHuman &&
        !s.workerInterrupted &&
        !occupied.has(s.id) &&
        !t.tried.includes(s.id) &&
        (!t.owner || s.id === t.owner),
    );
    if (member) return { member, t };
  }
}

// Keep drafts in the current renderer across Home navigation. Never resume dispatch on mount.
type Plan = { tasks: Assignment[]; notes: string; limit: number; cap: number; retry: boolean };
const drafts = new Map<string, Plan>();
export function saveDraft(project: string, plan: Plan) {
  if (!project) return;
  if (!plan.tasks.length) {
    drafts.delete(project);
    return;
  }
  drafts.set(project, plan);
}
export function loadDraft(project: string) {
  const plan = drafts.get(project);
  if (!plan) return { tasks: [], notes: "", limit: 2, cap: 0, retry: false };
  return {
    ...plan,
    tasks: plan.tasks.map((t) =>
      t.status === "sending"
        ? { ...t, status: "blocked" as const, note: "Dispatch unconfirmed. Check chat." }
        : t,
    ),
  };
}
