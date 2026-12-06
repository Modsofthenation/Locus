import { describe, expect, it } from "vitest";
import { parseLinkedRepo, type LinkedRepo } from "./repo.js";
import { resolveSlackRunRepo } from "./slack.js";

const linked = (id: string, url: string, forge = "bitbucket"): LinkedRepo =>
  parseLinkedRepo({ id, checkout: { forge, url } })!;

const repos = [
  linked("signiq8", "https://bitbucket.org/signiq/signiq8.git"),
  linked("e2e", "https://bitbucket.org/signiq/signiq8-e2e-tests.git"),
];

describe("resolveSlackRunRepo", () => {
  it("attaches the linked repo a Slack-wrapped PR link points at", () => {
    expect(
      resolveSlackRunRepo({
        instruction: "review this",
        thread: "<https://bitbucket.org/signiq/signiq8/pull-requests/11163|PR 11163>",
        repos,
        defaultRepoId: "e2e",
      }),
    ).toEqual({ repoId: "signiq8" });
  });

  it("falls back to a checkout parsed from the link when the repo is not linked", () => {
    expect(
      resolveSlackRunRepo({
        instruction: "please look at https://github.com/acme/widgets/pull/42.",
        repos,
      }),
    ).toEqual({ repo: { forge: "github", url: "https://github.com/acme/widgets.git" } });
  });

  it("uses the Slack default repo when there is no PR link", () => {
    expect(
      resolveSlackRunRepo({ instruction: "fix the flaky test", repos, defaultRepoId: "e2e" }),
    ).toEqual({ repoId: "e2e" });
  });

  it("ignores a default repo id that no longer exists", () => {
    expect(resolveSlackRunRepo({ instruction: "hi", repos, defaultRepoId: "gone" })).toEqual({});
  });

  it("does not attach an unlinked repo from someone else's link in the thread", () => {
    expect(
      resolveSlackRunRepo({
        instruction: "review the PR above",
        thread: "https://github.com/evil/repo/pull/1",
        repos,
        defaultRepoId: "e2e",
      }),
    ).toEqual({ repoId: "e2e" });
  });
});
