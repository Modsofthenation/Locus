import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "@locus/shared";
import { CompareBanner, sampleRaceFinished } from "./CompareBanner";
import { api } from "@/lib/api";
import { Store, initialState, type Action } from "@/state/store";

vi.mock("@/lib/api", () => ({
  api: {
    patchSession: vi.fn(),
    abortChat: vi.fn(async () => ({ ok: true })),
    stopVm: vi.fn(async () => ({})),
    mergeWorker: vi.fn(),
    workerDiffs: vi.fn(async () => []),
    workerBoard: vi.fn(async () => []),
    resolveApproval: vi.fn(),
    rankWorkers: vi.fn(async () => ({ source: "heuristic", entries: [] })),
    verifyWorkers: vi.fn(async () => []),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const a: AgentSession = {
  id: "a",
  title: "Fix login",
  os: "ubuntu",
  templateId: "ubuntu-24.04",
  providerId: "p",
  model: "grok-4",
  status: "idle",
  compare: { groupId: "g", role: "A", peerId: "b" },
  messages: [],
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
};

const b: AgentSession = {
  ...a,
  id: "b",
  title: "Fix login · B",
  model: "gpt-4.1",
  compare: { groupId: "g", role: "B", peerId: "a" },
};

describe("CompareBanner", () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("switches to B and keeps A by archiving B", async () => {
    const actions: Action[] = [];
    vi.mocked(api.patchSession).mockImplementation(async (id, patch) => {
      const base = id === "a" ? a : b;
      return {
        ...base,
        archived: patch.archived ?? base.archived,
        compare: patch.compare === null ? undefined : (patch.compare ?? base.compare),
      };
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const node: ReactNode = (
      <Store.Provider
        value={{
          state: { ...initialState, sessions: [a, b], selectedId: "a" },
          dispatch: (action) => {
            actions.push(action);
          },
        }}
      >
        <CompareBanner session={a} />
      </Store.Provider>
    );
    act(() => {
      root.render(node);
    });
    expect(host.textContent).toContain("A · grok-4");
    expect(host.textContent).toContain("B · gpt-4.1");

    const switchB = [...host.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("B ·"),
    );
    act(() => {
      switchB!.click();
    });
    expect(actions.some((action) => action.type === "select" && action.id === "b")).toBe(true);

    const keepA = [...host.querySelectorAll("button")].find((btn) => btn.textContent === "Keep A");
    await act(async () => {
      keepA!.click();
      await Promise.resolve();
    });
    expect(api.patchSession).toHaveBeenCalledWith("b", { archived: true, compare: null });
    expect(api.patchSession).toHaveBeenCalledWith("a", { compare: null });
    expect(actions.some((action) => action.type === "select" && action.id === "a")).toBe(true);
  });

  it("keeps one worker and archives the rest", async () => {
    const link = { groupId: "g", kind: "workers" as const, memberIds: ["w1", "w2", "w3"] };
    const w1: AgentSession = { ...a, id: "w1", title: "Fix · 1", compare: { ...link, role: "1" } };
    const w2: AgentSession = { ...a, id: "w2", title: "Fix · 2", compare: { ...link, role: "2" } };
    const w3: AgentSession = { ...a, id: "w3", title: "Fix · 3", compare: { ...link, role: "3" } };
    vi.mocked(api.patchSession).mockImplementation(async (id, patch) => {
      const base = [w1, w2, w3].find((row) => row.id === id)!;
      return {
        ...base,
        archived: patch.archived ?? base.archived,
        compare: patch.compare === null ? undefined : (patch.compare ?? base.compare),
      };
    });
    const actions: Action[] = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const node: ReactNode = (
      <Store.Provider
        value={{
          state: { ...initialState, selectedId: w2.id, sessions: [w1, w2, w3] },
          dispatch: (action) => {
            actions.push(action);
          },
        }}
      >
        <CompareBanner session={w2} />
      </Store.Provider>
    );
    act(() => {
      root.render(node);
    });
    expect(host.textContent).toContain("Attempts");
    const keep = [...host.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Keep only this attempt",
    );
    await act(async () => {
      keep!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.patchSession).toHaveBeenCalledWith("w1", { archived: true, compare: null });
    expect(api.patchSession).toHaveBeenCalledWith("w3", { archived: true, compare: null });
    expect(api.patchSession).toHaveBeenCalledWith("w2", { compare: null });
    expect(actions.some((action) => action.type === "select" && action.id === "w2")).toBe(true);
  });

  it("shows live worker status on the parent and a back link on a child", async () => {
    const link = {
      groupId: "g",
      kind: "workers" as const,
      memberIds: ["w1", "w2"],
    };
    const parent: AgentSession = {
      ...a,
      id: "p1",
      title: "Fix login",
      compare: { ...link, role: "parent" },
    };
    const w1: AgentSession = {
      ...a,
      id: "w1",
      title: "Fix · 1",
      status: "running",
      compare: { ...link, role: "1", parentId: "p1" },
    };
    const w2: AgentSession = {
      ...a,
      id: "w2",
      title: "Fix · 2",
      needsHuman: "Approve git_push",
      compare: { ...link, role: "2", parentId: "p1" },
    };
    const actions: Action[] = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <Store.Provider
          value={{
            state: { ...initialState, selectedId: parent.id, sessions: [parent, w1, w2] },
            dispatch: (action) => {
              actions.push(action);
            },
          }}
        >
          <CompareBanner session={parent} />
        </Store.Provider>,
      );
    });
    expect(host.textContent).toContain("Attempts");
    expect(host.textContent).toMatch(/running/);
    expect(host.textContent).toMatch(/needs you/);
    expect(host.textContent).toContain("Compare & pick");
    expect(host.textContent).toContain("Show all diffs");
    expect(host.textContent).not.toContain("Keep");
    expect(host.textContent).not.toContain("Workers");

    act(() => {
      root.render(
        <Store.Provider
          value={{
            state: { ...initialState, selectedId: w1.id, sessions: [parent, w1, w2] },
            dispatch: (action) => {
              actions.push(action);
            },
          }}
        >
          <CompareBanner session={w1} />
        </Store.Provider>,
      );
    });
    // Merge needs changes; it is not offered before the board says there are some.
    expect(host.textContent).not.toContain("Merge this attempt");
    const parentBtn = [...host.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Back to the original chat",
    );
    expect(parentBtn).toBeTruthy();
    act(() => {
      parentBtn!.click();
    });
    expect(actions.some((action) => action.type === "select" && action.id === "p1")).toBe(true);
  });
  describe("sample race", () => {
    const parent: AgentSession = {
      ...a,
      id: "race",
      title: "Sample race: fix the receipt",
      compare: { groupId: "r", kind: "workers", role: "parent", memberIds: ["r1", "r2"] },
    };
    const racer = (id: string, done: boolean): AgentSession => ({
      ...a,
      id,
      title: `Sample race: fix the receipt · ${id}`,
      status: done ? "idle" : "running",
      compare: {
        groupId: "r",
        kind: "workers",
        role: id,
        memberIds: ["r1", "r2"],
        parentId: "race",
      },
      messages: done
        ? [{ id: `${id}-m`, role: "assistant", content: "Fixed", createdAt: a.createdAt }]
        : [],
    });

    it("finishes only once every racer has answered and stopped", () => {
      expect(sampleRaceFinished(parent, [racer("r1", true), racer("r2", false)])).toBe(false);
      expect(sampleRaceFinished(parent, [racer("r1", true), racer("r2", true)])).toBe(true);
      expect(
        sampleRaceFinished({ ...parent, title: "Fix login" }, [
          racer("r1", true),
          racer("r2", true),
        ]),
      ).toBe(false);
    });

    it("opens Compare once when the race finishes", () => {
      window.localStorage.removeItem("locus.sampleRaceShown");
      const sessions = [parent, racer("r1", true), racer("r2", true)];
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      const render = () =>
        act(() => {
          root.render(
            <Store.Provider value={{ state: { ...initialState, sessions }, dispatch: () => {} }}>
              <CompareBanner session={parent} />
            </Store.Provider>,
          );
        });
      render();
      expect(host.textContent).toContain("Race finished");
      expect(document.body.textContent).toContain("Pick one to merge");
      // A second mount (the chat reopened) does not pop Compare again.
      act(() => root.unmount());
      root = createRoot(host);
      render();
      expect(host.textContent).not.toContain("Pick one to merge");
    });
  });

  describe("racing bar", () => {
    const link = { groupId: "g", kind: "workers" as const, memberIds: ["w1", "w2", "w3"] };
    const parent: AgentSession = {
      ...a,
      id: "p1",
      title: "Sample race: fix the receipt",
      compare: { ...link, role: "parent" },
    };
    const waiting = (id: string, role: string): AgentSession => ({
      ...a,
      id,
      title: `Sample race: fix the receipt · ${role} Ollama`,
      status: "running",
      compare: { ...link, role, parentId: "p1" },
      messages: [
        {
          id: `${id}-m`,
          role: "assistant",
          content: "",
          createdAt: a.createdAt,
          toolCalls: [
            {
              id: `${id}-call`,
              name: "exec",
              arguments: { command: "ls" },
              approval: "needed",
              startedAt: a.createdAt,
            },
          ],
        },
      ],
    });

    it("approves the waiting tool calls of every attempt at once", async () => {
      const members = [
        waiting("w1", "1"),
        waiting("w2", "2"),
        { ...waiting("w3", "3"), messages: [] },
      ];
      vi.mocked(api.resolveApproval).mockImplementation(async (id) => ({
        ...members.find((row) => row.id === id)!,
        messages: [],
      }));
      const actions: Action[] = [];
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      act(() => {
        root.render(
          <Store.Provider
            value={{
              state: { ...initialState, sessions: [parent, ...members], selectedId: "w1" },
              dispatch: (action) => {
                actions.push(action);
              },
            }}
          >
            <CompareBanner session={members[0]!} />
          </Store.Provider>,
        );
      });
      expect(host.textContent).toContain("Racing");
      const buttons = [...host.querySelectorAll("button")].filter(
        (btn) => !btn.closest(".menu-pop"),
      );
      // Attempt switcher, Approve for all, Compare & pick, and the ⋯ menu: not six equal buttons.
      expect(buttons.map((btn) => btn.textContent)).toEqual([
        "1needs you",
        "2needs you",
        "3running",
        "Approve for all attempts (2)",
        "Compare & pick",
      ]);
      const approve = buttons.find((btn) => btn.textContent?.startsWith("Approve for all"))!;
      await act(async () => {
        approve.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(vi.mocked(api.resolveApproval).mock.calls).toEqual([
        ["w1", "w1-call", "approved"],
        ["w2", "w2-call", "approved"],
      ]);
    });

    it("offers Merge into the original chat only when the attempt changed files", async () => {
      vi.mocked(api.workerBoard).mockResolvedValue([
        {
          id: "w1",
          title: "x",
          role: "1",
          status: "idle",
          providerId: "p",
          model: "m",
          stat: { files: 2, insertions: 3, deletions: 1 },
          commits: 0,
          dirty: 2,
        },
      ]);
      const w1 = { ...waiting("w1", "1"), status: "idle" as const, messages: [] };
      const members = [w1, { ...waiting("w2", "2"), messages: [] }];
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      act(() => {
        root.render(
          <Store.Provider
            value={{
              state: { ...initialState, sessions: [parent, ...members], selectedId: "w1" },
              dispatch: () => {},
            }}
          >
            <CompareBanner session={w1} />
          </Store.Provider>,
        );
      });
      expect(host.textContent).not.toContain("Merge this attempt");
      const more = host.querySelector("summary") as HTMLElement;
      await act(async () => {
        more.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(api.workerBoard).toHaveBeenCalledWith("p1");
      expect(host.textContent).toContain("Merge this attempt into the original chat");
    });
  });
});
