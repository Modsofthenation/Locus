import { chatSubagent } from "@/lib/chatSubagents";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { clusterChatThread, type AgentSession, type ChatMessage } from "@locus/shared";
import { ChatThread, rowToolCalls, turnStartMs } from "./ChatThread";
import { Store, initialState } from "@/state/store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = {
  id: "s1",
  title: "Fix login",
  os: "ubuntu" as const,
  templateId: "ubuntu-24.04",
  providerId: "p1",
  model: "gpt-4.1",
  status: "idle" as const,
  vmId: "v1",
  messages: [],
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
} as AgentSession;

const noop = () => undefined;

function withStore(node: ReactNode) {
  return (
    <Store.Provider value={{ state: initialState, dispatch: () => undefined }}>
      {node}
    </Store.Provider>
  );
}

function Shell(props: {
  hostChat?: boolean;
  docker?: boolean;
  swarmMode?: boolean;
  messages?: ChatMessage[];
  viewing?: ReturnType<typeof chatSubagent>;
  turning?: boolean;
  workingOnBlank?: string;
  onRetryLast?: () => void;
  onSwitchModel?: () => void;
  onOpenSettings?: (tab: string) => void;
}) {
  const threadRef = useRef<HTMLDivElement>(null);
  const messages = props.messages ?? [];
  return withStore(
    <ChatThread
      threadRef={threadRef}
      onScroll={noop}
      followLatest
      session={{ ...session, messages }}
      clusters={clusterChatThread(messages)}
      messages={messages}
      viewing={props.viewing ?? null}
      swarmMode={Boolean(props.swarmMode)}
      thoughtTraces={false}
      hideLifecycleIds={new Set()}
      findHits={[]}
      turnDiffs={new Map()}
      waitingGuest={false}
      waitingStartNote={false}
      showTailWorking={false}
      workingLabel="Thinking"
      thinkingSnippet=""
      turning={Boolean(props.turning)}
      workingOnBlank={props.workingOnBlank}
      lastUserId={[...messages].reverse().find((row) => row.role === "user")?.id}
      teamMembers={[]}
      hostChat={Boolean(props.hostChat)}
      docker={Boolean(props.docker)}
      onOpenPath={noop}
      onOpenSubagent={noop}
      onEditLast={noop}
      onRetryLast={props.onRetryLast ?? noop}
      onSwitchModel={props.onSwitchModel}
      onOpenSettings={props.onOpenSettings}
      onCopyText={noop}
      onRemoveSubscription={noop}
    />,
  );
}

