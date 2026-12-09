import { describe, expect, it } from "vitest";
import {
  addSlackRuleSuggestion,
  buildSlackRuleDraftMessage,
  buildSlackRuleSection,
  clusterSlackRuleEvidence,
  formatSlackRuleSuggestionPost,
  mergeSlackRuleEvidence,
  nextSlackRuleId,
  parseSlackRuleCommand,
  parseSlackRuleDraft,
  slackRuleBranch,
  slackRuleEvidenceFrom,
  slackRuleRunDue,
  slackRuleSlug,
  slackRuleSuggestionFrom,
  SLACK_RULE_EVIDENCE_KEEP_DAYS,
  SLACK_RULE_SECTION_HEADING,
  type SlackRuleCluster,
  type SlackRuleEvidence,
} from "./slackReviewRules.js";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const DAY = 24 * 60 * 60_000;
const REPO = "github.com/acme/api";

function ev(pr: number, body: string, extra: Partial<SlackRuleEvidence> = {}): SlackRuleEvidence {
  return {
    repo: REPO,
    pr: `acme/api#${pr}`,
    path: `src/svc${pr}.ts`,
    severity: "major",
    category: "bug",
    body,
    how: "fixed",
    at: new Date(NOW - (30 - pr) * DAY).toISOString(),
    ...extra,
  };
}

describe("evidence", () => {
  it("keeps the first sentence and drops duplicates and old rows", () => {
    const rows = slackRuleEvidenceFrom(
      [
        {
          path: "a.ts",
          severity: "major",
          category: "bug",
          body: "The fetch call has no timeout set. A slow upstream hangs the worker forever.",
        },
        { path: "", severity: "nit", body: "ignored" },
      ],
      { repo: REPO, pr: "acme/api#1", how: "fixed", at: new Date(NOW).toISOString() },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.body).toBe("The fetch call has no timeout set.");
    const old = {
      ...rows[0]!,
      pr: "acme/api#0",
      at: new Date(NOW - (SLACK_RULE_EVIDENCE_KEEP_DAYS + 1) * DAY).toISOString(),
    };
    const merged = mergeSlackRuleEvidence([old, rows[0]!], [{ ...rows[0]!, how: "upvoted" }], NOW);
    expect(merged).toEqual([rows[0]]);
  });
});

describe("clusterSlackRuleEvidence", () => {
  const evidence = [
    ev(1, "The fetch call has no timeout, so a slow upstream hangs the worker."),
    ev(2, "This fetch has no timeout and can hang the request forever."),
    ev(3, "HTTP fetch without a timeout hangs when the upstream is slow."),
    ev(4, "Missing null check on the user before reading user.id."),
    ev(5, "The fetch here has no timeout.", { category: "performance" }),
    ev(6, "No timeout on this fetch call hangs the worker.", { pr: "acme/api#1" }),
  ];

  it("groups the same problem across PRs by category and wording", () => {
    const clusters = clusterSlackRuleEvidence(evidence, {
      minOccurrences: 3,
      windowDays: 60,
      now: NOW,
    });
    expect(clusters).toHaveLength(1);
    const cluster = clusters[0]!;
    expect(cluster.prs).toBe(3);
    expect(cluster.category).toBe("bug");
    expect(cluster.examples.map((row) => row.pr)).toEqual([
      "acme/api#1",
      "acme/api#3",
      "acme/api#2",
    ]);
    expect(cluster.members).toHaveLength(4);
    expect(cluster.words).toContain("timeout");
    expect(cluster.words).toContain("fetch");
  });

  it("needs minOccurrences distinct PRs inside the window", () => {
    expect(
      clusterSlackRuleEvidence(evidence, { minOccurrences: 4, windowDays: 60, now: NOW }),
    ).toEqual([]);
    expect(
      clusterSlackRuleEvidence(evidence, { minOccurrences: 3, windowDays: 7, now: NOW }),
    ).toEqual([]);
  });

  it("joins findings on the same code line even when worded differently", () => {
    const code = "await db.query(`SELECT * FROM users WHERE id = ${id}`)";
    const rows = [
      ev(1, "Interpolating the id into SQL allows injection.", {
        category: "security",
        anchor: code,
      }),
      ev(2, "Build this query with parameters.", { category: "security", anchor: code }),
      ev(3, "Untrusted input reaches the database string.", { category: "security", anchor: code }),
    ];
    expect(
      clusterSlackRuleEvidence(rows, { minOccurrences: 3, windowDays: 60, now: NOW }),
    ).toHaveLength(1);
  });

  it("leaves out a cluster that was mostly proposed already", () => {
    const [cluster] = clusterSlackRuleEvidence(evidence, {
      minOccurrences: 3,
      windowDays: 60,
      now: NOW,
    });
    const again = clusterSlackRuleEvidence(evidence, {
      minOccurrences: 3,
      windowDays: 60,
      now: NOW,
      proposed: cluster!.members,
    });
    expect(again).toEqual([]);
  });
});

