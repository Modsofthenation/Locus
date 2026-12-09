import type { ExtraToolDef } from "./mcp.js";
import type { SessionKind } from "./session.js";

/**
 * `create_agent`: an agent starts a new, persistent Locus chat of another type
 * (coding agent, Design, Game, Asset, or Review) and is woken when its first
 * turn ends. Not `spawn_agent` (an in-turn helper that returns a summary and
 * leaves no chat) and not `project_spawn` (Project members under a coordinator).
 */
export const CREATE_AGENT_TOOL_NAME = "create_agent";

export const CREATE_AGENT_KINDS = ["agent", "design", "game", "assets", "review"] as const;
export type CreateAgentKind = (typeof CREATE_AGENT_KINDS)[number] & SessionKind;

/** Live children one chat may have running at once. */
export const CREATE_AGENT_MAX_LIVE_CHILDREN = 4;
/** A chat started by create_agent may start one more level, no deeper. */
export const CREATE_AGENT_MAX_DEPTH = 2;

const KIND_ALIASES: Record<string, CreateAgentKind> = {
  agent: "agent",
  coding: "agent",
  code: "agent",
  coder: "agent",
  design: "design",
  designer: "design",
  ui: "design",
  prototype: "design",
  game: "game",
  games: "game",
  asset: "assets",
  assets: "assets",
  sprite: "assets",
  mesh: "assets",
  review: "review",
  reviewer: "review",
};

export function parseCreateAgentKind(value: unknown): CreateAgentKind | undefined {
  if (typeof value !== "string") return undefined;
  return KIND_ALIASES[value.trim().toLowerCase()];
}

export function isCreateAgentToolName(name: string): boolean {
  return name === CREATE_AGENT_TOOL_NAME;
}

export type CreateAgentArgs = {
  kind: CreateAgentKind;
  task: string;
  title?: string;
  provider?: string;
  model?: string;
  /** Wake the calling chat when the child's first turn ends. Default true. */
  notify: boolean;
};

export function parseCreateAgentArgs(
  args: Record<string, unknown>,
): { ok: true; value: CreateAgentArgs } | { ok: false; error: string } {
  const kind = parseCreateAgentKind(args.kind);
  if (!kind) {
    return { ok: false, error: `kind must be one of ${CREATE_AGENT_KINDS.join(", ")}` };
  }
  const task = typeof args.task === "string" ? args.task.trim() : "";
  if (!task) return { ok: false, error: "task is required" };
  const text = (key: string) => {
    const raw = args[key];
    return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
  };
  const title = text("title");
  return {
    ok: true,
    value: {
      kind,
      task,
      title: title ? title.slice(0, 120) : undefined,
      provider: text("provider"),
      model: text("model"),
      notify: args.notify !== false,
    },
  };
}

/** How many parent links separate this chat from a chat a person started. */
export function createAgentDepth(
  sessionId: string,
  sessions: Array<{ id: string; parentSessionId?: string }>,
): number {
  const byId = new Map(sessions.map((row) => [row.id, row]));
  let depth = 0;
  let cursor = byId.get(sessionId);
  const seen = new Set<string>();
  while (cursor?.parentSessionId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    depth += 1;
    cursor = byId.get(cursor.parentSessionId);
  }
  return depth;
}

/** Default title when the caller passes none. */
export function createAgentTitle(kind: CreateAgentKind, task: string, title?: string): string {
  if (title) return title;
  const label =
    kind === "design"
      ? "Design"
      : kind === "game"
        ? "Game"
        : kind === "assets"
          ? "Asset"
          : kind === "review"
            ? "Review"
            : "";
  const clipped = task.length > 48 ? `${task.slice(0, 47)}…` : task;
  return label ? `${label}: ${clipped}` : clipped;
}

/** First prompt for the child: who asked, then the task. */
export function createAgentBrief(parent: { title?: string; id: string }, task: string): string {
  const from = parent.title?.trim() || parent.id;
  return [
    `Started by the agent "${from}". Do the task below, then end your turn with a short summary of what you made and where it is; that summary is sent back to it.`,
    "",
    task,
  ].join("\n");
}

export const CREATE_AGENT_TOOL: ExtraToolDef = {
  name: CREATE_AGENT_TOOL_NAME,
  description:
    "Start a new, separate Locus chat of another type and hand it a task: a Design canvas (UI prototype), a Game, an Asset (sprite/mesh), a Review, or another coding agent. Use when the operator asks you to create, start, or hand work to such an agent (e.g. 'make a design agent for the settings page'). Returns its id immediately; it runs on its own, the operator can open it, and you are woken with its summary when its first turn ends. Not spawn_agent (a throwaway helper inside this turn). On Host, read its files afterwards with host_sessions.",
  parameters: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: [...CREATE_AGENT_KINDS],
        description:
          "agent (coding agent; on Host it gets its own git worktree of this checkout), design, game, assets, or review.",
      },
      task: {
        type: "string",
        description:
          "Self-contained brief for the new agent. It does not see this chat, so include the goal, constraints, and any paths or style notes it needs.",
      },
      title: { type: "string", description: "Optional chat title." },
      provider: {
        type: "string",
        description:
          "Optional configured provider (id, name, or kind). Omit to use this chat's provider.",
      },
      model: {
        type: "string",
        description: "Optional model id. Omit to use this chat's model.",
      },
      notify: {
        type: "boolean",
        description:
          "Wake this chat with the child's summary when its first turn ends. Default true.",
      },
    },
    required: ["kind", "task"],
  },
};
