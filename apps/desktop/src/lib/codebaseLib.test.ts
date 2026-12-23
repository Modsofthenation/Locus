import { afterEach, describe, expect, it, vi } from "vitest";
import type { PullComment, PullRequestRef } from "@locus/shared";
import {
  clearReviewDraft,
  codebaseNav,
  forgetRepo,
  patchReviewDraft,
  resetCodebaseNav,
  setCodePlace,
  setRepoTab,
} from "./codebaseNav";
import { filterIssues, filterPulls, forgeUser, pullNeed, sortPullsByNeed } from "./pullInbox";
import { hunkHasLine, pullThreads } from "./pullThreads";
import { repoCommitUrl, repoFileUrl } from "./repoLinks";

const pull = (more: Partial<PullRequestRef> = {}): PullRequestRef => ({
  repoId: "r1",
  forge: "github",
  number: 1,
  title: "Fix receipts",
  state: "open",
  headRef: "fix/receipts",
  baseRef: "main",
  headSha: "abc",
  url: "https://github.com/acme/app/pull/1",
  author: "sam",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...more,
});

describe("codebaseNav", () => {
  afterEach(() => resetCodebaseNav());
  const comment = { path: "a.ts", line: 1, side: "RIGHT" as const, body: "x" };

  it("keeps the place and unsent reviews across a restart", async () => {
    setRepoTab("r1", "code");
    setCodePlace("r1", { path: "src/a.ts" });
    setCodePlace("r1", { ref: "next" });
    patchReviewDraft("r1", 4, { comments: [comment], event: "APPROVE" });
    vi.resetModules();
    const again = (await import("./codebaseNav")).codebaseNav();
    expect(again.tabs.r1).toBe("code");
    expect(again.code.r1).toEqual({ ref: "next", path: "src/a.ts" });
    expect(again.drafts["r1:4"]).toMatchObject({ comments: [comment], event: "APPROVE" });
  });

  it("starts clean from storage it cannot read", async () => {
    localStorage.setItem("locus.codebase", '{"tabs":{"r1":"nope"},"drafts":{"r1:4":7},"code":3}');
    vi.resetModules();
    const again = (await import("./codebaseNav")).codebaseNav();
    expect(again).toMatchObject({ tabs: {}, code: {}, drafts: {} });
  });

  it("forgets sent reviews and unlinked repos", () => {
    patchReviewDraft("r1", 4, { body: "hi" });
    clearReviewDraft("r1", 4);
    expect(codebaseNav().drafts).toEqual({});
    setRepoTab("r1", "code");
    setRepoTab("r12", "code");
    patchReviewDraft("r1", 4, { body: "hi" });
    patchReviewDraft("r12", 4, { body: "hi" });
    forgetRepo("r1");
    expect(codebaseNav().tabs).toEqual({ r12: "code" });
    expect(Object.keys(codebaseNav().drafts)).toEqual(["r12:4"]);
  });
});

