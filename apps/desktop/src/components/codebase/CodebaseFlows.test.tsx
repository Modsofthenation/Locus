import { act, useReducer } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueDetail, LinkedRepo, PullRequestDetail, PullRequestRef } from "@locus/shared";
import { api } from "@/lib/api";
import { codebaseNav, resetCodebaseNav, setRepoTab, showLinkRepo } from "@/lib/codebaseNav";
import { clearIssueCaches } from "@/lib/issueCache";
import { clearPullCaches } from "@/lib/pullCache";
import { setSelectValue } from "@/lib/selectControl";
import { Store, initialState, reducer, type UiState } from "@/state/store";
import { CodebasePane } from "./Codebase";

vi.mock("@/lib/api", () => ({
  api: new Proxy({} as Record<string, unknown>, {
    get: (all, name: string) => (all[name] ??= vi.fn(async () => ({}))),
  }),
}));
vi.mock("@/lib/dialog", () => ({
  askConfirm: vi.fn(async () => true),
  askPrompt: vi.fn(async () => null),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = "2020-01-02T00:00:00.000Z";
const repoOf = (id: string, name: string): LinkedRepo => ({
  id,
  name: `acme/${name}`,
  checkout: { forge: "github", url: `https://github.com/acme/${name}.git`, ref: "main" },
  createdAt: DAY,
  updatedAt: DAY,
});
const app = repoOf("r1", "app");
const till = repoOf("r2", "till");

const pullOf = (repoId: string, number: number, more: Partial<PullRequestRef> = {}) => ({
  repoId,
  forge: "github" as const,
  number,
  title: `Pull ${number}`,
  state: "open" as const,
  headRef: "fix",
  baseRef: "main",
  headSha: "abcdef123456",
  url: `https://github.com/acme/app/pull/${number}`,
  author: "sam",
  updatedAt: DAY,
  ...more,
});
const detail = (more: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  ...pullOf("r1", 12),
  body: "Why it changed.",
  files: [{ path: "src/app.ts", status: "modified", patch: "@@ -1,2 +1,2 @@\n keep\n-old\n+new" }],
  comments: [
    {
      id: "c1",
      threadId: "t1",
      body: "Rename this?",
      author: "ada",
      path: "src/app.ts",
      line: 2,
      side: "RIGHT",
      createdAt: DAY,
    },
  ],
  commits: [],
  checks: [],
  mergeable: "clean",
  ...more,
});
const issue: IssueDetail = {
  repoId: "r1",
  forge: "github",
  number: 7,
  title: "Login 500",
  state: "open",
  url: "https://github.com/acme/app/issues/7",
  author: "ada",
  labels: ["bug"],
  updatedAt: DAY,
  body: "Stack overflow",
  comments: [],
};
const config = {
  forges: [
    {
      id: "gh1",
      kind: "github",
      name: "GitHub",
      username: "Damon",
      apiBaseUrl: "https://api.github.com",
      token: "ghp_test",
    },
  ],
} as unknown as NonNullable<UiState["config"]>;

describe("Codebase", () => {
  let host: HTMLDivElement;
  let root: Root;
  let now: UiState;

  beforeEach(() => {
    vi.mocked(api.repoPulls).mockImplementation(async (id) => [pullOf(id, 12), pullOf(id, 11)]);
    vi.mocked(api.repoPull).mockResolvedValue(detail());
    // The stack and load path have tests of their own.
    vi.mocked(api.repoPullChangeStack).mockRejectedValue(new Error("no stack"));
    vi.mocked(api.repoPullLoadPath).mockRejectedValue(new Error("no load path"));
    vi.mocked(api.repoIssues).mockResolvedValue([issue]);
    vi.mocked(api.repoIssue).mockResolvedValue(issue);
    vi.mocked(api.repoCommits).mockResolvedValue([]);
    vi.mocked(api.repoBranches).mockResolvedValue({
      branches: ["main", "next"],
      defaultBranch: "main",
    });
    vi.mocked(api.repoTree).mockImplementation(async (_id, ref) => ({
      ref: ref ?? "main",
      truncated: false,
      entries: [
        { path: "README.md", type: "file", size: 20 },
        { path: "big.txt", type: "file", size: 900_000 },
        { path: "src", type: "dir" },
        { path: "src/app.ts", type: "file", size: 30 },
      ],
    }));
    vi.mocked(api.repoFile).mockImplementation(async (_id, path, ref) => ({
      path,
      ref: ref ?? "main",
      text: path === "README.md" ? "# Hello" : "const a = 1;\nconst b = 2;\nconst c = 3;\n",
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    resetCodebaseNav();
    clearPullCaches();
    clearIssueCaches();
    vi.clearAllMocks();
  });

  async function settle() {
    await act(async () => {
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    });
  }
  async function render(more: Partial<UiState> = {}) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    function Live() {
      const [state, dispatch] = useReducer(reducer, {
        ...initialState,
        section: "codebase",
        config,
        repos: [app, till],
        ...more,
      } as UiState);
      now = state;
      return (
        <Store.Provider value={{ state, dispatch }}>
          <CodebasePane />
        </Store.Provider>
      );
    }
    act(() => root.render(<Live />));
    await settle();
  }
  const button = (text: string, within = "") =>
    [...host.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((el) =>
      el.textContent?.trim().startsWith(text),
    )!;
  async function click(el: Element, init: MouseEventInit = {}) {
    act(() => {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
    });
    await settle();
  }
  function type(selector: string, value: string) {
    const el = host.querySelector(selector) as HTMLTextAreaElement | HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const tab = () => host.querySelector('.codebase-head [aria-selected="true"]')?.textContent;

  describe("all repos", () => {
    it("groups open pull requests from every repo by what they need", async () => {
      vi.mocked(api.repoPulls).mockImplementation(async (id) =>
        id === "r1"
          ? [pullOf("r1", 12, { reviewers: ["damon"] }), pullOf("r1", 9, { state: "merged" })]
          : [pullOf("r2", 3, { reviewDecision: "approved" })],
      );
      await render();
      expect(host.querySelector("[data-testid='home-review']")?.textContent).toContain("Pull 12");
      expect(host.querySelector("[data-testid='home-ready']")?.textContent).toContain("acme/till");
      expect(host.textContent).not.toContain("Pull 9");
      await click(host.querySelector("[data-testid='home-ready'] .cb-pull-row")!);
      expect(now.selectedRepoId).toBe("r2");
      expect(now.selectedPullNumber).toBe(3);
      expect(tab()).toBe("Pull requests");
    });

    it("does not spend anonymous requests on repos without a token", async () => {
      await render({ config: { ...config, forges: [] } });
      expect(api.repoPulls).not.toHaveBeenCalled();
      expect(host.textContent).toContain("2 repos without a token");
    });

    it("says which repo could not be read and still lists the rest", async () => {
      vi.mocked(api.repoPulls).mockImplementation(async (id) => {
        if (id === "r1") throw new Error("boom");
        return [pullOf("r2", 3)];
      });
      await render();
      expect(host.textContent).toContain("Could not check acme/app");
      expect(host.textContent).toContain("Pull 3");
    });

    it("opens the link form and comes back", async () => {
      await render();
      act(() => showLinkRepo(true));
      expect(host.querySelector("#codebase-repo-url")).toBeTruthy();
      await click(button("Back to repos"));
      expect(host.querySelector(".cb-home")).toBeTruthy();
    });
  });

  describe("moving around", () => {
    it("keeps a pull request opened from elsewhere, even one that is not in the list", async () => {
      vi.mocked(api.repoPull).mockResolvedValue(detail({ number: 99, title: "Old merged one" }));
      await render({ selectedRepoId: "r1", selectedPullNumber: 99 });
      expect(now.selectedPullNumber).toBe(99);
      expect(host.querySelector(".pr-detail")?.textContent).toContain("Old merged one");
    });

    it("comes back to the same pull request after another tab", async () => {
      await render({ selectedRepoId: "r1", selectedPullNumber: 11 });
      await click(button("Agents", ".codebase-head"));
      expect(now.selectedPullNumber).toBeNull();
      expect(tab()).toBe("Agents");
      await click(button("Pull requests", ".codebase-head"));
      expect(now.selectedPullNumber).toBe(11);
    });

    it("opens a repo on the tab it was left on", async () => {
      setRepoTab("r1", "settings");
      await render({ selectedRepoId: "r1" });
      expect(tab()).toBe("Settings");
    });
  });

  describe("code", () => {
    beforeEach(() => setRepoTab("r1", "code"));
    const lines = () =>
      [...host.querySelectorAll<HTMLElement>(".cb-line.on")].map((el) => el.dataset.line);

    it("shows the README first, then the picked file", async () => {
      await render({ selectedRepoId: "r1" });
      expect(host.querySelector(".cb-md h1")?.textContent).toBe("Hello");
      await click(button("src"));
      await click(button("app.ts"));
      expect(host.querySelectorAll(".cb-line")).toHaveLength(3);
      expect(codebaseNav().code.r1?.path).toBe("src/app.ts");
    });

    it("finds a file by name with Enter", async () => {
      await render({ selectedRepoId: "r1" });
      type('[aria-label="Go to file"]', "app");
      await settle();
      act(() => {
        host
          .querySelector('[aria-label="Go to file"]')!
          .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await settle();
      expect(codebaseNav().code.r1?.path).toBe("src/app.ts");
    });

    it("picks a run of lines and hands them to a new agent", async () => {
      await render({ selectedRepoId: "r1" });
      await click(button("src"));
      await click(button("app.ts"));
      const numbers = host.querySelectorAll(".cb-ln");
      await click(numbers[2]!);
      await click(numbers[1]!, { shiftKey: true });
      expect(lines()).toEqual(["2", "3"]);
      await click(button("Ask an agent"));
      expect(now.newOpen).toBe(true);
      expect(now.newRepoId).toBe("r1");
      expect(now.newPrompt).toBe("In `src/app.ts`, lines 2-3: ");
    });

    it("reads another branch", async () => {
      await render({ selectedRepoId: "r1" });
      act(() => setSelectValue(host, "Branch", "next"));
      await settle();
      expect(vi.mocked(api.repoTree).mock.lastCall?.slice(0, 2)).toEqual(["r1", "next"]);
      expect(api.repoFile).toHaveBeenLastCalledWith("r1", "README.md", "next");
    });

    it("links a file that is too large to show instead of asking for it", async () => {
      await render({ selectedRepoId: "r1" });
      vi.mocked(api.repoFile).mockClear();
      await click(button("big.txt"));
      expect(host.textContent).toContain("too large to show");
      expect(api.repoFile).not.toHaveBeenCalled();
      expect(host.querySelector(".cb-file a.btn")?.getAttribute("href")).toBe(
        "https://github.com/acme/app/blob/main/big.txt",
      );
    });
  });

  describe("reviewing", () => {
    const open = async (more: Partial<PullRequestDetail> = {}) => {
      vi.mocked(api.repoPull).mockResolvedValue(detail(more));
      await render({ selectedRepoId: "r1", selectedPullNumber: 12 });
    };
    async function commentOnLine(text: string) {
      await click(button("Files", ".pr-detail"));
      await click(host.querySelector(".patch-line.add")!);
      type(".pr-inline-comment textarea", text);
      await click(button("Add to review"));
    }

    it("sends line comments and the verdict as one review", async () => {
      await open();
      vi.mocked(api.reviewPull).mockResolvedValue(detail());
      await commentOnLine("Check this");
      expect(api.commentPull).not.toHaveBeenCalled();
      expect(codebaseNav().drafts["r1:12"]?.comments).toHaveLength(1);
      await click(button("Finish review"));
      await click(button("Approve"));
      await click(button("Submit review"));
      expect(api.reviewPull).toHaveBeenCalledWith(
        "r1",
        12,
        expect.objectContaining({
          event: "APPROVE",
          commitId: "abcdef123456",
          comments: [{ path: "src/app.ts", line: 2, side: "RIGHT", body: "Check this" }],
        }),
      );
      expect(codebaseNav().drafts["r1:12"]).toBeUndefined();
    });

    it("keeps an unsent review when it is refused", async () => {
      await open();
      vi.mocked(api.reviewPull).mockRejectedValue(new Error("Not allowed"));
      await commentOnLine("Check this");
      await click(button("Finish review"));
      await click(button("Submit review"));
      expect(host.textContent).toContain("Not allowed");
      expect(codebaseNav().drafts["r1:12"]?.comments).toHaveLength(1);
    });

    it("drops the line comments that did go out when the review itself is refused", async () => {
      await open();
      vi.mocked(api.reviewPull).mockRejectedValue(
        new Error("1 of 1 line comments were sent, then the review was refused: nope"),
      );
      await commentOnLine("Check this");
      await click(button("Finish review"));
      await click(button("Submit review"));
      expect(codebaseNav().drafts["r1:12"]?.comments ?? []).toHaveLength(0);
    });

    it("replies in the thread, under the line it is about", async () => {
      await open();
      vi.mocked(api.commentPull).mockResolvedValue(detail());
      await click(button("Files", ".pr-detail"));
      expect(host.querySelector(".cb-hunk-note")?.textContent).toContain("Rename this?");
      await click(button("Reply"));
      type(".cb-thread textarea", "Done");
      await click(button("Reply", ".cb-composer"));
      expect(api.commentPull).toHaveBeenCalledWith(
        "r1",
        12,
        expect.objectContaining({ threadId: "t1", body: "Done" }),
      );
    });

    it("merges with the picked method, and not while there are conflicts", async () => {
      await open();
      vi.mocked(api.mergePull).mockResolvedValue(detail({ state: "merged" }));
      act(() => setSelectValue(host, "Merge method", "squash"));
      await click(button("Merge", ".cb-merge"));
      expect(JSON.stringify(vi.mocked(api.mergePull).mock.lastCall)).toContain("squash");
      act(() => root.unmount());
      host.remove();
      clearPullCaches();
      await open({ mergeable: "conflicts" });
      expect(button("Merge", ".cb-merge").disabled).toBe(true);
      expect(host.querySelector(".cb-merge")?.textContent).toContain("Conflicts with main");
    });

    it("shows why a check failed", async () => {
      vi.mocked(api.pullCi).mockResolvedValue({
        failures: [{ name: "test", log: { text: "expected 2, got 1" } }],
      } as never);
      await open({ checks: [{ name: "test", status: "failure" }] });
      await click(button("See why"));
      expect(host.querySelector(".cb-log")?.textContent).toContain("expected 2, got 1");
    });
  });

  describe("issues", () => {
    beforeEach(() => setRepoTab("r1", "issues"));

    it("files a new issue and opens it", async () => {
      await render({ selectedRepoId: "r1" });
      vi.mocked(api.createIssue).mockResolvedValue({ ...issue, number: 8, title: "New one" });
      await click(button("New issue"));
      type(".cb-new-issue input", "New one");
      await click(host.querySelector('.cb-new-issue button[type="submit"]')!);
      expect(api.createIssue).toHaveBeenCalledWith(
        "r1",
        expect.objectContaining({ title: "New one" }),
      );
      expect(now.selectedIssueNumber).toBe(8);
    });

    it("starts an agent on the open issue", async () => {
      await render({ selectedRepoId: "r1" });
      vi.mocked(api.startIssueSession).mockResolvedValue({
        session: { id: "s1", title: "Fix", messages: [] },
      } as never);
      await click(button("Fix with agent", ".pr-detail"));
      expect(vi.mocked(api.startIssueSession).mock.lastCall?.slice(0, 2)).toEqual(["r1", 7]);
    });
  });
});