const cluster: SlackRuleCluster = {
  key: "k",
  repo: REPO,
  category: "bug",
  prs: 3,
  examples: [ev(1, "The fetch call has no timeout."), ev(2, "This fetch has no timeout.")],
  members: ["m1", "m2", "m3"],
  words: ["fetch", "timeout"],
};

describe("drafts", () => {
  it("asks for the allowed kinds in order", () => {
    const message = buildSlackRuleDraftMessage(cluster, ["semgrep", "review-md"]);
    expect(message).toContain("3 different pull requests");
    expect(message).toContain("Allowed kinds, most preferred first: semgrep, review-md.");
    expect(message).not.toContain('"eslint":');
  });

  it("accepts a valid Semgrep draft in a fence", () => {
    const draft = parseSlackRuleDraft(
      'Here:\n```json\n{"kind":"semgrep","title":"Fetch needs a timeout.","rule":"Pass a signal with a timeout to every fetch.","semgrep":{"languages":["TypeScript","bogus"],"patterns":[{"pattern":"fetch($URL)"},{"pattern-not":"fetch($URL, {signal: $S})"}],"message":"fetch without a timeout can hang","severity":"error"}}\n```',
      ["semgrep", "review-md"],
    );
    expect(draft).toMatchObject({
      kind: "semgrep",
      title: "Fetch needs a timeout",
      semgrep: { languages: ["typescript"], severity: "ERROR" },
    });
  });

  it("falls back to review-md when an enforceable draft doesn't hold", () => {
    const bad =
      '{"kind":"semgrep","title":"T","rule":"Do the thing.","semgrep":{"languages":["typescript"],"patterns":[{"pattern-not":"x"}],"message":"m"}}';
    expect(parseSlackRuleDraft(bad, ["semgrep", "review-md"])?.kind).toBe("review-md");
    expect(parseSlackRuleDraft(bad, ["semgrep"])).toBeUndefined();
    const eslint =
      '{"kind":"eslint","title":"T","rule":"Do the thing.","eslint":{"selector":"CallExpression[callee.name=\'fetch\'][arguments.length=1]","message":"Pass a timeout"}}';
    expect(parseSlackRuleDraft(eslint, ["eslint"])?.eslint?.selector).toContain("fetch");
    expect(
      parseSlackRuleDraft(
        '{"kind":"eslint","title":"T","rule":"R","eslint":{"selector":"","message":"m"}}',
        ["eslint", "review-md"],
      )?.kind,
    ).toBe("review-md");
    expect(parseSlackRuleDraft("no json here", ["review-md"])).toBeUndefined();
    expect(parseSlackRuleDraft('{"kind":"review-md","rule":"R."}', ["semgrep"])).toBeUndefined();
  });
});

