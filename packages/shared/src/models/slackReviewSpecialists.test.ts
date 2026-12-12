import { describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewComment } from "./slackReviewer.js";
import {
  parseSlackRepoReviewConfig,
  resolveEffectiveSlackReviewer,
} from "./slackReviewerEffective.js";
import {
  buildSlackSpecialistAddendum,
  formatSlackSpecialistNote,
  mergeSlackSpecialistResults,
  parseSlackSpecialistPasses,
  parseSlackSpecialistWhen,
  slackSameFinding,
  slackSpecialistGate,
  slackSpecialistRelevantPaths,
  DEFAULT_SLACK_SPECIALIST_PASSES,
  SLACK_SPECIALIST_FOCUS,
  SLACK_SPECIALIST_PASSES,
} from "./slackReviewSpecialists.js";
import { applySlackBenchmarkOverride } from "./slackReviewBenchmark.js";

const patch = (n: number) =>
  ["@@ -1,1 +1,1 @@", ...Array.from({ length: n }, (_, i) => `+line ${i}`)].join("\n");

function finding(extra: Partial<SlackReviewComment>): SlackReviewComment {
  return {
    path: "src/auth/refresh.ts",
    line: 42,
    severity: "minor",
    confidence: "medium",
    body: "Refresh runs after logout clears the session and mints a token for a signed-out user.",
    ...extra,
  };
}

