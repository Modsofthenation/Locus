import { ASK_USER_MAX_QUESTIONS } from "./askUser.js";
import {
  MAX_PLAN_ITEMS,
  nextPlanId,
  normalizeStepText,
  parsePlanFilesAndRisks,
  planFromAssistant,
  type PlanItem,
  type PlanStepStatus,
  type SessionPlan,
} from "./plan.js";
import { taskListFromPlan, type TaskItem, type TaskItemStatus } from "./workingState.js";

export const CURSOR_CREATE_PLAN_TOOL = "createPlan";
export const CURSOR_SWITCH_MODE_TOOL = "switchMode";

function foldToolName(name: string): string {
  return name.trim().replace(/[_-]/g, "").toLowerCase();
}

export function isCursorCreatePlanTool(name: string): boolean {
  return foldToolName(name) === "createplan";
}

export function isCursorAskQuestionTool(name: string): boolean {
  return foldToolName(name) === "askquestion";
}

export function isCursorSwitchModeTool(name: string): boolean {
  return foldToolName(name) === "switchmode";
}

/** createPlan / switchMode land on the plan card, not as tool chips. */
export function isHiddenCursorPlanTool(name: string): boolean {
  return isCursorCreatePlanTool(name) || isCursorSwitchModeTool(name);
}

export function cursorSwitchedToPlan(args: Record<string, unknown> | undefined): boolean {
  const mode = String(
    args?.targetModeId ?? args?.target_mode_id ?? args?.toModeId ?? args?.mode ?? "",
  )
    .trim()
    .toLowerCase();
  return mode === "plan";
}

export function messageProposesCursorPlan(
  message?: {
    toolCalls?: ReadonlyArray<{ name: string; arguments?: Record<string, unknown> }>;
  } | null,
): boolean {
  const calls = message?.toolCalls ?? [];
  if (calls.some((call) => isCursorCreatePlanTool(call.name))) return true;
  return calls.some(
    (call) => isCursorSwitchModeTool(call.name) && cursorSwitchedToPlan(call.arguments),
  );
}

export function shouldFinishCursorPlanTurn(
  planTurn: boolean,
  message?: {
    toolCalls?: ReadonlyArray<{ name: string; arguments?: Record<string, unknown> }>;
  } | null,
): boolean {
  return planTurn || messageProposesCursorPlan(message);
}

export function planFromCursorCreatePlan(
  args: Record<string, unknown> | undefined,
  messageId?: string,
): SessionPlan | undefined {
  if (!args) return undefined;
  const items: PlanItem[] = [];
  const todos = Array.isArray(args.todos) ? args.todos : [];
  for (const raw of todos) {
    if (items.length >= MAX_PLAN_ITEMS) break;
    const todo = cursorTodoItem(raw);
    if (!todo) continue;
    items.push({
      id: `p${items.length + 1}`,
      text: todo.text,
      status: todo.status,
      ...(todo.id ? { sourceId: todo.id } : {}),
    });
  }
  const planText =
    (typeof args.plan === "string" && args.plan) ||
    (typeof args.overview === "string" && args.overview) ||
    "";
  const { files, risks } = parsePlanFilesAndRisks(planText);
  if (!items.length && planText) {
    const parsed = planFromAssistant(planText, messageId);
    if (parsed) {
      return {
        ...parsed,
        messageId,
        phase: "proposed",
        ...(files.length ? { files } : {}),
        ...(risks.length ? { risks } : {}),
      };
    }
  }
  if (!items.length && !files.length && !risks.length) return undefined;
  return {
    messageId,
    phase: "proposed",
    items,
    ...(files.length ? { files } : {}),
    ...(risks.length ? { risks } : {}),
  };
}

