import { describe, expect, it } from "vitest";
import {
  buildSlackReviewSarif,
  SLACK_SARIF_CATEGORY,
  slackSarifFingerprint,
} from "./slackReviewSarif.js";
import type { SlackPriorFinding } from "./slackReviewPrompt.js";

const finding = (over: Partial<SlackPriorFinding> = {}): SlackPriorFinding => ({
  path: "src/app.ts",
  line: 12,
  severity: "major",
  category: "bug",
  body: "Null check is missing.",
  ...over,
});

describe("slackSarifFingerprint", () => {
  it("follows the anchored code line, not the line number", () => {
    const a = finding({ anchor: "return user.name;" });
    expect(slackSarifFingerprint(a)).toBe(slackSarifFingerprint({ ...a, line: 40 }));
    expect(slackSarifFingerprint(a)).not.toBe(slackSarifFingerprint({ ...a, path: "src/b.ts" }));
  });

  it("ignores whitespace and case in the body", () => {
    expect(slackSarifFingerprint(finding({ body: "Null  check\nis missing." }))).toBe(
      slackSarifFingerprint(finding({ body: "null check is missing." })),
    );
  });
});

describe("buildSlackReviewSarif", () => {
  it("writes one result per finding with levels, regions and one rule per category", () => {
    const log = buildSlackReviewSarif({
      version: "1.2.3",
      category: "acme/api#12",
      findings: [
        {
          pr: "acme/api#12",
          prUrl: "https://github.com/acme/api/pull/12",
          id: 1,
          finding: finding(),
        },
        {
          pr: "acme/api#12",
          prUrl: "https://github.com/acme/api/pull/12",
          id: 2,
          finding: finding({
            severity: "nit",
            line: 9,
            startLine: 5,
            path: "/README.md",
            confidence: "low",
          }),
        },
        {
          pr: "acme/api#12",
          prUrl: "https://github.com/acme/api/pull/12",
          id: 3,
          finding: finding({ severity: "minor", category: undefined }),
        },
      ],
    }) as any;
    expect(log.version).toBe("2.1.0");
    const run = log.runs[0];
    expect(run.tool.driver.version).toBe("1.2.3");
    expect(run.tool.driver.rules.map((r: any) => r.id)).toEqual(["locus/bug", "locus/general"]);
    expect(run.automationDetails.id).toBe(`${SLACK_SARIF_CATEGORY}/acme/api#12/`);
    expect(run.results.map((r: any) => r.level)).toEqual(["error", "note", "warning"]);
    expect(run.results[0].locations[0].physicalLocation.region).toEqual({ startLine: 12 });
    expect(run.results[1].locations[0].physicalLocation).toEqual({
      artifactLocation: { uri: "README.md" },
      region: { startLine: 5, endLine: 9 },
    });
    expect(run.results[1].properties).toMatchObject({
      confidence: "low",
      finding: 2,
      severity: "nit",
    });
    expect(run.results[0].partialFingerprints["locusFinding/v1"]).toMatch(/^[0-9a-f]{16}$/);
  });

  it("writes an empty run when nothing is open, which closes earlier alerts", () => {
    const log = buildSlackReviewSarif({ findings: [] }) as any;
    expect(log.runs[0].results).toEqual([]);
    expect(log.runs[0].automationDetails.id).toBe(`${SLACK_SARIF_CATEGORY}/`);
  });
});
