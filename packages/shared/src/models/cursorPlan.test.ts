import { describe, expect, it } from "vitest";
import { askUserItems } from "./askUser.js";
import {
  applyCursorTodos,
  askUserArgsFromCursorAskQuestion,
  cursorTodosFromUpdate,
  isCursorUpdateTodosTool,
  cursorSwitchedToPlan,
  isCursorAskQuestionTool,
  isCursorCreatePlanTool,
  isHiddenCursorPlanTool,
  messageProposesCursorPlan,
  planFromCursorCreatePlan,
  planFromCursorToolCalls,
  shouldFinishCursorPlanTurn,
} from "./cursorPlan.js";

const ubuntuTodos = [
  {
    id: "iso-builder",
    content:
      "Rewrite scripts/build-iso.sh: debootstrap resolute + casper + xorriso in ubuntu:26.04 Docker",
    status: "TODO_STATUS_PENDING",
  },
  {
    id: "apt-packages",
    content:
      "Convert packages.add, locusos-desktop.packages, and reign.default.json to Ubuntu 26.04 names",
    status: "TODO_STATUS_PENDING",
  },
  {
    id: "identity-overlay",
    content: "os-release ID_LIKE=ubuntu, sudo group, host-family detect, identity/README docs",
    status: "TODO_STATUS_PENDING",
  },
  {
    id: "installer-host",
    content: "locus-install debootstrap+grub; install.sh/install-desktop.sh/locus-os apt",
    status: "TODO_STATUS_PENDING",
  },
  {
    id: "verify-rebuild",
    content: "Update verify-install fixtures and rebuild/boot the Ubuntu live ISO",
    status: "TODO_STATUS_PENDING",
  },
];

describe("Cursor plan protocol", () => {
  it("folds createPlan todos into a proposed plan card", () => {
    const plan = planFromCursorCreatePlan(
      {
        name: "Ubuntu 26.04 ISO",
        overview: "Retarget the live ISO from Arch to Ubuntu 26.04.1",
        plan: "# Ubuntu 26.04.1 live ISO\n\nFiles:\n- scripts/build-iso.sh\nRisks:\n- Docker guests stay Arch",
        todos: ubuntuTodos,
      },
      "msg-1",
    );
    expect(plan?.phase).toBe("proposed");
    expect(plan?.messageId).toBe("msg-1");
    expect(plan?.items.map((item) => item.text)).toEqual(ubuntuTodos.map((row) => row.content));
    expect(plan?.items.every((item) => item.status === "pending")).toBe(true);
    expect(plan?.files).toEqual(["scripts/build-iso.sh"]);
    expect(plan?.risks).toEqual(["Docker guests stay Arch"]);
  });

  it("falls back to numbered plan markdown when todos are missing", () => {
    const plan = planFromCursorCreatePlan({
      plan: "1. Rewrite the ISO builder\n2. Convert package lists\n3. Rebuild and boot",
    });
    expect(plan?.items.map((item) => item.text)).toEqual([
      "Rewrite the ISO builder",
      "Convert package lists",
      "Rebuild and boot",
    ]);
  });

  it("maps askQuestion options onto ask_user items", () => {
    const args = askUserArgsFromCursorAskQuestion({
      title: "Ubuntu 26.04.1 base — scope",
      questions: [
        {
          id: "ubuntu_scope",
          prompt: "What should become Ubuntu in this change?",
          options: [
            { id: "iso_host", label: "ISO + host installer/desktop only (recommended)." },
            { id: "everything", label: "Everything, including Docker guests." },
          ],
          allowMultiple: false,
        },
      ],
    });
    expect(args.question).toBe("Ubuntu 26.04.1 base — scope");
    expect(askUserItems(args)).toEqual([
      {
        id: "ubuntu_scope",
        question: "What should become Ubuntu in this change?",
        choices: [
          "ISO + host installer/desktop only (recommended).",
          "Everything, including Docker guests.",
        ],
        allowFreeText: false,
      },
    ]);
  });

  it("recognizes protocol names and when a turn proposed a plan", () => {
    expect(isCursorCreatePlanTool("CreatePlan")).toBe(true);
    expect(isCursorAskQuestionTool("ask_question")).toBe(true);
    expect(isHiddenCursorPlanTool("switchMode")).toBe(true);
    expect(isHiddenCursorPlanTool("ask_user")).toBe(false);
    expect(cursorSwitchedToPlan({ targetModeId: "plan" })).toBe(true);
    expect(
      messageProposesCursorPlan({
        toolCalls: [{ name: "switchMode", arguments: { targetModeId: "plan" } }],
      }),
    ).toBe(true);
    expect(shouldFinishCursorPlanTurn(false, { toolCalls: [{ name: "createPlan" }] })).toBe(true);
    expect(shouldFinishCursorPlanTurn(false, { toolCalls: [{ name: "file_read" }] })).toBe(false);
    expect(shouldFinishCursorPlanTurn(true, undefined)).toBe(true);
    expect(
      planFromCursorToolCalls([
        { name: "createPlan", arguments: { todos: ["Clone the repo", "Open a PR"] } },
      ])?.items.map((item) => item.text),
    ).toEqual(["Clone the repo", "Open a PR"]);
  });
});