describe("pullInbox", () => {
  it("says what a pull request is waiting for", () => {
    expect(pullNeed(pull({ reviewers: ["Damon"] }), "damon")).toBe("review");
    expect(pullNeed(pull({ reviewers: ["Damon"] }))).toBe("waiting");
    expect(pullNeed(pull({ reviewDecision: "changes_requested" }))).toBe("changes");
    expect(pullNeed(pull({ reviewDecision: "approved", checkState: "failure" }))).toBe("failing");
    expect(pullNeed(pull({ reviewDecision: "approved", checkState: "pending" }))).toBe("waiting");
    expect(pullNeed(pull({ reviewDecision: "approved" }))).toBe("ready");
    expect(pullNeed(pull({ draft: true }))).toBe("draft");
    expect(pullNeed(pull({ state: "merged" }))).toBe("done");
  });

  it("sorts by need, then by the latest change", () => {
    const rows = [
      pull({ number: 1 }),
      pull({ number: 2, updatedAt: "2026-02-01T00:00:00.000Z" }),
      pull({ number: 3, reviewDecision: "approved" }),
    ].map((row) => ({ row, need: pullNeed(row) }));
    expect(sortPullsByNeed(rows).map((item) => item.row.number)).toEqual([3, 2, 1]);
  });

  it("filters by words, number, author and need", () => {
    const rows = [pull(), pull({ number: 22, title: "Menu", author: "Damon", headRef: "menu" })];
    const found = (input: Parameters<typeof filterPulls>[1]) =>
      filterPulls(rows, input).map((row) => row.number);
    expect(found({ query: "receipts fix" })).toEqual([1]);
    expect(found({ query: "#22" })).toEqual([22]);
    expect(found({ filter: "mine", me: "damon" })).toEqual([22]);
    expect(found({ filter: "ready" })).toEqual([]);
    const issue = { ...rows[0]!, labels: ["bug"], state: "open" as const };
    expect(filterIssues([issue], { label: "bug", query: "fix" })).toHaveLength(1);
    expect(filterIssues([issue], { label: "docs" })).toHaveLength(0);
  });

  it("reads the name on the account the repo uses", () => {
    const account = (id: string, username: string) =>
      ({ id, kind: "github", name: id, username, apiBaseUrl: "" }) as never;
    const checkout = { forge: "github" as const, url: "x", accountId: "b" };
    expect(forgeUser({ checkout }, [account("a", "one"), account("b", "@two")])).toBe("two");
    expect(forgeUser({ checkout: { ...checkout, forge: "gitlab" } }, [account("a", "one")])).toBe(
      undefined,
    );
  });
});

describe("pullThreads", () => {
  it("groups by thread, and by line on forges without threads", () => {
    const row = (id: string, more: Partial<PullComment>): PullComment => ({
      id,
      body: id,
      path: "a.ts",
      line: 3,
      createdAt: "2026-01-01T00:00:00.000Z",
      ...more,
    });
    const threads = pullThreads([
      row("1", { threadId: "t" }),
      row("2", {}),
      row("3", { threadId: "t", line: undefined }),
      row("4", {}),
      row("5", { side: "LEFT" }),
      row("6", { path: undefined }),
    ]);
    expect(threads.map((item) => item.comments.map((c) => c.id))).toEqual([
      ["1", "3"],
      ["2", "4"],
      ["5"],
    ]);
  });

  it("knows which side of a hunk has a line", () => {
    const hunk = {
      oldStart: 10,
      newStart: 20,
      rows: [{ kind: "context" }, { kind: "del" }, { kind: "add" }, { kind: "add" }],
    } as never;
    expect(hunkHasLine(hunk, 11, "LEFT")).toBe(true);
    expect(hunkHasLine(hunk, 12, "LEFT")).toBe(false);
    expect(hunkHasLine(hunk, 22, "RIGHT")).toBe(true);
    expect(hunkHasLine(hunk, 23, "RIGHT")).toBe(false);
  });
});

describe("repoLinks", () => {
  const on = (forge: string, url: string) => ({ checkout: { forge, url } }) as never;
  it("builds file and commit pages for each forge", () => {
    const lines = { from: 2, to: 4 };
    const file = (forge: string, url: string) =>
      repoFileUrl(on(forge, url), "feat/x", "a b.ts", lines);
    expect(file("github", "git@github.com:acme/app.git")).toBe(
      "https://github.com/acme/app/blob/feat/x/a%20b.ts#L2-L4",
    );
    expect(file("gitlab", "https://gitlab.com/acme/app.git")).toBe(
      "https://gitlab.com/acme/app/-/blob/feat/x/a%20b.ts#L2-4",
    );
    expect(file("bitbucket", "https://bitbucket.org/acme/app")).toBe(
      "https://bitbucket.org/acme/app/src/feat/x/a%20b.ts#lines-2:4",
    );
    expect(file("gitea", "https://git.x.dev/acme/app")).toBe(
      "https://git.x.dev/acme/app/src/branch/feat/x/a%20b.ts#L2-L4",
    );
    expect(repoCommitUrl(on("gitlab", "https://gitlab.com/acme/app"), "abc")).toBe(
      "https://gitlab.com/acme/app/-/commit/abc",
    );
  });
});