describe("specialist passes", () => {
  it("is off by default and parses its settings with bounds", () => {
    const reviewer = parseSlackReviewer({ id: "r", channelId: "C1" })!;
    expect(reviewer.specialistPasses).toBe(false);
    // The original four; iac, privacy and performance are opt-in.
    expect(reviewer.specialistPassesList).toEqual([
      "security",
      "concurrency",
      "contracts",
      "tests",
    ]);
    expect([...DEFAULT_SLACK_SPECIALIST_PASSES]).toEqual(reviewer.specialistPassesList);
    expect(parseSlackSpecialistPasses(undefined)).toEqual([...DEFAULT_SLACK_SPECIALIST_PASSES]);
    expect(reviewer.specialistWhen).toEqual({ minDiffLines: 200 });

    expect(parseSlackSpecialistPasses(["Security", "tests", "tests", "style", 3])).toEqual([
      "security",
      "tests",
    ]);
    expect(parseSlackSpecialistPasses([])).toEqual([]);
    expect(
      parseSlackSpecialistWhen({ minDiffLines: "50", maxDiffLines: -1, paths: ["auth/**", 4, ""] }),
    ).toEqual({ minDiffLines: 50, paths: ["auth/**"] });
    expect(parseSlackSpecialistWhen({})).toEqual({});
    expect(parseSlackSpecialistWhen("big")).toEqual({ minDiffLines: 200 });
  });

  it("can't be turned on by .locus/review.yml", () => {
    const repo = parseSlackRepoReviewConfig(
      ".locus/review.yml",
      "specialistPasses: true\nspecialistPassesList: [security]\nminSeverity: major\n",
    );
    expect(repo.config!.ignoredKeys).toEqual(["specialistPasses", "specialistPassesList"]);
    const base = parseSlackReviewer({ id: "r", channelId: "C1" })!;
    const resolved = resolveEffectiveSlackReviewer(base, {
      repo: { owner: "acme", repo: "api" } as never,
      repoConfig: repo.config!,
    });
    expect(resolved.reviewer.specialistPasses).toBe(false);
    expect(resolved.notes.join(" ")).toContain("`specialistPasses`");
  });

  it("is a benchmark override, so a run can measure it", () => {
    const base = parseSlackReviewer({ id: "r", channelId: "C1" })!;
    const run = applySlackBenchmarkOverride(base, {
      specialistPasses: true,
      specialistPassesList: ["security"],
      specialistWhen: {},
    });
    expect(run).toMatchObject({
      specialistPasses: true,
      specialistPassesList: ["security"],
      specialistWhen: {},
    });
  });

  it("runs only on PRs its condition picks", () => {
    const on = { specialistPasses: true, specialistWhen: { minDiffLines: 10 } };
    const small = [{ path: "src/a.ts", patch: patch(5) }];
    const big = [{ path: "src/a.ts", patch: patch(12) }];
    expect(slackSpecialistGate({ ...on, specialistPasses: false }, big)).toMatchObject({
      run: false,
      reason: "off",
    });
    expect(slackSpecialistGate(on, small)).toMatchObject({
      run: false,
      diffLines: 5,
      reason: "5 changed lines, under 10",
    });
    expect(slackSpecialistGate(on, big)).toMatchObject({ run: true, diffLines: 12 });
    // Lockfiles don't count towards the size.
    expect(
      slackSpecialistGate(on, [...small, { path: "package-lock.json", patch: patch(500) }]).run,
    ).toBe(false);
    const paths = { specialistPasses: true, specialistWhen: { paths: ["src/auth/**"] } };
    expect(slackSpecialistGate(paths, big).run).toBe(false);
    expect(slackSpecialistGate(paths, [{ path: "src/auth/x.ts", patch: patch(1) }]).run).toBe(true);
    expect(
      slackSpecialistGate(
        { specialistPasses: true, specialistPassesList: [], specialistWhen: {} },
        big,
      ),
    ).toMatchObject({ run: false, reason: "no passes chosen" });
  });

  it("parses the opt-in passes and their relevance settings", () => {
    expect(SLACK_SPECIALIST_PASSES).toEqual(
      expect.arrayContaining(["iac", "privacy", "performance"]),
    );
    expect(parseSlackSpecialistPasses(["IaC", "privacy", "Performance", "perf"])).toEqual([
      "iac",
      "privacy",
      "performance",
    ]);
    expect(
      parseSlackReviewer({ id: "r", channelId: "C1", specialistPassesList: ["iac"] })!,
    ).toMatchObject({ specialistPassesList: ["iac"] });
    expect(
      parseSlackSpecialistWhen({
        relevantOnly: false,
        passPaths: { IAC: ["deploy/**", 3, " "], privacy: [], style: ["x/**"], tests: "x" },
      }),
    ).toEqual({ relevantOnly: false, passPaths: { iac: ["deploy/**"], privacy: [] } });
    // relevantOnly true is the default and isn't stored.
    expect(parseSlackSpecialistWhen({ relevantOnly: true })).toEqual({});
    expect(slackSpecialistRelevantPaths("iac", undefined)).toContain("**/*.tf");
    expect(slackSpecialistRelevantPaths("privacy", undefined)).toBeUndefined();
    expect(slackSpecialistRelevantPaths("performance", undefined)).toBeUndefined();
    expect(slackSpecialistRelevantPaths("iac", { passPaths: { iac: [] } })).toBeUndefined();
    expect(slackSpecialistRelevantPaths("privacy", { passPaths: { privacy: ["src/**"] } })).toEqual(
      ["src/**"],
    );
    const run = applySlackBenchmarkOverride(parseSlackReviewer({ id: "r", channelId: "C1" })!, {
      specialistPasses: true,
      specialistPassesList: ["iac", "privacy"],
      specialistWhen: { relevantOnly: false },
    });
    expect(run).toMatchObject({
      specialistPassesList: ["iac", "privacy"],
      specialistWhen: { relevantOnly: false },
    });
  });

  it("runs iac only when an infra file changed", () => {
    const on = {
      specialistPasses: true,
      specialistPassesList: ["security", "iac", "privacy", "performance"] as const,
      specialistWhen: {},
    };
    const reviewer = { ...on, specialistPassesList: [...on.specialistPassesList] };
    const code = [{ path: "src/a.ts", patch: patch(3) }];
    expect(slackSpecialistGate(reviewer, code)).toMatchObject({
      run: true,
      passes: ["security", "privacy", "performance"],
      irrelevant: ["iac"],
    });
    for (const path of [
      "infra/main.tf",
      "envs/prod.tfvars",
      "deploy/k8s/api.yaml",
      "charts/api/Chart.yaml",
      "charts/api/templates/deployment.yaml",
      "Dockerfile",
      "services/api/Dockerfile.prod",
      ".github/workflows/ci.yml",
      "cdk/lib/stack.ts",
      "infra/cdk-app/bin/app.ts",
    ]) {
      expect(slackSpecialistGate(reviewer, [...code, { path, patch: patch(1) }]).passes).toContain(
        "iac",
      );
    }
    // Only iac chosen and nothing relevant: no passes, and the trace says why.
    expect(slackSpecialistGate({ ...reviewer, specialistPassesList: ["iac"] }, code)).toMatchObject(
      { run: false, passes: [], reason: "no changed file is relevant to iac" },
    );
    // relevantOnly false runs it anyway; passPaths replaces its globs.
    expect(
      slackSpecialistGate({ ...reviewer, specialistWhen: { relevantOnly: false } }, code).passes,
    ).toContain("iac");
    expect(
      slackSpecialistGate({ ...reviewer, specialistWhen: { passPaths: { iac: ["src/**"] } } }, code)
        .passes,
    ).toContain("iac");
    expect(
      slackSpecialistGate(
        { ...reviewer, specialistWhen: { passPaths: { privacy: ["db/**"] } } },
        code,
      ),
    ).toMatchObject({ passes: ["security", "performance"], irrelevant: ["iac", "privacy"] });
    // An ignored file doesn't make it relevant.
    expect(
      slackSpecialistGate({ ...reviewer, ignorePaths: ["infra/**"] }, [
        ...code,
        { path: "infra/main.tf", patch: patch(1) },
      ]).irrelevant,
    ).toEqual(["iac"]);
    // The original four have no relevance globs, so they behave as before.
    expect(
      slackSpecialistGate(
        { specialistPasses: true, specialistPassesList: [...DEFAULT_SLACK_SPECIALIST_PASSES] },
        [{ path: "src/a.ts", patch: patch(300) }],
      ),
    ).toEqual({ run: true, passes: [...DEFAULT_SLACK_SPECIALIST_PASSES], diffLines: 300 });
  });

  it("gives each new pass its focus", () => {
    expect(buildSlackSpecialistAddendum("iac")).toContain("force_destroy");
    expect(SLACK_SPECIALIST_FOCUS.iac).toContain("0.0.0.0/0");
    expect(SLACK_SPECIALIST_FOCUS.iac).toContain("unpinned images and actions");
    expect(buildSlackSpecialistAddendum("privacy")).toContain("analytics or telemetry events");
    expect(SLACK_SPECIALIST_FOCUS.privacy).toContain("third parties");
    expect(buildSlackSpecialistAddendum("performance")).toContain("N+1 queries");
    expect(SLACK_SPECIALIST_FOCUS.performance).toContain("cache invalidation");
    for (const pass of SLACK_SPECIALIST_PASSES) {
      expect(buildSlackSpecialistAddendum(pass)).toContain(
        `you look only at ${SLACK_SPECIALIST_FOCUS[pass]}`,
      );
    }
  });

  it("names the focus in the user message addendum", () => {
    const text = buildSlackSpecialistAddendum("concurrency");
    expect(text).toContain("races");
    expect(text).toContain("Leave out risk, walkthrough, test_plan");
  });

  it("treats findings on the same lines with similar text as one", () => {
    const a = finding({});
    expect(
      slackSameFinding(
        a,
        finding({
          body: "Logout clears the session but refresh still mints a token for a signed-out user.",
        }),
      ),
    ).toBe(true);
    // Same place and category, different words.
    expect(
      slackSameFinding(
        finding({ category: "security" }),
        finding({ category: "security", body: "Authorization bypass here." }),
      ),
    ).toBe(true);
    expect(slackSameFinding(a, finding({ path: "src/other.ts" }))).toBe(false);
    expect(slackSameFinding(a, finding({ line: 60 }))).toBe(false);
    expect(
      slackSameFinding(
        a,
        finding({ line: 44, body: "Name the retry limit constant here please." }),
      ),
    ).toBe(false);
    // A range overlapping the line counts as the same place.
    expect(slackSameFinding(a, finding({ startLine: 40, line: 43, body: a.body }))).toBe(true);
  });

  it("merges passes: one finding per concern, highest severity, agreement raises confidence", () => {
    const main = {
      verdict: "comment" as const,
      summary: "Main summary.",
      comments: [finding({ severity: "minor", confidence: "low" })],
      previous: [{ id: 1, resolved: true }],
      triage: { risk: { level: "high" as const } },
    };
    const merged = mergeSlackSpecialistResults(main, [
      {
        pass: "security",
        result: {
          verdict: "request_changes",
          summary: "Security summary.",
          comments: [
            finding({
              severity: "major",
              confidence: "medium",
              category: "security",
              suggestion: "fix()",
            }),
            finding({
              path: "src/keys.ts",
              line: 3,
              body: "Secret logged in plain text on every request path.",
            }),
          ],
        },
      },
      {
        pass: "concurrency",
        result: { verdict: "comment", summary: "", comments: [] },
      },
    ]);
    expect(merged.agreed).toBe(1);
    expect(merged.merged).toBe(1);
    expect(merged.result.summary).toBe("Main summary.");
    expect(merged.result.previous).toEqual([{ id: 1, resolved: true }]);
    expect(merged.result.triage).toEqual({ risk: { level: "high" } });
    expect(merged.result.verdict).toBe("request_changes");
    expect(merged.result.comments).toHaveLength(2);
    const [same, other] = merged.result.comments;
    expect(same).toMatchObject({
      severity: "major",
      // medium (best of the two) raised one level by two passes agreeing
      confidence: "high",
      category: "security",
      suggestion: "fix()",
      passes: ["main", "security"],
    });
    expect(other!.passes).toEqual(["security"]);
  });

  it("does not raise confidence when one pass repeats itself", () => {
    const merged = mergeSlackSpecialistResults({ verdict: "comment", summary: "", comments: [] }, [
      {
        pass: "tests",
        result: {
          verdict: "comment",
          summary: "",
          comments: [finding({ confidence: "low" }), finding({ confidence: "low", line: 43 })],
        },
      },
    ]);
    expect(merged.agreed).toBe(0);
    expect(merged.result.comments).toEqual([
      expect.objectContaining({ confidence: "low", passes: ["tests"] }),
    ]);
  });

  it("summarises the passes for the usage line", () => {
    expect(formatSlackSpecialistNote({ ran: ["security", "tests", "contracts"] })).toBe(
      "3 specialist passes",
    );
    expect(
      formatSlackSpecialistNote({
        ran: ["security", "tests"],
        failed: ["tests"],
        skipped: ["contracts"],
        capped: true,
      }),
    ).toBe("1 specialist pass (tests failed; contracts skipped at the cost cap)");
  });
});