describe("Cursor updateTodos", () => {
  const created = () =>
    planFromCursorCreatePlan({
      todos: [
        { id: "tunnel-module", content: "Add siq_impl/tunnel.py", status: "TODO_STATUS_PENDING" },
        {
          id: "stack-stop",
          content: "Stop and restore env from _stop_stack so a downed stack is not left advertised",
          status: "TODO_STATUS_PENDING",
        },
      ],
    })!;

  it("keeps Cursor todo ids on createPlan steps", () => {
    expect(created().items.map((item) => item.sourceId)).toEqual(["tunnel-module", "stack-stop"]);
  });

  it("recognizes the todo tool", () => {
    expect(isCursorUpdateTodosTool("updateTodos")).toBe(true);
    expect(isCursorUpdateTodosTool("todo_write")).toBe(true);
    expect(isCursorUpdateTodosTool("createPlan")).toBe(false);
  });

  it("prefers the full list echoed in the result over merge arguments", () => {
    const args = {
      merge: true,
      todos: [{ id: "stack-stop", status: "TODO_STATUS_COMPLETED" }],
    };
    expect(cursorTodosFromUpdate(args)).toEqual({
      full: false,
      todos: [{ id: "stack-stop", status: "done" }],
    });
    const result = JSON.stringify({
      todos: [
        { id: "tunnel-module", content: "Add siq_impl/tunnel.py", status: "TODO_STATUS_COMPLETED" },
      ],
    });
    expect(cursorTodosFromUpdate(args, result)).toEqual({
      full: true,
      todos: [{ id: "tunnel-module", text: "Add siq_impl/tunnel.py", status: "done" }],
    });
    expect(cursorTodosFromUpdate({}, "not json")).toBeUndefined();
  });

  it("marks plan steps done by id even when Cursor rewords them", () => {
    const plan = created();
    const next = applyCursorTodos(
      { plan },
      {
        full: false,
        todos: [
          {
            id: "stack-stop",
            text: "Stop and restore env from _stop_stack",
            status: "done",
          },
          { id: "tunnel-module", status: "running" },
        ],
      },
    );
    expect(next?.plan?.items.map((item) => [item.text, item.status])).toEqual([
      ["Add siq_impl/tunnel.py", "running"],
      ["Stop and restore env from _stop_stack so a downed stack is not left advertised", "done"],
    ]);
    expect(next?.taskList?.map((task) => task.status)).toEqual(["in_progress", "done"]);
  });

  it("matches plan steps by text when ids are missing", () => {
    const plan = { items: [{ id: "p1", text: "Run the tests", status: "pending" as const }] };
    const next = applyCursorTodos(
      { plan },
      { full: true, todos: [{ text: "run the tests.", status: "done" }] },
    );
    expect(next?.plan?.items[0]).toMatchObject({ status: "done" });
  });

  it("leaves an unrelated plan alone and tracks the todos as tasks", () => {
    const plan = created();
    const next = applyCursorTodos(
      { plan, taskList: [{ id: "t1", text: "Old row", status: "pending" }] },
      { full: true, todos: [{ id: "other", text: "Something else", status: "running" }] },
    );
    expect(next?.plan).toBeUndefined();
    expect(next?.taskList).toEqual([
      { id: "other", text: "Something else", status: "in_progress" },
    ]);
  });

  it("merges id-only updates into a task list without a plan", () => {
    const next = applyCursorTodos(
      { taskList: [{ id: "a", text: "First", status: "pending" }] },
      {
        full: false,
        todos: [
          { id: "a", status: "done" },
          { id: "b", text: "Second" },
        ],
      },
    );
    expect(next?.taskList).toEqual([
      { id: "a", text: "First", status: "done" },
      { id: "b", text: "Second", status: "pending" },
    ]);
  });
});
