import { act, useReducer } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, Automation, AutomationRun } from "@locus/shared";
import { Store, initialState, reducer, type Action, type UiState } from "@/state/store";
import { api } from "@/lib/api";
import { InboxPane } from "./InboxPane";

const waiting = {
  id: "s1",
  title: "Review checkout",
  os: "ubuntu",
  templateId: "ubuntu-24.04",
  providerId: "p",
  model: "m",
  status: "idle",
  vmId: "v1",
  needsHuman: "Approve git_push",
  messages: [],
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
} as unknown as AgentSession;

describe("InboxPane", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(api, "modelUsage").mockResolvedValue({ models: [] });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  /** Runs the real reducer so focus changes (J/K, Prev/Next) re-render. */
  function renderLive(state: UiState) {
    const seen = vi.fn();
    function Live() {
      const [live, dispatch] = useReducer(reducer, state);
      const spy = (action: Action) => {
        seen(action);
        dispatch(action);
      };
      return (
        <Store.Provider value={{ state: live, dispatch: spy }}>
          <InboxPane />
        </Store.Provider>
      );
    }
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(<Live />);
    });
    return seen;
  }

  function render(state: UiState, dispatch = vi.fn()) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <Store.Provider value={{ state, dispatch }}>
          <InboxPane />
        </Store.Provider>,
      );
    });
    return dispatch;
  }

  it("says all caught up when nothing waits", () => {
    const dispatch = render({ ...initialState, inboxOpen: true });
    expect(host.querySelector(".empty-hero h2")?.textContent).toBe("All caught up");
    expect(host.querySelector("[data-testid='inbox-next']")).toBeNull();
    expect(host.querySelector("[data-testid='dash-stats']")).toBeNull();
    expect(host.querySelector("[data-testid='dash-reviewers']")).toBeNull();
    expect(host.querySelector("[data-testid='dash-jobs']")).toBeNull();
    expect(host.querySelector(".dash-usage")?.hasAttribute("open")).toBe(false);
    const start = host.querySelector<HTMLButtonElement>(".dash-heading .primary");
    expect(start?.textContent).toBe("Start an agent");
    act(() => start?.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "section", section: "agents" });
    expect(dispatch).toHaveBeenCalledWith({ type: "select", id: null });
  });

  it("leads a first run with the quiet hive and a way to fill it", () => {
    render({ ...initialState, inboxOpen: true });
    const idle = host.querySelector("[data-testid='swarm-idle']");
    expect(idle?.querySelector("h2")?.textContent).toBe("Start your first swarm");
    // No provider yet: the race button routes to Providers first.
    expect([...idle!.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Add a provider first",
      "Start an agent",
    ]);
  });

  it("previews the next item and opens its target", () => {
    const dispatch = render({ ...initialState, inboxOpen: true, sessions: [waiting] });
    expect(host.querySelector("[data-testid='swarm-idle']")).toBeNull();
    expect(host.querySelector(".inbox-decision-head h2")?.textContent).toBe("1 item needs you");
    const next = host.querySelector("[data-testid='inbox-next']");
    expect(next?.textContent).toContain("Review checkout");
    expect(next?.querySelector(".inbox-next-kind")?.textContent).toBe("Question");
    const open = next?.querySelector("[data-testid='inbox-open']") as HTMLButtonElement;
    expect(open.textContent).toBe("Open chat");
    act(() => open.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "select", id: "s1" });
    expect(dispatch).toHaveBeenCalledWith({ type: "inbox", open: false });
  });

  const approval = {
    ...waiting,
    id: "s2",
    title: "Run checks",
    needsHuman: undefined,
    runtime: "docker",
    messages: [
      {
        id: "m1",
        role: "assistant",
        content: "Running the suite to confirm.",
        createdAt: "2020-01-01T00:00:00.000Z",
        toolCalls: [
          {
            id: "c1",
            name: "exec",
            arguments: { command: "npm test" },
            startedAt: "2020-01-01T00:00:00.000Z",
            approval: "needed",
          },
        ],
      },
    ],
  } as unknown as AgentSession;

  it("dismisses and restores the whole queue without deciding pending work", () => {
    const resolve = vi.spyOn(api, "resolveApproval");
    const patch = vi.spyOn(api, "patchSession");
    renderLive({ ...initialState, inboxOpen: true, sessions: [waiting, approval] });
    const button = (label: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === label);
    act(() => button("Dismiss all")!.click());
    expect(host.querySelector(".dash-queue")).toBeNull();
    expect(button("Dismiss all")).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
    act(() => button("Restore dismissed (2)")!.click());
    expect(host.querySelectorAll(".dash-queue-item")).toHaveLength(2);
  });

  it("dismisses and restores waiting job runs from the live swarm", () => {
    const run = (id: string, startedAt: string) =>
      ({
        id,
        automationId: "j",
        status: "needs_you",
        trigger: "schedule",
        startedAt,
      }) as AutomationRun;
    renderLive({
      ...initialState,
      inboxOpen: true,
      sessions: [waiting],
      automations: [{ id: "j", name: "Core end to end tests", enabled: true } as Automation],
      runs: [run("r2", "2026-01-02T00:00:00.000Z"), run("r1", "2026-01-01T00:00:00.000Z")],
    });
    const roster = () => host.querySelectorAll(".swarm-roster-item").length;
    const click = (selector: string) =>
      act(() => host.querySelector<HTMLButtonElement>(selector)!.click());
    const option = (label: string) => {
      click("[data-testid='swarm-options']");
      const item = [...host.querySelectorAll<HTMLButtonElement>(".swarm-options-item")].find(
        (b) => b.textContent === label,
      );
      act(() => item!.click());
    };
    expect(roster()).toBe(3);
    click("[aria-label='Dismiss: Core end to end tests']");
    expect(roster()).toBe(2);
    option("Dismiss waiting (2)");
    expect(roster()).toBe(0);
    expect(host.querySelector(".dash-queue")).toBeNull();
    option("Restore dismissed (3)");
    expect(roster()).toBe(3);
  });

  it("shows the command and reason for an approval and decides it in place", async () => {
    const spy = vi.spyOn(api, "resolveApproval").mockResolvedValue(approval);
    const dispatch = render({ ...initialState, inboxOpen: true, sessions: [approval] });
    expect(host.querySelector("[data-testid='inbox-command']")?.textContent).toBe("npm test");
    expect(host.querySelector("[data-testid='inbox-why']")?.textContent).toBe(
      "Running the suite to confirm.",
    );
    expect(host.textContent).toContain("Docker container");
    await act(async () => {
      (host.querySelector("[data-testid='inbox-approve']") as HTMLButtonElement).click();
    });
    expect(spy).toHaveBeenCalledWith("s2", "c1", "approved", undefined, undefined);
    expect(dispatch).toHaveBeenCalledWith({ type: "session", session: approval });
    spy.mockRestore();
  });

  it("moves with J/K and denies with D", async () => {
    const spy = vi.spyOn(api, "resolveApproval").mockResolvedValue(approval);
    renderLive({ ...initialState, inboxOpen: true, sessions: [waiting, approval] });
    expect(host.querySelector("[data-testid='inbox-stepper']")?.textContent).toContain("1 of 2");
    expect(host.querySelector("[data-testid='inbox-next']")?.textContent).toContain(
      "Review checkout",
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j" }));
    });
    expect(host.querySelector("[data-testid='inbox-next']")?.textContent).toContain("Run checks");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "d" }));
    });
    expect(spy).toHaveBeenCalledWith("s2", "c1", "denied", undefined, undefined);
    spy.mockRestore();
  });

  it("shows active agents, review chats, and counts beside the decision card", () => {
    const working = {
      ...waiting,
      id: "s3",
      title: "Fix flaky test",
      status: "running",
      needsHuman: undefined,
    } as AgentSession;
    const review = {
      ...waiting,
      id: "s4",
      title: "Review #12",
      kind: "review",
      status: "running",
      needsHuman: undefined,
    } as AgentSession;
    const dispatch = render({
      ...initialState,
      inboxOpen: true,
      sessions: [waiting, working, review],
    });
    expect(host.querySelector("[data-testid='dash-stats']")).toBeNull();
    expect(host.querySelector("[aria-controls='dash-active']")).toBeNull();
    expect(host.querySelector(".inbox-decision-head h2")?.textContent).toBe("1 item needs you");
    expect(host.querySelector("[data-testid='dash-active'] h3")?.textContent).toBe(
      "Active agents1",
    );
    expect(
      host.querySelector("[data-testid='dash-reviewers'] .dash-panel-count")?.textContent,
    ).toBe("1 running");
    const active = host.querySelector("[data-testid='dash-active']");
    expect(active?.textContent).toContain("Fix flaky test");
    expect(active?.textContent).not.toContain("Review #12");
    expect(host.querySelector("[data-testid='dash-reviewers']")?.textContent).toContain(
      "Review #12",
    );
    act(() => {
      const reviews = host.querySelector<HTMLButtonElement>(
        "[data-testid='dash-reviewers'] .dash-panel-head button",
      );
      expect(reviews?.textContent).toBe("Open Reviews");
      reviews?.click();
    });
    expect(dispatch).toHaveBeenCalledWith({ type: "section", section: "reviews" });
    act(() => {
      (active?.querySelector("button.dash-line") as HTMLButtonElement).click();
    });
    expect(dispatch).toHaveBeenCalledWith({ type: "select", id: "s3" });
    expect(dispatch).toHaveBeenCalledWith({ type: "inbox", open: false });
  });

  it("labels approvals and shows waiting chats as Needs you under Recent", () => {
    render({ ...initialState, inboxOpen: true, sessions: [approval] });
    expect(host.querySelector(".inbox-next-kind")?.textContent).toBe("Approval");
    expect(host.textContent).toContain("Risk");
    expect(host.textContent).not.toContain("Why ask");
    const recent = host.querySelector("[data-testid='dash-recent']");
    expect(recent?.textContent).toContain("Run checks");
    expect(recent?.textContent).toContain("Needs you");
    expect(recent?.textContent).not.toContain("Idle");
    expect(recent?.querySelector(".dot.needs-you")).toBeTruthy();
  });

  it("hides empty sections and folds subagents into the Active agents count", () => {
    render({
      ...initialState,
      inboxOpen: true,
      sessions: [
        {
          ...waiting,
          status: "running",
          needsHuman: undefined,
          subagents: [{ id: "sub", status: "running" }],
        } as unknown as AgentSession,
      ],
    });
    expect(host.querySelector("[data-testid='dash-active'] .dash-panel-count")?.textContent).toBe(
      "1 · +1 subagent",
    );
    expect(host.querySelector("[data-testid='dash-reviewers']")).toBeNull();
    expect(host.querySelector("[data-testid='dash-jobs']")).toBeNull();
  });

  it("folds active agents past five into a link to Agents and labels running counts", () => {
    const busy = Array.from(
      { length: 7 },
      (_, i) =>
        ({
          ...waiting,
          id: `w${i}`,
          title: `Busy ${i}`,
          status: "running",
          needsHuman: undefined,
        }) as AgentSession,
    );
    const dispatch = render({ ...initialState, inboxOpen: true, sessions: busy });
    const active = host.querySelector("[data-testid='dash-active']");
    expect(active?.querySelectorAll("button.dash-line")).toHaveLength(5);
    const more = host.querySelector("[data-testid='dash-active-more']") as HTMLButtonElement;
    expect(more.textContent).toBe("+2 more in Agents");
    act(() => more.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "section", section: "agents" });
    expect(host.querySelector("[data-testid='dash-jobs'] .dash-panel-count")).toBeNull();
  });

  it("shows why a job failed, opens that run, and counts only executing jobs as running", () => {
    const job = {
      id: "nightly",
      name: "Nightly build",
      enabled: true,
    } as Automation;
    const failed: AutomationRun = {
      id: "failed-run",
      automationId: job.id,
      status: "failed",
      trigger: "schedule",
      error: "Cannot connect to the Docker daemon",
      startedAt: "2026-11-21T10:00:00Z",
      finishedAt: "2026-11-21T10:01:00Z",
    };
    const dispatch = render({
      ...initialState,
      automations: [job],
      runs: [failed, { ...failed, id: "queued", automationId: "other", status: "queued" }],
    });
    expect(host.querySelector("[data-testid='dash-jobs'] .dash-panel-count")?.textContent).toBe(
      "1 queued · 1 failing",
    );
    expect(host.querySelector(".dash-queue")?.textContent).toContain("Docker isn't running");
    const view = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "View run",
    );
    expect(view).toBeDefined();
    act(() => view!.click());
    expect(dispatch).toHaveBeenCalledWith({
      type: "selectAutomation",
      id: job.id,
      runId: failed.id,
    });
  });

  it("replies to an agent that stopped for a human without opening the chat", async () => {
    const chat = vi.spyOn(api, "chat").mockResolvedValue({});
    const dispatch = render({ ...initialState, inboxOpen: true, sessions: [waiting] });
    const input = host.querySelector("[data-testid='inbox-reply-input']") as HTMLInputElement;
    expect(input.placeholder).toBe("Reply to the agent");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Yes, push it");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      (host.querySelector("[data-testid='inbox-reply-send']") as HTMLButtonElement).click();
    });
    expect(chat).toHaveBeenCalledWith("s1", "Yes, push it");
    expect(input.value).toBe("");
    expect(dispatch).not.toHaveBeenCalledWith({ type: "inbox", open: false });
  });

  it("answers an ask_user question in place", async () => {
    const asking = {
      ...waiting,
      id: "s5",
      needsHuman: undefined,
      messages: [
        {
          id: "m1",
          role: "assistant",
          content: "",
          createdAt: "2020-01-01T00:00:00.000Z",
          toolCalls: [
            {
              id: "q1",
              name: "ask_user",
              arguments: { question: "Which region?", choices: ["us-east", "eu-west"] },
              startedAt: "2020-01-01T00:00:00.000Z",
              approval: "needed",
            },
          ],
        },
      ],
    } as unknown as AgentSession;
    const spy = vi.spyOn(api, "resolveApproval").mockResolvedValue(asking);
    render({ ...initialState, inboxOpen: true, sessions: [asking] });
    expect(host.querySelector(".inbox-next-kind")?.textContent).toBe("Question");
    expect(host.querySelector(".inbox-next-detail")?.textContent).toBe("Which region?");
    expect(host.querySelector("[data-testid='inbox-approve']")).toBeNull();
    const choice = Array.from(host.querySelectorAll<HTMLButtonElement>(".inbox-reply button")).find(
      (button) => button.textContent === "eu-west",
    );
    await act(async () => choice!.click());
    expect(spy).toHaveBeenCalledWith("s5", "q1", "approved", "eu-west");
  });

  it("names the failing test and asks the agent to retry with a fix", async () => {
    const red = {
      ...waiting,
      id: "s6",
      title: "Fix sum",
      needsHuman: "Tests/typecheck failed this turn and never passed. Needs a human.",
      messages: [
        { id: "u1", role: "user", content: "fix sum", createdAt: "2020-01-01T00:00:00.000Z" },
        {
          id: "m1",
          role: "assistant",
          content: "",
          createdAt: "2020-01-01T00:00:01.000Z",
          toolCalls: [
            {
              id: "t1",
              name: "exec",
              arguments: { command: "npx vitest run" },
              error: " FAIL  src/sum.test.ts > sum > adds two numbers\nexit 1",
              startedAt: "2020-01-01T00:00:01.000Z",
              finishedAt: "2020-01-01T00:00:02.000Z",
            },
          ],
        },
      ],
    } as unknown as AgentSession;
    const chat = vi.spyOn(api, "chat").mockResolvedValue({});
    const dispatch = render({ ...initialState, inboxOpen: true, sessions: [red] });
    const failure = host.querySelector("[data-testid='inbox-verify-failure']");
    expect(failure?.textContent).toContain("src/sum.test.ts > sum > adds two numbers");
    expect(failure?.textContent).toContain("npx vitest run");
    await act(async () => {
      (host.querySelector("[data-testid='inbox-retry-fix']") as HTMLButtonElement).click();
    });
    expect(chat).toHaveBeenCalledWith(
      "s6",
      "The tests still fail: src/sum.test.ts > sum > adds two numbers. Please fix and rerun `npx vitest run`.",
    );
    const show = host.querySelector("[data-testid='inbox-open']") as HTMLButtonElement;
    expect(show.textContent).toBe("Show failure");
    act(() => show.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "select", id: "s6" });
  });

  it("lists a project once under Recent", () => {
    const project = (id: string, at: string) =>
      ({
        ...waiting,
        id,
        title: "Billing",
        kind: "project",
        projectId: "billing",
        needsHuman: undefined,
        updatedAt: at,
      }) as AgentSession;
    render({
      ...initialState,
      inboxOpen: true,
      sessions: [
        project("p1", "2020-01-01T00:10:00.000Z"),
        project("p2", "2020-01-01T00:11:00.000Z"),
        { ...waiting, id: "s7", title: "Notes", needsHuman: undefined } as AgentSession,
      ],
    });
    const recent = host.querySelector("[data-testid='dash-recent']");
    const titles = Array.from(recent?.querySelectorAll(".dash-line .title-text") ?? []).map(
      (el) => el.textContent,
    );
    expect(titles.filter((title) => title === "Billing")).toHaveLength(1);
    expect(titles).toContain("Notes");
  });
});