export function planFromCursorToolCalls(
  calls: ReadonlyArray<{ name: string; arguments?: Record<string, unknown> }> | undefined,
  messageId?: string,
): SessionPlan | undefined {
  if (!calls?.length) return undefined;
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const call = calls[i]!;
    if (!isCursorCreatePlanTool(call.name)) continue;
    const plan = planFromCursorCreatePlan(call.arguments, messageId);
    if (plan) return plan;
  }
  return undefined;
}

export function askUserArgsFromCursorAskQuestion(
  args: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const title =
    (typeof args?.title === "string" && args.title.trim()) ||
    (typeof args?.question === "string" && args.question.trim()) ||
    "";
  const listed = Array.isArray(args?.questions) ? args.questions : [];
  const questions = listed
    .slice(0, ASK_USER_MAX_QUESTIONS)
    .map((row) => cursorAskQuestionItem(row))
    .filter((row) => row.question);
  if (questions.length) {
    return {
      question: title || questions[0]!.question,
      questions,
    };
  }
  if (title) return { question: title };
  return args ?? {};
}

function cursorTodoItem(
  raw: unknown,
): { id?: string; text: string; status: PlanStepStatus } | undefined {
  const todo = cursorTodoUpdate(raw);
  if (!todo?.text) return undefined;
  return {
    ...(todo.id ? { id: todo.id } : {}),
    text: todo.text,
    status: todo.status ?? "pending",
  };
}

/** One row of a Cursor todo list. A merge update may carry only id and status. */
export interface CursorTodo {
  id?: string;
  text?: string;
  status?: PlanStepStatus;
}

function cursorTodoUpdate(raw: unknown): CursorTodo | undefined {
  if (typeof raw === "string") {
    const text = raw.trim();
    return text ? { text: text.slice(0, 400), status: "pending" } : undefined;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const text = [row.content, row.text, row.title, row.task].find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  const id = typeof row.id === "string" && row.id.trim() ? row.id.trim().slice(0, 120) : undefined;
  if (!text && !id) return undefined;
  return {
    ...(id ? { id } : {}),
    ...(text ? { text: text.trim().slice(0, 400) } : {}),
    ...(row.status != null ? { status: cursorTodoStatus(row.status) } : {}),
  };
}

/** Cursor's own todo tool (`updateTodos`; `todo_write` in some builds). */
export function isCursorUpdateTodosTool(name: string): boolean {
  const folded = foldToolName(name);
  return folded === "updatetodos" || folded === "todowrite";
}

function todoRows(value: unknown): CursorTodo[] | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const todos = (parsed as { todos?: unknown }).todos;
  if (!Array.isArray(todos)) return undefined;
  return todos.map((row) => cursorTodoUpdate(row)).filter((row): row is CursorTodo => Boolean(row));
}

/**
 * Read a completed `updateTodos` call. The result echoes the whole merged list, so prefer it;
 * otherwise use the arguments, which with `merge: true` hold only the rows that changed.
 */
export function cursorTodosFromUpdate(
  args: Record<string, unknown> | undefined,
  result?: string,
): { todos: CursorTodo[]; full: boolean } | undefined {
  const fromResult = todoRows(result);
  if (fromResult?.length) return { todos: fromResult, full: true };
  const fromArgs = todoRows(args);
  if (!fromArgs?.length) return undefined;
  return { todos: fromArgs, full: args?.merge !== true };
}

function taskStatusFromPlan(status: PlanStepStatus | undefined): TaskItemStatus {
  if (status === "done") return "done";
  if (status === "skipped") return "cancelled";
  if (status === "running") return "in_progress";
  return "pending";
}

function findTodoMatch<T extends { text: string }>(
  rows: T[],
  todo: CursorTodo,
  idOf: (row: T) => string | undefined,
): T | undefined {
  if (todo.id) {
    const byId = rows.find((row) => idOf(row) === todo.id);
    if (byId) return byId;
  }
  if (!todo.text) return undefined;
  const key = normalizeStepText(todo.text);
  return key ? rows.find((row) => normalizeStepText(row.text) === key) : undefined;
}

