import { describe, expect, it } from "vitest";
import {
  formatGardenPrompt,
  GARDEN_RULES_PATH,
  GARDENER_PLAYBOOK,
  gardenBranchName,
  gardenSessionTitle,
  isGardenWorkspace,
} from "./gardener.js";
import { recipeById } from "./recipes.js";

const now = new Date("2026-12-08T10:00:00.000Z");

describe("gardener", () => {
  it("titles and branches repo and pull request gardens apart", () => {
    expect(gardenSessionTitle("acme/app")).toBe("Garden · acme/app");
    expect(gardenSessionTitle("acme/app", { number: 12 })).toBe("Garden #12 · acme/app");
    expect(gardenBranchName(now)).toBe("locus/garden-20261208");
    expect(gardenBranchName(now, { number: 12 })).toBe("locus/garden-pr-12-20261208");
  });

  it("gardens the whole repo on a feature branch", () => {
    const text = formatGardenPrompt({
      repoName: "acme/app",
      repoUrl: "https://github.com/acme/app",
      now,
    });
    expect(text).toMatch(/^Garden acme\/app:/);
    expect(text).toContain("Repo: https://github.com/acme/app");
    expect(text).toContain("at most five weeds");
    expect(text).toContain("locus/garden-20261208");
    expect(text).toContain("Weeds to look for first:");
    expect(text).not.toContain("git_pr_comment");
  });

  it("gardens a pull request without pushing to its branch", () => {
    const text = formatGardenPrompt({
      repoName: "acme/app",
      repoUrl: "https://github.com/acme/app",
      pull: {
        number: 12,
        title: "Add cart totals",
        url: "https://github.com/acme/app/pull/12",
        headRef: "feat/cart",
        baseRef: "main",
      },
      focus: "error handling",
      now,
    });
    expect(text).toContain("Garden pull request #12 (Add cart totals)");
    expect(text).toContain("(feat/cart) is already checked out");
    expect(text).toContain("git_pr_comment");
    expect(text).toContain("Do not push to the PR branch");
    expect(text).toContain("Branch locus/garden-pr-12-20261208 from origin/main");
    expect(text).toContain("links #12");
    expect(text).toContain("Operator focus: error handling");
  });

  it("tells a Host gardener where it is and never to touch the operator's checkout", () => {
    const repoWide = formatGardenPrompt({
      repoName: "acme/app",
      repoUrl: "https://github.com/acme/app",
      workspace: "host-worktree",
      now,
    });
    expect(repoWide).toContain("new git worktree of the operator's local acme/app checkout");
    expect(repoWide).toContain(
      "do not check out other branches in the operator's original checkout",
    );
    expect(repoWide).toContain("not /workspace, in exec");
    expect(repoWide).not.toContain("already cloned at /workspace");

    const pr = formatGardenPrompt({
      repoName: "acme/app",
      repoUrl: "https://github.com/acme/app",
      pull: { number: 12, headRef: "feat/cart", baseRef: "main" },
      workspace: "host-worktree",
      now,
    });
    expect(pr).toContain("The worktree is not at the PR head");
    expect(pr).toContain("git_fetch feat/cart");

    const clone = formatGardenPrompt({
      repoName: "acme/app",
      repoUrl: "https://github.com/acme/app",
      pull: { number: 12, headRef: "feat/cart" },
      workspace: "host-clone",
      now,
    });
    expect(clone).toContain(
      "fresh clone of acme/app in a Locus-managed folder, at the PR head (feat/cart)",
    );
  });

  it("recognises the three garden workspaces", () => {
    expect(isGardenWorkspace("docker")).toBe(true);
    expect(isGardenWorkspace("host-worktree")).toBe(true);
    expect(isGardenWorkspace("host-clone")).toBe(true);
    expect(isGardenWorkspace("vm")).toBe(false);
  });

  it("ships as a recipe that writes rules where agents read them", () => {
    const recipe = recipeById("gardener");
    expect(recipe?.dockerImage).toBe("locus/agent");
    expect(recipe?.allowedTools).toEqual(
      expect.arrayContaining(["apply_patch", "git_pr", "git_pr_comment"]),
    );
    expect(recipe?.playbook).toBe(GARDENER_PLAYBOOK);
    expect(GARDENER_PLAYBOOK).toContain(GARDEN_RULES_PATH);
    expect(GARDENER_PLAYBOOK).toMatch(/enforceable rule/);
    expect(GARDENER_PLAYBOOK).toMatch(/Never weaken, skip, or delete an existing test/);
  });
});
