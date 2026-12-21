import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolCall } from "@locus/shared";
import { ToolActivity } from "./ChatToolActivity";
import { api } from "@/lib/api";

vi.mock("@/lib/api", () => ({
  api: {
    resolveApproval: vi.fn(async () => ({ id: "s1" })),
    revealWorkspace: vi.fn(async () => ({ path: "/tmp" })),
  },
}));

vi.mock("@/lib/dialog", () => ({
  askPrompt: vi.fn(async () => "use the staging db"),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ToolActivity slack_post draft", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    vi.clearAllMocks();
  });

  it("lets the operator edit a slack_post draft and Send from chat", async () => {
    const call: ToolCall = {
      id: "t-post",
      name: "slack_post",
      arguments: { text: "looking now", channel: "C_ENG" },
      approval: "needed",
      startedAt: "2020-01-01T00:00:00.000Z",
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={[call]} tools={[]} />);
    });

    const field = host.querySelector("[data-testid='slack-draft-text']") as HTMLTextAreaElement;
    expect(field?.value).toBe("looking now");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(field, "ship the patch");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host!
        .querySelector("[data-testid='slack-draft-send']")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.resolveApproval).toHaveBeenCalledWith("s1", "t-post", "approved", "ship the patch");
  });

  it("lets the operator edit a brain briefing and Approve before it posts", async () => {
    const call: ToolCall = {
      id: "t-brief",
      name: "brain_brief",
      arguments: {
        issue: "ENG-12",
        target: "jira",
        body: "Brain briefing for ENG-12\n\nOwning service\nbilling",
      },
      approval: "needed",
      startedAt: "2020-01-01T00:00:00.000Z",
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={[call]} tools={[]} />);
    });
    const field = host.querySelector("[data-testid='brain-brief-text']") as HTMLTextAreaElement;
    expect(field?.value).toMatch(/billing/);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(field, "billing owns charges");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host!
        .querySelector("[data-testid='brain-brief-approve']")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.resolveApproval).toHaveBeenCalledWith(
      "s1",
      "t-brief",
      "approved",
      "billing owns charges",
    );
  });

  async function renderCall(call: ToolCall) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={[call]} tools={[]} />);
    });
  }

  async function clickButton(label: string) {
    const button = [...host!.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === label,
    );
    expect(button, `button ${label}`).toBeTruthy();
    await act(async () => {
      button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("offers skip and test-after on a git_push approval and shows the agent's reason", async () => {
    await renderCall({
      id: "t-push",
      name: "git_push",
      arguments: { skipTests: true, skipTestsReason: "push without running the tests" },
      approval: "needed",
      startedAt: "2020-01-01T00:00:00.000Z",
    });
    expect(host!.querySelector("[data-testid='approval-skip-request']")?.textContent).toMatch(
      /push without running the tests/,
    );
    await clickButton("Approve, skip tests");
    expect(api.resolveApproval).toHaveBeenCalledWith(
      "s1",
      "t-push",
      "approved",
      "test-gate:skip",
      undefined,
    );
  });

  it("denies with a note and answers to A/D keys on the focused card", async () => {
    await renderCall({
      id: "c-note",
      name: "exec",
      arguments: { command: "rm -rf build" },
      approval: "needed",
      startedAt: "2020-01-01T00:00:00.000Z",
    });
    expect(host!.querySelector(".approval-keys")?.textContent).toMatch(/A approve/);
    await clickButton("Deny with note…");
    expect(api.resolveApproval).toHaveBeenCalledWith(
      "s1",
      "c-note",
      "denied",
      "use the staging db",
      undefined,
    );
  });

  it("approves from the keyboard when the approval card is focused", async () => {
    await renderCall({
      id: "c-key",
      name: "exec",
      arguments: { command: "ls" },
      approval: "needed",
      startedAt: "2020-01-01T00:00:00.000Z",
    });
    const card = host!.querySelector("[data-testid='approval-card']") as HTMLElement;
    card.focus();
    await act(async () => {
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
      await Promise.resolve();
    });
    expect(api.resolveApproval).toHaveBeenCalledWith(
      "s1",
      "c-key",
      "approved",
      undefined,
      undefined,
    );
  });

  it("keeps a plain Approve for tools that are not publishes", async () => {
    await renderCall({
      id: "t-exec",
      name: "exec",
      arguments: { command: "rm build" },
      approval: "needed",
      startedAt: "2020-01-01T00:00:00.000Z",
    });
    expect(host!.textContent).not.toContain("skip tests");
    await clickButton("Approve");
    expect(api.resolveApproval).toHaveBeenCalledWith(
      "s1",
      "t-exec",
      "approved",
      undefined,
      undefined,
    );
  });

  it("shows the test gate countdown and sends the operator's choice", async () => {
    await renderCall({
      id: "t-gate",
      name: "test_gate_choice",
      arguments: {
        tool: "git_push",
        command: "npm run test",
        lastDurationMs: 45 * 60_000,
        deadline: new Date(Date.now() + 90_000).toISOString(),
      },
      approval: "needed",
      startedAt: "2020-01-01T00:00:00.000Z",
    });
    const prompt = host!.querySelector("[data-testid='test-gate-prompt']");
    expect(prompt?.textContent).toMatch(/last run took ~45 min/);
    expect(prompt?.textContent).toMatch(/run automatically in 1:(29|30)/);
    await clickButton("Push now, test after");
    expect(api.resolveApproval).toHaveBeenCalledWith("s1", "t-gate", "approved", "test-gate:defer");
  });

  function edit(id: string, dir = "src"): ToolCall {
    const path = `/home/demo/.locus/docker-workspaces/session/${dir}/app.ts`;
    return {
      id,
      name: "apply_patch",
      arguments: { path, patch: `*** Add File: ${path}\n+change${id}` },
      startedAt: "2020-01-01T00:00:00Z",
      finishedAt: "2020-01-01T00:00:01Z",
    };
  }

  it("groups edits by full path and lets the reader inspect each patch in order", async () => {
    const calls = [edit("1"), edit("2", "tests"), edit("3")];
    const container = document.createElement("div");
    host = container;
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={calls} tools={[]} />);
    });
    expect(container.querySelector(".tool-activity-label")?.textContent).toBe(
      "3 edits across 2 files",
    );
    expect([...container.querySelectorAll(".patch-path-dir")].map((el) => el.textContent)).toEqual([
      "src",
      "tests",
    ]);
    expect(container.querySelector(".patch-stats")?.textContent).toBe("+2");
    await act(async () => container.querySelector<HTMLButtonElement>(".patch-path-open")!.click());
    expect(api.revealWorkspace).toHaveBeenCalledWith("s1", calls[0]!.arguments.path);
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".patch-file-toggle")!.click(),
    );
    expect(container.querySelector(".patch-hunk-wrap")?.textContent).toContain("change1");
    const picker = container.querySelector("select")!;
    await act(async () => {
      picker.value = "1";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector(".patch-hunk-wrap")?.textContent).toContain("change3");
  });

  it("keeps failed and pending patches outside successful edit runs", async () => {
    const calls: ToolCall[] = [
      edit("1"),
      edit("2"),
      { ...edit("3"), error: "failed" },
      edit("4"),
      { ...edit("5"), finishedAt: undefined, approval: "needed" },
      edit("6"),
    ];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={calls} tools={[]} />);
    });
    expect(host.querySelectorAll(".edit-run")).toHaveLength(1);
    expect(host.querySelectorAll(".tool-activity")).toHaveLength(5);
    expect(host.querySelector('.tool-activity[data-state="failed"]')).toBeTruthy();
    expect(host.querySelector('.tool-activity[data-state="approval"][open]')).toBeTruthy();
  });

  it("renders ADD/edit cards next to the matching activity row", async () => {
    const patchA = [
      "--- /dev/null",
      "+++ /workspace/src/a.ts",
      "@@ -0,0 +1 @@",
      "+export const a = 1;",
    ].join("\n");
    const patchB = [
      "--- /dev/null",
      "+++ /workspace/src/b.ts",
      "@@ -0,0 +1 @@",
      "+export const b = 2;",
    ].join("\n");
    const calls: ToolCall[] = [
      {
        id: "c-read",
        name: "file_read",
        arguments: { path: "/workspace/src/a.ts" },
        result: "ok",
        startedAt: "2020-01-01T00:00:00.000Z",
        finishedAt: "2020-01-01T00:00:00.000Z",
      },
      {
        id: "c-edit-a",
        name: "apply_patch",
        arguments: { patch: patchA },
        result: "updated src/a.ts",
        startedAt: "2020-01-01T00:00:01.000Z",
        finishedAt: "2020-01-01T00:00:01.000Z",
      },
      {
        id: "c-run",
        name: "exec",
        arguments: { command: "node probe.mjs" },
        result: "ok\n(exit 0)",
        startedAt: "2020-01-01T00:00:02.000Z",
        finishedAt: "2020-01-01T00:00:02.000Z",
      },
      {
        id: "c-edit-b",
        name: "apply_patch",
        arguments: { patch: patchB },
        result: "updated src/b.ts",
        startedAt: "2020-01-01T00:00:03.000Z",
        finishedAt: "2020-01-01T00:00:03.000Z",
      },
    ];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={calls} tools={[]} />);
    });

    const rows = [
      ...host.querySelectorAll("[data-testid='tool-activity'], [data-testid='patch-card']"),
    ];
    expect(rows.map((el) => el.getAttribute("data-testid"))).toEqual([
      "tool-activity",
      "tool-activity",
      "patch-card",
      "tool-activity",
      "tool-activity",
      "patch-card",
    ]);
    expect(rows[1]?.textContent).toMatch(/Edited/);
    expect(rows[2]?.querySelector(".patch-path-name")?.textContent).toBe("a.ts");
    expect(rows[4]?.textContent).toMatch(/Edited/);
    expect(rows[5]?.querySelector(".patch-path-name")?.textContent).toBe("b.ts");
  });

  it("groups mixed inspect tools into one summary that expands to each call", async () => {
    const calls: ToolCall[] = [
      {
        id: "c-read",
        name: "file_read",
        arguments: { path: "/workspace/src/a.ts" },
        result: "ok",
        startedAt: "2020-01-01T00:00:00.000Z",
        finishedAt: "2020-01-01T00:00:00.000Z",
      },
      {
        id: "c-grep",
        name: "grep",
        arguments: { pattern: "TODO" },
        result: "hit",
        startedAt: "2020-01-01T00:00:01.000Z",
        finishedAt: "2020-01-01T00:00:01.000Z",
      },
      {
        id: "c-mcp",
        name: "mcp_call",
        arguments: { tool: "jira_get" },
        result: "{}",
        startedAt: "2020-01-01T00:00:02.000Z",
        finishedAt: "2020-01-01T00:00:02.000Z",
      },
      {
        id: "c-run",
        name: "exec",
        arguments: { command: "npm test" },
        result: "ok\n(exit 0)",
        startedAt: "2020-01-01T00:00:03.000Z",
        finishedAt: "2020-01-01T00:00:03.000Z",
      },
    ];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={calls} tools={[]} />);
    });

    const activity = host.querySelector("[data-testid='tool-activity']") as HTMLDetailsElement;
    expect(activity).toBeTruthy();
    expect(host.querySelectorAll("[data-testid='tool-activity']").length).toBe(1);
    expect(activity.querySelector(".tool-activity-label")?.textContent).toBe(
      "Explored 1 file, 1 search, 1 tool, ran 1 command",
    );
    expect(activity.hasAttribute("open")).toBe(false);
    expect(host.querySelectorAll(".tool-chip").length).toBe(4);

    await act(async () => {
      activity.querySelector("summary")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(activity.open).toBe(true);
    const chips = [...host.querySelectorAll(".tool-chip summary")].map((el) => el.textContent);
    expect(chips[0]).toMatch(/file_read/);
    expect(chips[1]).toMatch(/grep/);
    expect(chips[2]).toMatch(/mcp/);
    expect(chips[3]).toMatch(/exec · npm test/);
  });

  it("does not mark a collapsed exploration Failed when only one call failed", async () => {
    const calls: ToolCall[] = [
      {
        id: "c-read",
        name: "file_read",
        arguments: { path: "/workspace/src/a.ts" },
        result: "ok",
        startedAt: "2020-01-01T00:00:00.000Z",
        finishedAt: "2020-01-01T00:00:00.000Z",
      },
      {
        id: "c-grep",
        name: "grep",
        arguments: { pattern: "TODO" },
        result: "hit",
        startedAt: "2020-01-01T00:00:01.000Z",
        finishedAt: "2020-01-01T00:00:01.000Z",
      },
      {
        id: "c-mcp",
        name: "mcp_call",
        arguments: { tool: "jira_get" },
        error: "Jira unreachable",
        startedAt: "2020-01-01T00:00:02.000Z",
        finishedAt: "2020-01-01T00:00:02.000Z",
      },
      {
        id: "c-run",
        name: "exec",
        arguments: { command: "npm test" },
        result: "ok\n(exit 0)",
        startedAt: "2020-01-01T00:00:03.000Z",
        finishedAt: "2020-01-01T00:00:03.000Z",
      },
    ];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={calls} tools={[]} />);
    });

    const activity = host.querySelector("[data-testid='tool-activity']") as HTMLDetailsElement;
    expect(activity.querySelector(".tool-activity-label")?.textContent).toBe(
      "Explored 1 file, 1 search, 1 tool, ran 1 command",
    );
    expect(activity.querySelector(".tool-activity-status")).toBeNull();
    expect(activity.querySelector("summary")?.textContent).not.toMatch(/failed/i);

    const failedChip = [...host.querySelectorAll(".tool-chip summary")].find((el) =>
      el.textContent?.includes("mcp"),
    );
    expect(failedChip?.textContent).toMatch(/failed/);
  });

  it("still shows Failed when every folded call failed", async () => {
    const calls: ToolCall[] = [
      {
        id: "c-read-a",
        name: "file_read",
        arguments: { path: "/workspace/src/a.ts" },
        error: "missing",
        startedAt: "2020-01-01T00:00:00.000Z",
        finishedAt: "2020-01-01T00:00:00.000Z",
      },
      {
        id: "c-read-b",
        name: "file_read",
        arguments: { path: "/workspace/src/b.ts" },
        error: "missing",
        startedAt: "2020-01-01T00:00:01.000Z",
        finishedAt: "2020-01-01T00:00:01.000Z",
      },
    ];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={calls} tools={[]} />);
    });

    const activity = host.querySelector("[data-testid='tool-activity']") as HTMLDetailsElement;
    expect(activity.querySelector(".tool-activity-label")?.textContent).toBe("Read a.ts, b.ts");
    expect(activity.querySelector(".tool-activity-status")?.textContent).toBe("failed");
  });

  it("keeps an opened group open when another call joins it", async () => {
    const read = (id: string, path: string): ToolCall => ({
      id,
      name: "file_read",
      arguments: { path },
      result: "ok",
      startedAt: "2020-01-01T00:00:00.000Z",
      finishedAt: "2020-01-01T00:00:00.000Z",
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const first = [read("r1", "/workspace/a.ts"), read("r2", "/workspace/b.ts")];
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={first} tools={[]} />);
    });
    const activity = host.querySelector("[data-testid='tool-activity']") as HTMLDetailsElement;
    activity.open = true;
    await act(async () => {
      root!.render(
        <ToolActivity
          sessionId="s1"
          calls={[...first, read("r3", "/workspace/c.ts")]}
          tools={[]}
        />,
      );
    });
    expect(host.querySelector("[data-testid='tool-activity']")).toBe(activity);
    expect(activity.open).toBe(true);
    expect(host.querySelectorAll(".tool-chip").length).toBe(3);
  });

  it("shows live elapsed time for a running call and the duration once done", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2020-01-01T00:00:05.000Z"));
    try {
      const running: ToolCall = {
        id: "x1",
        name: "exec",
        arguments: { command: "npm test" },
        startedAt: "2020-01-01T00:00:00.000Z",
      };
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(<ToolActivity sessionId="s1" calls={[running]} tools={[]} />);
      });
      const time = () => host!.querySelector("[data-testid='tool-chip-time']")?.textContent;
      expect(time()).toBe(" · 5s");
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(time()).toBe(" · 7s");
      await act(async () => {
        root!.render(
          <ToolActivity
            sessionId="s1"
            calls={[{ ...running, result: "ok", finishedAt: "2020-01-01T00:01:04.000Z" }]}
            tools={[]}
          />,
        );
      });
      expect(time()).toBe(" · 1m 4s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("mounts output only when a chip is open and caps very long output", async () => {
    const long = "x".repeat(25_000);
    const calls: ToolCall[] = [
      {
        id: "big",
        name: "exec",
        arguments: { command: "cat big.log" },
        result: long,
        startedAt: "2020-01-01T00:00:00.000Z",
        finishedAt: "2020-01-01T00:00:00.000Z",
      },
    ];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ToolActivity sessionId="s1" calls={calls} tools={[]} />);
    });
    expect(host.querySelector(".tool-chip pre")).toBeNull();
    await act(async () => {
      (host!.querySelector(".tool-chip summary") as HTMLElement).click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.querySelector(".tool-chip pre")?.textContent?.length).toBe(20_000);
    const showAll = [...host.querySelectorAll(".tool-chip button")].find((btn) =>
      btn.textContent?.startsWith("Show all"),
    ) as HTMLButtonElement;
    expect(showAll.textContent).toMatch(/5\D?000 more/);
    await act(async () => {
      showAll.click();
    });
    expect(host.querySelector(".tool-chip pre")?.textContent?.length).toBe(25_000);
  });
});