/**
 * Fold a Cursor todo update into the session's plan card and task list. Steps are matched by
 * Cursor's todo id first (createPlan keeps it as `sourceId`), then by text, because Cursor may
 * reword a todo when it updates it. The plan is only touched when an update names one of its
 * steps, so todos from later, unrelated work do not land on an old plan card.
 */
export function applyCursorTodos(
  state: { plan?: SessionPlan; taskList?: TaskItem[] },
  update: { todos: CursorTodo[]; full: boolean },
): { plan?: SessionPlan; taskList?: TaskItem[] } | undefined {
  if (!update.todos.length) return undefined;
  const planItems = state.plan?.items ?? [];
  const touchesPlan = update.todos.some((todo) =>
    findTodoMatch(planItems, todo, (item) => item.sourceId),
  );
  if (state.plan && touchesPlan) {
    const items = planItems.map((item) => ({ ...item }));
    for (const todo of update.todos) {
      const match = findTodoMatch(items, todo, (item) => item.sourceId);
      if (match) {
        if (todo.status) match.status = todo.status;
        if (todo.id && !match.sourceId) match.sourceId = todo.id;
        continue;
      }
      if (!todo.text || items.length >= MAX_PLAN_ITEMS) continue;
      items.push({
        id: nextPlanId(items),
        text: todo.text,
        status: todo.status ?? "pending",
        ...(todo.id ? { sourceId: todo.id } : {}),
      });
    }
    const plan = { ...state.plan, items };
    return { plan, taskList: taskListFromPlan(plan) };
  }
  const tasks = update.full ? [] : (state.taskList ?? []).map((task) => ({ ...task }));
  for (const todo of update.todos) {
    const match = findTodoMatch(tasks, todo, (task) => task.id);
    if (match) {
      if (todo.status) match.status = taskStatusFromPlan(todo.status);
      continue;
    }
    if (!todo.text || tasks.length >= 40) continue;
    const id =
      todo.id && !tasks.some((task) => task.id === todo.id) ? todo.id : `t${tasks.length + 1}`;
    tasks.push({ id, text: todo.text, status: taskStatusFromPlan(todo.status) });
  }
  return { taskList: tasks };
}

function cursorTodoStatus(value: unknown): PlanStepStatus {
  const raw = String(value ?? "").toUpperCase();
  if (raw.includes("CANCEL") || raw.includes("SKIP")) return "skipped";
  if (raw.includes("COMPLETE") || raw.includes("DONE")) return "done";
  if (raw.includes("PROGRESS") || raw.includes("RUNNING")) return "running";
  return "pending";
}

function cursorAskQuestionItem(raw: unknown): {
  id?: string;
  question: string;
  choices: string[];
  allowFreeText: boolean;
} {
  if (typeof raw === "string") {
    return { question: raw.trim(), choices: [], allowFreeText: true };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { question: "", choices: [], allowFreeText: true };
  }
  const row = raw as Record<string, unknown>;
  const question =
    (typeof row.prompt === "string" && row.prompt.trim()) ||
    (typeof row.question === "string" && row.question.trim()) ||
    "";
  const id = typeof row.id === "string" && row.id.trim() ? row.id.trim().slice(0, 32) : undefined;
  const options = Array.isArray(row.options)
    ? row.options
    : Array.isArray(row.choices)
      ? row.choices
      : [];
  const choices: string[] = [];
  for (const option of options) {
    if (typeof option === "string" && option.trim()) {
      choices.push(option.trim());
      continue;
    }
    if (!option || typeof option !== "object" || Array.isArray(option)) continue;
    const label = (option as { label?: unknown }).label;
    if (typeof label === "string" && label.trim()) choices.push(label.trim());
  }
  return {
    ...(id ? { id } : {}),
    question,
    choices: choices.slice(0, 8),
    allowFreeText: row.allowMultiple === true || choices.length === 0,
  };
}