describe("suggestions", () => {
  it("renders a Semgrep draft as a quoted YAML file", () => {
    const draft = parseSlackRuleDraft(
      '{"kind":"semgrep","title":"Fetch needs a timeout","rule":"Pass a timeout to fetch.","semgrep":{"languages":["typescript"],"pattern":"fetch(\\"$URL\\")","message":"fetch: no timeout","severity":"WARNING"}}',
      ["semgrep"],
    )!;
    const suggestion = slackRuleSuggestionFrom(cluster, draft, {
      id: "r1",
      at: "2026-12-08T00:00:00Z",
    });
    expect(suggestion.path).toBe(".semgrep/locus-fetch-needs-a-timeout.yml");
    expect(suggestion.content).toContain('  - id: "locus-fetch-needs-a-timeout"');
    expect(suggestion.content).toContain('    pattern: "fetch(\\"$URL\\")"');
    expect(suggestion.content).toContain('    languages: ["typescript"]');
    expect(suggestion.status).toBe("pending");
  });

  it("renders review-md and eslint drafts as REVIEW.md bullets", () => {
    const md = slackRuleSuggestionFrom(
      cluster,
      { kind: "review-md", title: "Timeouts", rule: 'Give every "fetch" a timeout.' },
      { id: "r2", at: "x" },
    );
    expect(md.path).toBe("REVIEW.md");
    expect(md.content).toBe("- Give every 'fetch' a timeout (seen on acme/api#1, acme/api#2).");
    const lint = slackRuleSuggestionFrom(
      cluster,
      {
        kind: "eslint",
        title: "T",
        rule: "Give fetch a timeout.",
        eslint: { selector: "CallExpression", message: "m" },
      },
      { id: "r3", at: "x" },
    );
    expect(lint.snippet).toBe(
      '{"no-restricted-syntax":["error",{"selector":"CallExpression","message":"m"}]}',
    );
    expect(lint.content).toContain("Suggested lint rule:");
  });

  it("adds bullets to one REVIEW.md section, once each", () => {
    const first = buildSlackRuleSection(["- B."], "# Guide\n\nIntro.\n\n## Other\n\nText.\n");
    expect(first).toContain(`## Other\n\nText.\n\n${SLACK_RULE_SECTION_HEADING}`);
    const second = buildSlackRuleSection(["- A.", "- B."], first);
    expect(second.match(/- B\./g)).toHaveLength(1);
    expect(second.indexOf("- A.")).toBeLessThan(second.indexOf("- B."));
    expect(buildSlackRuleSection(["- A.", "- B."], second)).toBe(second);
    expect(buildSlackRuleSection(["- A."], undefined).startsWith("# Review guidelines\n\n")).toBe(
      true,
    );
  });

  it("bounds suggestions and remembers proposed evidence", () => {
    let state = {};
    for (let i = 0; i < 35; i++) {
      const { id, nextId } = nextSlackRuleId(state);
      state = {
        ...addSlackRuleSuggestion(state, {
          ...slackRuleSuggestionFrom(
            cluster,
            { kind: "review-md", title: `T${i}`, rule: "R." },
            { id, at: "x" },
          ),
          members: [`m${i}`],
        }),
        nextId,
      };
    }
    const s = state as ReturnType<typeof addSlackRuleSuggestion>;
    expect(s.suggestions).toHaveLength(30);
    expect(s.suggestions!.at(-1)!.id).toBe("r35");
    expect(s.proposed).toContain("m0");
  });

  it("names branches, slugs and the Slack post", () => {
    expect(slackRuleSlug("Fetch needs a timeout!")).toBe("fetch-needs-a-timeout");
    expect(slackRuleSlug("!!!")).toBe("rule");
    expect(slackRuleBranch({ title: "T" }, ["locus/review-rule-t"])).toBe("locus/review-rule-t-2");
    const post = formatSlackRuleSuggestionPost(
      slackRuleSuggestionFrom(
        cluster,
        { kind: "review-md", title: "T", rule: "R." },
        { id: "r4", at: "x" },
      ),
      "<@U1>",
    );
    expect(post).toContain("Rule suggestion r4");
    expect(post).toContain("`<@U1> add rule r4`");
    expect(slackRuleRunDue(undefined, NOW)).toBe(true);
    expect(slackRuleRunDue(new Date(NOW - DAY / 2).toISOString(), NOW)).toBe(false);
  });
});

describe("parseSlackRuleCommand", () => {
  const ids = ["U1"];
  it("reads add and dismiss with or without an id", () => {
    expect(parseSlackRuleCommand("<@U1> add rule r3", ids)).toEqual({ action: "add", id: "r3" });
    expect(parseSlackRuleCommand("<@U1> add R12 please", ids)).toEqual({
      action: "add",
      id: "r12",
    });
    expect(parseSlackRuleCommand("<@U1|locus>: dismiss rule r3.", ids)).toEqual({
      action: "dismiss",
      id: "r3",
    });
    expect(parseSlackRuleCommand("<@U1> add it", ids)).toEqual({ action: "add" });
    expect(parseSlackRuleCommand("<@U1> skip this rule", ids)).toEqual({ action: "dismiss" });
  });
  it("ignores everything else", () => {
    expect(parseSlackRuleCommand("<@U2> add rule r3", ids)).toBeUndefined();
    expect(parseSlackRuleCommand("add rule r3", ids)).toBeUndefined();
    expect(parseSlackRuleCommand("<@U1> add tests for this", ids)).toBeUndefined();
    expect(parseSlackRuleCommand("<@U1> skip docs/**", ids)).toBeUndefined();
  });
});