describe("ToolActivity images", () => {
  it("shows images a tool returned under its chip, even while the group is closed", async () => {
    const call: ToolCall = {
      id: "toolu_1",
      name: "file_read",
      arguments: { path: "/tmp/siq-shots/db.png" },
      result: '[{"type":"image","source":{"data":"[image/png 182 KB, shown in chat]"}}]',
      images: [{ name: "tool-toolu_1-0.png", mime: "image/png" }],
      startedAt: "2020-01-01T00:00:00.000Z",
      finishedAt: "2020-01-01T00:00:01.000Z",
    };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<ToolActivity sessionId="s1" calls={[call]} tools={[]} />);
    });
    const img = host.querySelector("[data-testid='tool-images'] img") as HTMLImageElement;
    expect(img?.getAttribute("src")).toBe("/api/sessions/s1/screenshots/tool-toolu_1-0.png");
    await act(async () => {
      img.closest("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(host.querySelector("[data-testid='media-lightbox']")).not.toBeNull();
    act(() => root.unmount());
    host.remove();
  });
});

it("opens separate Kiro assignments while leaving unattributed commands in the parent", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const onOpen = vi.fn();
  const calls: ToolCall[] = ["A", "B"].map((id) => ({
    id,
    name: "general-task-execution",
    startedAt: new Date().toISOString(),
    arguments: {
      prompt: "Check " + id,
      explanation: "Review " + id,
      contextFiles: [{ path: "brief.md" }],
    },
  }));
  calls.push({
    id: "cmd",
    name: "exec",
    arguments: { command: "pwd" },
    startedAt: new Date().toISOString(),
  });
  try {
    act(() =>
      root.render(
        <ToolActivity
          sessionId="s"
          replyId="r"
          active
          calls={calls}
          tools={[]}
          onOpenSubagent={onOpen}
        />,
      ),
    );
    const cards = host.querySelectorAll<HTMLButtonElement>(".subagent-card");
    expect(cards).toHaveLength(2);
    expect(cards[1]!.textContent).toContain("Review B");
    expect(host.querySelector(".tool-activity")).toBeTruthy();
    act(() => cards[1]!.click());
    const agent = onOpen.mock.calls[0]![0];
    expect(agent).toMatchObject({ id: "B", status: "running" });
    expect(agent.messages[0].content).toContain("Check B");
    expect(agent.messages[0].content).toContain("brief.md");
    expect(JSON.stringify(agent.messages)).not.toContain("pwd");
  } finally {
    act(() => root.unmount());
  }
});

it("shows quiet periods without declaring failure and resets on a linked command", () => {
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const startedAt = new Date().toISOString();
  const call: ToolCall = {
    id: "a",
    name: "context-gatherer",
    arguments: { prompt: "review" },
    startedAt,
  };
  const render = (calls: ToolCall[]) =>
    act(() =>
      root.render(
        <ToolActivity
          sessionId="s"
          replyId="r"
          active
          calls={calls}
          tools={[]}
          onOpenSubagent={vi.fn()}
        />,
      ),
    );
  try {
    render([call]);
    act(() => {
      vi.advanceTimersByTime(61000);
    });
    expect(host.textContent).toContain("Quiet");
    act(() => {
      vi.advanceTimersByTime(240000);
    });
    expect(host.textContent).toContain("Possibly stalled");
    render([
      call,
      {
        id: "cmd",
        name: "exec",
        parentToolCallId: "a",
        arguments: { command: "pwd" },
        startedAt: new Date().toISOString(),
      },
    ]);
    expect(host.textContent).toContain("Running");
    expect(host.querySelector(".tool-activity")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});
