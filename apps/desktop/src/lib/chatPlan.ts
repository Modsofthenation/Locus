import { type AgentSession, sessionRuntime } from "@locus/shared";
export type Work = {
  id: string;
  title: string;
  owner: string;
  paths: string;
  depends: string[];
  state: "Ready" | "Assigned" | "Verified";
  limit: number;
  report: string;
};
export type Board = { tasks: Work[]; parallel: number; budget: number };
export function validateAssignment(task: Work, board: Board, agents: AgentSession[]) {
  const owner = agents.find((a) => a.id === task.owner);
  if (!owner || !task.title.trim()) return "Select an agent and describe the task.";
  if (owner.status === "running" || owner.status === "provisioning") return "This agent is busy.";
  if (task.depends.some((id) => !board.tasks.some((t) => t.id === id && t.state === "Verified")))
    return "Verify prerequisite tasks first.";
  const active = board.tasks.filter((t) => t.state === "Assigned");
  if (active.length >= board.parallel)
    return "Concurrency limit reached. Verify an assignment before continuing.";
  if (active.some((t) => t.owner === task.owner))
    return "This agent already has an open assignment.";
  if (task.limit < 0 || board.budget < 0 || !Number.isFinite(task.limit + board.budget))
    return "Enter valid spending limits.";
  if (
    board.budget &&
    (task.limit <= 0 ||
      board.tasks.filter((t) => t.state !== "Ready").reduce((n, t) => n + t.limit, 0) + task.limit >
        board.budget)
  )
    return "Assign a positive turn limit within the remaining team allocation.";
  const normalized = (paths: string) =>
    paths
      .split(",")
      .map((p) =>
        p.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "").toLowerCase(),
      )
      .filter(Boolean);
  for (const other of active) {
    const agent = agents.find((a) => a.id === other.owner);
    if (!agent) continue;
    const same =
      (owner.hostDir && owner.hostDir === agent.hostDir) ||
      (sessionRuntime(agent) === "host" &&
        sessionRuntime(owner) === "host" &&
        !owner.worktree &&
        !agent.worktree);
    if (
      same &&
      normalized(other.paths).some((p) =>
        normalized(task.paths).some(
          (q) => q === p || q.startsWith(p + "/") || p.startsWith(q + "/"),
        ),
      )
    )
      return "Overlapping paths with " + agent.title + ". Wait or use separate worktrees.";
  }
  return "";
}
export function assignByRole(title: string, agents: AgentSession[]) {
  const words = title.toLowerCase().match(/[a-z]{3,}/g) ?? [];
  const score = (a: AgentSession) =>
    words.filter((w) => [a.title, a.role, a.instructions].join(" ").toLowerCase().includes(w))
      .length;
  return (
    agents
      .filter((a) => a.status === "idle" || a.status === "draft")
      .sort((a, b) => score(b) - score(a))[0]?.id ?? ""
  );
}
