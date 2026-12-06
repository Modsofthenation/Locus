import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "./slackReviewer.js";
import {
  codeownersPatternMatches,
  codeownersRuleFor,
  formatSlackSuggestedReviewers,
  isSlackReviewBot,
  parseCodeowners,
  parseSlackReviewHistory,
  slackLoginFromEmail,
  suggestSlackReviewers,
} from "./slackReviewOwners.js";

describe("CODEOWNERS", () => {
  it("parses rules, skipping comments, blank lines and unsupported patterns", () => {
    const rules = parseCodeowners(
      [
        "# Owners",
        "*       @acme/core",
        "",
        "/src/auth/**  @alice @acme/security  # auth",
        "docs/   docs@acme.com",
        "!vendor @nobody",
        "\\#notes.md @bob",
        "/generated/",
      ].join("\n"),
    );
    expect(rules).toEqual([
      { pattern: "*", owners: ["@acme/core"], line: 2 },
      { pattern: "/src/auth/**", owners: ["@alice", "@acme/security"], line: 4 },
      { pattern: "docs/", owners: ["docs@acme.com"], line: 5 },
      { pattern: "#notes.md", owners: ["@bob"], line: 7 },
      { pattern: "/generated/", owners: [], line: 8 },
    ]);
  });

  it("matches patterns the way GitHub does", () => {
    const m = codeownersPatternMatches;
    expect(m("*", "a/b/c.ts")).toBe(true);
    expect(m("*.js", "src/x/app.js")).toBe(true);
    expect(m("*.js", "src/x/app.ts")).toBe(false);
    // Anchored at the root by a leading slash, or by a slash inside.
    expect(m("/build/logs/", "build/logs/a.log")).toBe(true);
    expect(m("/build/logs/", "x/build/logs/a.log")).toBe(false);
    expect(m("docs/*", "docs/getting-started.md")).toBe(true);
    expect(m("docs/*", "docs/build-app/troubleshooting.md")).toBe(false);
    expect(m("docs/*", "x/docs/a.md")).toBe(false);
    // A bare folder name matches that folder at any depth, with everything under it.
    expect(m("apps/", "apps/web/index.ts")).toBe(true);
    expect(m("apps/", "packages/apps/x.ts")).toBe(true);
    expect(m("apps/", "apps")).toBe(false);
    expect(m("logs", "deep/logs/x.txt")).toBe(true);
    expect(m("**/logs", "a/b/logs/x")).toBe(true);
    expect(m("/src/auth/**", "src/auth/refresh.ts")).toBe(true);
    expect(m("/src/auth/**", "src/authz/x.ts")).toBe(false);
    expect(m("src/a?.ts", "src/ab.ts")).toBe(true);
    expect(m("src/a.ts", "src/axts")).toBe(false);
  });

  it("lets the last matching rule win, and a rule without owners unowns", () => {
    const rules = parseCodeowners(
      ["*  @acme/core", "/src/auth/**  @alice", "/src/auth/legacy/"].join("\n"),
    );
    expect(codeownersRuleFor(rules, "README.md")!.owners).toEqual(["@acme/core"]);
    expect(codeownersRuleFor(rules, "src/auth/refresh.ts")!.owners).toEqual(["@alice"]);
    expect(codeownersRuleFor(rules, "src/auth/legacy/x.ts")!.owners).toEqual([]);
  });
});

