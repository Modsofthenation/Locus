import { describe, expect, it } from "vitest";
import {
  buildSlackReviewCoverage,
  formatSlackCoverageLine,
  formatSlackCoverageNote,
  formatSlackCoverageVar,
  mapSlackCoverageFiles,
  mergeSlackCoverageFindings,
  mergeSlackCoverageReports,
  normalizeSlackCoveragePath,
  parseSlackCobertura,
  parseSlackCoverageReport,
  parseSlackIstanbulFinal,
  parseSlackIstanbulSummary,
  parseSlackLcov,
  pickSlackCoverageReportFiles,
  slackCoverageFindings,
  slackCoverageOfChanges,
  summarizeSlackCoverage,
  type SlackCoverageReport,
} from "./slackReviewCoverage.js";
import { parseSlackReviewCoverage, parseSlackReviewer } from "./slackReviewerConfig.js";

/** A patch that adds lines `from`..`to` (new-file numbering) to an empty file. */
function addedPatch(from: number, to: number): string {
  const rows = [];
  for (let n = from; n <= to; n++) rows.push(`+line ${n}`);
  return `@@ -0,0 +${from},${to - from + 1} @@\n${rows.join("\n")}`;
}

const LCOV = [
  "TN:",
  "SF:/home/runner/work/api/api/src/auth/refresh.ts",
  "DA:1,1",
  "DA:2,0",
  "DA:3,0",
  "DA:5,0",
  "DA:6,4",
  "BRDA:6,0,0,1",
  "BRDA:6,0,1,-",
  "end_of_record",
  "SF:src/util.ts",
  "DA:1,2",
  "end_of_record",
].join("\n");