describe("ChatThread", () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("renders linked tool activity and a clear missing-summary notice inside a Kiro card", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const startedAt = "2026-12-14T01:00:00Z";
    const call = {
      id: "a",
      name: "context-gatherer",
      arguments: { prompt: "Find affected files" },
      startedAt,
      finishedAt: startedAt,
    };
    const agent = chatSubagent(call, "reply", false, undefined, undefined, [
      call,
      {
        id: "cmd",
        parentToolCallId: "a",
        name: "exec",
        arguments: { command: "pwd" },
        result: "/workspace/example",
        startedAt,
        finishedAt: startedAt,
      },
    ]);
    act(() => root.render(<Shell messages={agent.messages} viewing={agent} />));
    expect(host.textContent).toContain("Find affected files");
    expect(host.querySelector(".tool-activity")).toBeTruthy();
    expect(host.textContent).toContain("without a summary");
  });

  it("shows the host empty hint", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(<Shell hostChat />);
    });
    expect(host.querySelector(".chat-empty-hint")?.textContent).toContain(
      "read and edit files on this machine",
    );
  });

  it("shows the container empty hint", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(<Shell docker />);
    });
    expect(host.querySelector(".chat-empty-hint")?.textContent).toContain("runs in a container");
  });

  it("renders markdown blocks without empty rows between them and the label on its own line", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../index.css"),
      "utf8",
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <Shell
          docker
          messages={[
            {
              id: "a1",
              role: "assistant",
              content: "First paragraph.\n\n## Plan\n\n- one\n- two\n\nLast line.",
              createdAt: "2020-01-01T00:00:00.000Z",
            },
          ]}
        />,
      );
    });
    const bubble = host.querySelector(".msg.assistant .bubble") as HTMLElement;
    expect(bubble.classList.contains("md-bubble")).toBe(true);
    // Block boundaries are plain newline text nodes; they must not paint as rows.
    expect(css).toMatch(/\.msg \.bubble\.md-bubble \{\s*white-space:\s*normal;/);
    expect(css).toMatch(/\.msg \.bubble\.md-bubble \.md-plain \{\s*white-space:\s*pre-wrap;/);
    const who = host.querySelector(".msg.assistant .who") as HTMLElement;
    expect(who.nextElementSibling).toBe(bubble);
    expect(css).toMatch(/\.msg \.who \{[\s\S]*?width:\s*100%;[\s\S]*?min-height:\s*24px;/);
  });

  it("labels only the first row in a run of the same speaker", () => {
    const at = "2020-01-01T00:00:00.000Z";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <Shell
          docker
          messages={[
            { id: "u1", role: "user", content: "fix the test", createdAt: at },
            { id: "a1", role: "assistant", content: "Reading sum.js", createdAt: at },
            { id: "a2", role: "assistant", content: "", createdAt: at },
            { id: "a3", role: "assistant", content: "Fixed the bound.", createdAt: at },
            { id: "u2", role: "user", content: "thanks", createdAt: at },
            { id: "a4", role: "assistant", content: "Anytime.", createdAt: at },
          ]}
        />,
      );
    });
    const label = (id: string) =>
      host.querySelector(`[data-msg-id='${id}'] .who:not(.who-continued)`)?.textContent ?? null;
    expect(label("u1")).toMatch(/^You/);
    expect(label("a1")).toMatch(/^Agent/);
    // A blank row in between does not restart the run.
    expect(label("a3")).toBeNull();
    expect(host.querySelector("[data-msg-id='a3']")?.classList.contains("continued")).toBe(true);
    // Copy stays reachable on the continued row.
    expect(host.querySelector("[data-msg-id='a3'] .who-continued .msg-actions")).toBeTruthy();
    // A user message breaks the run, so the next reply is labelled again.
    expect(label("u2")).toMatch(/^You/);
    expect(label("a4")).toMatch(/^Agent/);
  });

  it("renders a streaming reply as finished blocks plus a live tail", () => {
    const at = "2020-01-01T00:00:00.000Z";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const user: ChatMessage = { id: "u1", role: "user", content: "go", createdAt: at };
    const render = (content: string, turning: boolean) =>
      act(() => {
        root.render(
          <Shell
            docker
            turning={turning}
            messages={[user, { id: "a1", role: "assistant", content, createdAt: at }]}
          />,
        );
      });
    render("First paragraph.\n\nSecond par", true);
    const bubble = host.querySelector("[data-msg-id='a1'] .md-bubble") as HTMLElement;
    expect(bubble.dataset.streaming).toBe("true");
    const segs = bubble.querySelectorAll(".md-seg");
    expect(segs).toHaveLength(2);
    const first = segs[0];
    render("First paragraph.\n\nSecond paragraph grows", true);
    // The finished block keeps its DOM node while the tail updates.
    expect(host.querySelectorAll("[data-msg-id='a1'] .md-seg")[0]).toBe(first);
    expect(host.textContent).toContain("Second paragraph grows");
    render("First paragraph.\n\nSecond paragraph grows.", false);
    const done = host.querySelector("[data-msg-id='a1'] .md-bubble") as HTMLElement;
    expect(done.dataset.streaming).toBeUndefined();
    expect(done.querySelector(".md-seg")).toBeNull();
  });
  it("shows a provider failure as an error card with next steps", () => {
    const at = "2020-01-01T00:00:00.000Z";
    const calls: string[] = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <Shell
          docker
          onRetryLast={() => calls.push("retry")}
          onSwitchModel={() => calls.push("model")}
          onOpenSettings={(tab) => calls.push(`settings:${tab}`)}
          messages={[
            { id: "u1", role: "user", content: "go", createdAt: at },
            {
              id: "e1",
              role: "system",
              content: "429 Too Many Requests: slow down",
              createdAt: at,
            },
          ]}
        />,
      );
    });
    const card = host.querySelector("[data-testid='turn-error-card']") as HTMLElement;
    expect(card.dataset.kind).toBe("rate_limit");
    expect(card.querySelector("pre")?.textContent).toBe("429 Too Many Requests: slow down");
    const click = (label: string) =>
      act(() =>
        [...card.querySelectorAll("button")].find((btn) => btn.textContent === label)!.click(),
      );
    click("Retry");
    click("Switch model");
    click("Open provider settings");
    expect(calls).toEqual(["retry", "model", "settings:providers"]);
  });

  it("keeps older error cards without actions", () => {
    const at = "2020-01-01T00:00:00.000Z";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <Shell
          docker
          messages={[
            { id: "u1", role: "user", content: "go", createdAt: at },
            { id: "e1", role: "system", content: "401 Unauthorized", createdAt: at },
            { id: "u2", role: "user", content: "again", createdAt: at },
            { id: "a2", role: "assistant", content: "ok", createdAt: at },
          ]}
        />,
      );
    });
    const card = host.querySelector("[data-testid='turn-error-card']") as HTMLElement;
    expect(card.dataset.kind).toBe("auth");
    expect(card.querySelector("button")).toBeNull();
  });
  it("counts the turn timer from your message and keeps the live region quiet", () => {
    const now = Date.now();
    const sent = new Date(now - 42_000).toISOString();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <Shell
          docker
          turning
          workingOnBlank="a1"
          messages={[
            { id: "u1", role: "user", content: "go", createdAt: sent },
            { id: "a1", role: "assistant", content: "", createdAt: new Date(now).toISOString() },
          ]}
        />,
      );
    });
    const working = host.querySelector("[data-testid='agent-working']") as HTMLElement;
    expect(working.getAttribute("aria-live")).toBeNull();
    expect(working.getAttribute("role")).toBeNull();
    const elapsed = host.querySelector("[data-testid='agent-wait-elapsed']") as HTMLElement;
    expect(elapsed.getAttribute("aria-hidden")).toBe("true");
    expect(elapsed.textContent).toMatch(/4[23]s/);
    const thread = host.querySelector(".thread") as HTMLElement;
    expect(thread.getAttribute("role")).toBe("log");
    expect(thread.getAttribute("aria-live")).toBe("off");
    expect(thread.getAttribute("aria-label")).toBeTruthy();
  });
});