describe("suggested reviewers", () => {
  const log = [
    "\x1eAlice Doe\x1f1234+alice@users.noreply.github.com\x1f2026-11-30T10:00:00Z",
    "",
    "src/http/retry.ts",
    "\x1edependabot[bot]\x1f49699333+dependabot[bot]@users.noreply.github.com\x1f2026-11-29T10:00:00Z",
    "",
    "src/http/retry.ts",
    "\x1eCarol\x1fcarol@acme.com\x1f2026-11-28T10:00:00Z",
    "",
    "src/http/retry.ts",
    "src/auth/refresh.ts",
    "\x1ePat Author\x1fpat@users.noreply.github.com\x1f2026-11-27T10:00:00Z",
    "",
    "src/auth/refresh.ts",
    "",
  ].join("\n");

  it("reads git log output and recognises bots and no-reply logins", () => {
    const commits = parseSlackReviewHistory(log);
    expect(commits).toHaveLength(4);
    expect(commits[0]).toEqual({
      name: "Alice Doe",
      email: "1234+alice@users.noreply.github.com",
      at: "2026-11-30T10:00:00Z",
      paths: ["src/http/retry.ts"],
    });
    expect(slackLoginFromEmail("1234+alice@users.noreply.github.com")).toBe("alice");
    expect(slackLoginFromEmail("pat@users.noreply.github.com")).toBe("pat");
    expect(slackLoginFromEmail("carol@acme.com")).toBeUndefined();
    expect(isSlackReviewBot("dependabot[bot]")).toBe(true);
    expect(isSlackReviewBot("deploy-bot")).toBe(true);
    expect(isSlackReviewBot("renovate")).toBe(true);
    expect(isSlackReviewBot("Bob Botham")).toBe(false);
  });

  it("puts code owners first, then recent authors, leaving out the author and bots", () => {
    const rows = suggestSlackReviewers({
      changedPaths: ["src/auth/refresh.ts", "src/http/retry.ts"],
      codeowners: parseCodeowners(["*  @acme/core", "/src/auth/**  @pat @dave"].join("\n")),
      history: parseSlackReviewHistory(log),
      prAuthor: "Pat",
      authorSlackIds: { dave: "U0DAVE", alice: "U0ALICE" },
    });
    expect(rows).toEqual([
      { name: "dave", login: "dave", slackId: "U0DAVE", reason: "owns `/src/auth/**`" },
      { name: "acme/core", reason: "owns `*`" },
      { name: "Carol", reason: "changed 2 of these files recently" },
    ]);
  });

  it("suggests from history alone, newest author first on a tie", () => {
    const rows = suggestSlackReviewers({
      changedPaths: ["src/http/retry.ts"],
      history: parseSlackReviewHistory(log),
      prAuthor: "someone",
      authorSlackIds: { alice: "U0ALICE" },
    });
    expect(rows.map((row) => row.name)).toEqual(["alice", "Carol"]);
    expect(rows[0]).toMatchObject({ slackId: "U0ALICE", reason: "last changed `retry.ts`" });
    expect(suggestSlackReviewers({ changedPaths: ["a.ts"] })).toEqual([]);
  });

  it("renders names, mentions only when asked, and nothing when off", () => {
    const rows = [
      { name: "alice", login: "alice", slackId: "U0ALICE", reason: "owns `src/**`" },
      { name: "<b>", reason: "last changed `x.ts`" },
    ];
    expect(formatSlackSuggestedReviewers(rows, "names")).toBe(
      "\n:busts_in_silhouette: Suggested reviewers: alice (owns `src/**`), &lt;b&gt; (last changed `x.ts`)",
    );
    expect(formatSlackSuggestedReviewers(rows, "mention")).toContain("<@U0ALICE> (owns `src/**`)");
    expect(formatSlackSuggestedReviewers(rows, "off")).toBe("");
    expect(formatSlackSuggestedReviewers([], "names")).toBe("");
  });

  it("defaults to names and accepts only known modes", () => {
    expect(parseSlackReviewer({ id: "r", channelId: "C1" })!.suggestReviewers).toBe("names");
    expect(
      parseSlackReviewer({ id: "r", channelId: "C1", suggestReviewers: "mention" })!
        .suggestReviewers,
    ).toBe("mention");
    expect(
      parseSlackReviewer({ id: "r", channelId: "C1", suggestReviewers: "loud" })!.suggestReviewers,
    ).toBe("names");
  });
});