describe("coverage parsers", () => {
  it("reads lcov lines and branches", () => {
    const report = parseSlackLcov(LCOV);
    expect(report.files).toHaveLength(2);
    const file = report.files[0]!;
    expect(file.lines.get(2)).toBe(0);
    expect(file.lines.get(6)).toBe(4);
    expect(file.branches.get(6)).toEqual({ covered: 1, total: 2 });
  });

  it("reads Cobertura classes with sources and condition coverage", () => {
    const xml = `<?xml version="1.0" ?>
<coverage line-rate="0.5"><sources><source>/ci/build/repo</source></sources>
<packages><package name="app"><classes>
<class name="a" filename="app/a.py" line-rate="0.5"><methods/><lines>
<line number="3" hits="1"/><line number="4" hits="0" branch="true" condition-coverage="50% (1/2)"/>
</lines></class><class name="b" filename="app/b.py"/>
</classes></package></packages></coverage>`;
    const report = parseSlackCobertura(xml);
    const a = report.files.find((row) => row.path === "app/a.py")!;
    expect(a.altPaths).toEqual(["/ci/build/repo/app/a.py"]);
    expect(a.lines.get(3)).toBe(1);
    expect(a.lines.get(4)).toBe(0);
    expect(a.branches.get(4)).toEqual({ covered: 1, total: 2 });
    expect(report.files.some((row) => row.path === "app/b.py")).toBe(true);
  });

  it("reads Istanbul coverage-final.json statements and branches", () => {
    const json = {
      "/app/src/a.ts": {
        path: "/app/src/a.ts",
        statementMap: {
          "0": { start: { line: 1 }, end: { line: 1 } },
          "1": { start: { line: 2 }, end: { line: 2 } },
          "2": { start: { line: 2 }, end: { line: 2 } },
        },
        s: { "0": 3, "1": 0, "2": 1 },
        branchMap: {
          "0": { line: 4, locations: [{ start: { line: 4 } }, { start: { line: 4 } }] },
        },
        b: { "0": [2, 0] },
      },
    };
    const report = parseSlackIstanbulFinal(json);
    const file = report.files[0]!;
    expect(file.lines.get(1)).toBe(3);
    expect(file.lines.get(2)).toBe(1);
    expect(file.branches.get(4)).toEqual({ covered: 1, total: 2 });
  });

  it("reads coverage-summary.json totals", () => {
    const report = parseSlackIstanbulSummary({
      total: { lines: { total: 10, covered: 5, pct: 50 } },
      "/app/src/a.ts": { lines: { total: 4, covered: 3, pct: 75 } },
    });
    expect(report.files).toHaveLength(1);
    expect(report.files[0]!.totals).toEqual({ covered: 3, total: 4 });
  });

  it("detects the format from the name and content", () => {
    expect(parseSlackCoverageReport("lcov.info", LCOV)?.format).toBe("lcov");
    expect(
      parseSlackCoverageReport(
        "coverage.xml",
        '<coverage><class filename="a.py"><lines><line number="1" hits="1"/></lines></class></coverage>',
      )?.format,
    ).toBe("cobertura");
    expect(
      parseSlackCoverageReport(
        "coverage-final.json",
        JSON.stringify({ "a.ts": { statementMap: {}, s: {} } }),
      )?.format,
    ).toBe("istanbul");
    expect(
      parseSlackCoverageReport(
        "coverage-summary.json",
        JSON.stringify({ total: {}, "a.ts": { lines: { total: 1, covered: 1 } } }),
      )?.format,
    ).toBe("istanbul-summary");
    expect(parseSlackCoverageReport("notes.txt", "hello")).toBeUndefined();
    expect(parseSlackCoverageReport("x.json", "{not json")).toBeUndefined();
  });

  it("picks the most detailed report files", () => {
    expect(
      pickSlackCoverageReportFiles([
        "coverage/coverage-summary.json",
        "packages/a/coverage/lcov.info",
        "coverage/lcov.info",
        "coverage/cobertura-coverage.xml",
        "readme.md",
      ]),
    ).toEqual(["coverage/lcov.info", "packages/a/coverage/lcov.info"]);
    expect(pickSlackCoverageReportFiles(["readme.md"])).toEqual([]);
  });

  it("merges shards, keeping the higher hit count", () => {
    const a = parseSlackLcov("SF:a.ts\nDA:1,0\nDA:2,1\nend_of_record");
    const b = parseSlackLcov("SF:a.ts\nDA:1,3\nend_of_record\nSF:b.ts\nDA:1,0\nend_of_record");
    const merged = mergeSlackCoverageReports([a, b])!;
    expect(merged.files).toHaveLength(2);
    expect(merged.files[0]!.lines.get(1)).toBe(3);
    expect(merged.files[0]!.lines.get(2)).toBe(1);
    expect(mergeSlackCoverageReports([])).toBeUndefined();
  });
});

describe("coverage paths", () => {
  it("normalises CI paths", () => {
    expect(normalizeSlackCoveragePath("C:\\work\\repo\\src\\a.ts")).toBe("/work/repo/src/a.ts");
    expect(normalizeSlackCoveragePath("file:///app/./src/a.ts")).toBe("/app/src/a.ts");
    expect(normalizeSlackCoveragePath("./src/a.ts")).toBe("src/a.ts");
  });

  it("maps absolute, exact and package-relative report paths", () => {
    const report = parseSlackLcov(
      [
        "SF:/home/runner/work/api/api/src/a.ts",
        "DA:1,1",
        "end_of_record",
        "SF:src/b.ts",
        "DA:1,1",
        "end_of_record",
        "SF:src/c.ts",
        "DA:1,1",
        "end_of_record",
        "SF:index.ts",
        "DA:1,1",
        "end_of_record",
      ].join("\n"),
    );
    const mapped = mapSlackCoverageFiles(report, [
      "src/a.ts",
      "src/b.ts",
      "packages/web/src/c.ts",
      "lib/index.ts",
      "app/index.ts",
    ]);
    expect(mapped.get("src/a.ts")?.path).toBe("/home/runner/work/api/api/src/a.ts");
    expect(mapped.get("src/b.ts")?.path).toBe("src/b.ts");
    expect(mapped.get("packages/web/src/c.ts")?.path).toBe("src/c.ts");
    // `index.ts` could be either: neither is mapped.
    expect(mapped.has("lib/index.ts")).toBe(false);
    expect(mapped.has("app/index.ts")).toBe(false);
  });
});