describe("turnStartMs", () => {
  it("uses a sane ISO start and falls back to now", () => {
    const now = Date.parse("2026-01-01T12:00:00.000Z");
    expect(turnStartMs("2026-01-01T11:59:00.000Z", now)).toBe(now - 60_000);
    expect(turnStartMs("2026-01-01T12:05:00.000Z", now)).toBe(now);
    expect(turnStartMs("2025-12-30T12:00:00.000Z", now)).toBe(now);
    expect(turnStartMs("garbage", now)).toBe(now);
    expect(turnStartMs(undefined, now)).toBe(now);
  });
});

describe("rowToolCalls", () => {
  it("returns the same array for the same message and tools", () => {
    const at = "2020-01-01T00:00:00.000Z";
    const message: ChatMessage = {
      id: "a1",
      role: "assistant",
      content: "",
      createdAt: at,
      toolCalls: [{ id: "c1", name: "shell", arguments: {}, startedAt: at }],
    };
    const tools: ChatMessage[] = [];
    const first = rowToolCalls(message, tools);
    expect(first).toHaveLength(1);
    expect(rowToolCalls(message, tools)).toBe(first);
    expect(rowToolCalls({ ...message }, tools)).not.toBe(first);
    expect(rowToolCalls({ ...message, role: "user" }, tools)).toHaveLength(0);
  });
});