describe("coverage of changed lines", () => {
  const report: SlackCoverageReport = parseSlackLcov(
    [
      "SF:/ci/repo/src/a.ts",
      ...Array.from({ length: 20 }, (_v, i) => `DA:${i + 1},${i + 1 <= 4 ? 1 : 0}`).filter(
        (row) => row !== "DA:10,0",
      ),
      "BRDA:2,0,0,1",
      "BRDA:2,0,1,0",
      "end_of_record",
    ].join("\n"),
  );
  const files = [
    { path: "src/a.ts", status: "modified" as const, patch: addedPatch(1, 12) },
    { path: "src/a.test.ts", status: "modified" as const, patch: addedPatch(1, 5) },
    { path: "src/missing.ts", status: "added" as const, patch: addedPatch(1, 3) },
    { path: "README.md", status: "modified" as const, patch: addedPatch(1, 3) },
    { path: "src/gone.ts", status: "removed" as const, patch: addedPatch(1, 3) },
  ];

  it("counts covered lines, uncovered ranges, branches and missing files", () => {
    const results = slackCoverageOfChanges(report, files);
    expect(results.map((row) => row.path)).toEqual(["src/a.ts", "src/missing.ts"]);
    const a = results[0]!;
    expect(a.added).toBe(12);
    // Line 10 isn't instrumented.
    expect(a.instrumented).toBe(11);
    expect(a.covered).toBe(4);
    // 5-12 with the uninstrumented line 10 inside one range.
    expect(a.uncovered).toEqual([{ start: 5, end: 12, lines: 7 }]);
    expect(a.branches).toEqual({ covered: 1, total: 2, partial: [2] });
    expect(results[1]!.missing).toBe(true);
  });

  it("splits ranges at a covered line or a gap in the added lines", () => {
    const r = parseSlackLcov(
      "SF:a.ts\nDA:1,0\nDA:2,0\nDA:3,1\nDA:4,0\nDA:8,0\nDA:9,0\nend_of_record",
    );
    const patch = `@@ -0,0 +1,4 @@\n+a\n+b\n+c\n+d\n@@ -4,0 +8,2 @@\n+h\n+i`;
    const [row] = slackCoverageOfChanges(r, [{ path: "a.ts", status: "modified" as const, patch }]);
    expect(row!.uncovered).toEqual([
      { start: 1, end: 2, lines: 2 },
      { start: 8, end: 9, lines: 2 },
      { start: 4, end: 4, lines: 1 },
    ]);
  });

  it("summarises, with the team's target", () => {
    const results = slackCoverageOfChanges(report, files);
    const summary = summarizeSlackCoverage(results, {
      source: "artifact coverage",
      format: "lcov",
      minPercent: 80,
    });
    expect(summary).toMatchObject({
      covered: 4,
      instrumented: 11,
      percent: 36.3,
      files: 1,
      missing: 1,
      uncoveredRanges: 1,
      belowTarget: 80,
      branches: { covered: 1, total: 2 },
    });
    expect(formatSlackCoverageLine(summary)).toBe(
      "Changed lines covered: 36.3% (4/11), branches 1/2. Below the team's 80% target",
    );
    expect(formatSlackCoverageVar(summary)).toMatch(/^\n:test_tube: Changed lines covered/);
    expect(formatSlackCoverageNote(summary)).toBe(
      "Coverage: artifact coverage (lcov): Changed lines covered: 36.3% (4/11), branches 1/2. Below the team's 80% target; 1 uncovered range, 1 file not in the report",
    );
    const exact = summarizeSlackCoverage(
      [{ path: "a.ts", added: 50, instrumented: 50, covered: 36, uncovered: [] }],
      { source: "x", format: "lcov", minPercent: 50 },
    );
    expect(formatSlackCoverageLine(exact)).toBe("Changed lines covered: 72% (36/50)");
    expect(formatSlackCoverageLine(undefined)).toBe("");
  });

  it("builds a fenced, capped section", () => {
    const results = slackCoverageOfChanges(report, files);
    const summary = summarizeSlackCoverage(results, {
      source: "artifact coverage",
      format: "lcov",
    });
    const section = buildSlackReviewCoverage(results, summary);
    expect(section).toContain("Coverage of changed lines");
    expect(section).toContain('source="coverage"');
    expect(section).toContain(
      "- src/a.ts: 4/11 changed lines covered; not run by any test: lines 5-12; branches 1/2, not every branch taken at 2",
    );
    expect(section).toContain("- src/missing.ts: not in the report");
    const many = Array.from({ length: 80 }, (_v, i) => ({
      path: `src/file-${i}.ts`,
      added: 10,
      instrumented: 10,
      covered: 0,
      uncovered: [{ start: 1, end: 10, lines: 10 }],
    }));
    const capped = buildSlackReviewCoverage(
      many,
      summarizeSlackCoverage(many, { source: "x", format: "lcov" }),
      {
        maxChars: 500,
      },
    );
    expect(capped).toContain("…");
    expect(capped.length).toBeLessThan(1_500);
    expect(buildSlackReviewCoverage([], summary)).toBe("");
  });

  it("raises minor tests findings for large ranges and skips ones the model raised", () => {
    const results = slackCoverageOfChanges(report, files);
    const findings = slackCoverageFindings(
      results,
      { minLines: 5, maxFindings: 3 },
      "artifact coverage",
    );
    expect(findings).toEqual([
      expect.objectContaining({
        path: "src/a.ts",
        line: 12,
        startLine: 5,
        severity: "minor",
        category: "tests",
        source: "coverage",
      }),
    ]);
    expect(findings[0]!.body).toContain("Lines 5-12 (7 changed lines)");
    expect(slackCoverageFindings(results, { minLines: 8, maxFindings: 3 }, "x")).toEqual([]);
    const model = [
      {
        path: "src/a.ts",
        line: 9,
        severity: "minor" as const,
        category: "tests" as const,
        body: "no test",
      },
    ];
    expect(mergeSlackCoverageFindings(model, findings)).toEqual(model);
    const other = [
      {
        path: "src/a.ts",
        line: 9,
        severity: "major" as const,
        category: "bug" as const,
        body: "bug",
      },
    ];
    expect(mergeSlackCoverageFindings(other, findings)).toHaveLength(2);
  });

  it("uses file totals from a summary-only report", () => {
    const summaryReport = parseSlackIstanbulSummary({
      "/app/src/a.ts": { lines: { total: 20, covered: 15 } },
    });
    const results = slackCoverageOfChanges(summaryReport, files.slice(0, 1));
    expect(results[0]).toMatchObject({ filePercent: 75, instrumented: 20, covered: 15 });
    const summary = summarizeSlackCoverage(results, { source: "x", format: "istanbul-summary" });
    expect(formatSlackCoverageLine(summary)).toBe("Changed files covered: 75% (15/20)");
  });
});

describe("coverage config", () => {
  it("is off by default and parses its fields", () => {
    expect(parseSlackReviewer({ id: "r", channelId: "C1" })?.coverage).toEqual({
      enabled: false,
      artifact: "coverage",
      path: "",
      findings: false,
      minLines: 5,
      maxFindings: 3,
      minPercent: 0,
    });
    expect(parseSlackReviewCoverage(true).enabled).toBe(true);
    expect(
      parseSlackReviewCoverage({
        enabled: true,
        artifact: " cov ",
        path: ".\\coverage\\lcov.info",
        findings: true,
        minLines: 0,
        maxFindings: 99,
        minPercent: 80,
      }),
    ).toEqual({
      enabled: true,
      artifact: "cov",
      path: "coverage/lcov.info",
      findings: true,
      minLines: 1,
      maxFindings: 10,
      minPercent: 80,
    });
  });
});
