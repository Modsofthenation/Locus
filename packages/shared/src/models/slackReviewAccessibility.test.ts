import { describe, expect, it } from "vitest";
import {
  diffSlackA11yIssues,
  flattenSlackA11yViolations,
  formatSlackA11yLine,
  formatSlackA11yNote,
  formatSlackA11yTarget,
  formatSlackA11yWcag,
  parseSlackReviewAccessibility,
  selectSlackA11yFindings,
  slackA11yFixLine,
  slackA11yIssueFile,
  SLACK_REVIEW_ACCESSIBILITY_DEFAULT,
  type SlackA11yPageScan,
  type SlackAxeViolation,
} from "./slackReviewAccessibility.js";
import { parseSlackReviewVisualCheck } from "./slackReviewer.js";

const contrast = (target: string, impact = "serious", html = ""): SlackAxeViolation => ({
  id: "color-contrast",
  impact,
  help: "Elements must meet minimum color contrast ratio thresholds",
  helpUrl: "https://dequeuniversity.com/rules/axe/4.14/color-contrast",
  tags: ["cat.color", "wcag2aa", "wcag143"],
  nodes: [
    {
      target: [target],
      html,
      failureSummary:
        "Fix any of the following:\n  Element has insufficient color contrast of 2.1 (foreground #aaa, background #fff)",
    },
  ],
});

const label: SlackAxeViolation = {
  id: "label",
  impact: "critical",
  help: "Form elements must have labels",
  helpUrl: "https://dequeuniversity.com/rules/axe/4.14/label",
  tags: ["wcag2a", "wcag412", "wcag131"],
  nodes: [{ target: ["#email"], html: '<input id="email">' }],
};

const region: SlackAxeViolation = {
  id: "region",
  impact: "moderate",
  help: "All page content should be contained by landmarks",
  tags: ["best-practice"],
  nodes: [{ target: ["body > div"] }],
};

describe("parseSlackReviewAccessibility", () => {
  it("defaults off, accepts true, clamps and cleans", () => {
    expect(parseSlackReviewAccessibility(undefined)).toEqual(SLACK_REVIEW_ACCESSIBILITY_DEFAULT);
    expect(parseSlackReviewAccessibility(true).enabled).toBe(true);
    expect(
      parseSlackReviewAccessibility({
        enabled: true,
        minImpact: "loud",
        maxFindings: 99,
        rules: { disable: ["Region", "region", "bad id!", 3] },
      }),
    ).toEqual({
      enabled: true,
      minImpact: "serious",
      maxFindings: 20,
      rules: { disable: ["region"] },
    });
    expect(parseSlackReviewAccessibility({ minImpact: "minor", maxFindings: 0 })).toMatchObject({
      minImpact: "minor",
      maxFindings: 1,
    });
  });

  it("rides on visualCheck", () => {
    expect(parseSlackReviewVisualCheck(undefined).accessibility.enabled).toBe(false);
    const check = parseSlackReviewVisualCheck({ enabled: true, accessibility: { enabled: true } });
    expect(check.accessibility).toMatchObject({
      enabled: true,
      minImpact: "serious",
      maxFindings: 5,
    });
  });
});

describe("formatting axe results", () => {
  it("joins targets, reads WCAG tags and the fix line", () => {
    expect(formatSlackA11yTarget(["iframe", ["my-el", "button"]])).toBe(
      "iframe | my-el >>> button",
    );
    expect(formatSlackA11yWcag(["wcag2aa", "wcag143"])).toBe("WCAG 2 AA 1.4.3");
    expect(formatSlackA11yWcag(["wcag2a", "wcag21aa", "wcag1410"])).toBe("WCAG 2.1 AA 1.4.10");
    expect(formatSlackA11yWcag(["best-practice"])).toBe("best practice");
    expect(formatSlackA11yWcag([])).toBe("");
    expect(slackA11yFixLine("Fix all of the following:\n  Add a label\n  Other", "help")).toBe(
      "Add a label",
    );
    expect(slackA11yFixLine(undefined, "Form elements must have labels")).toBe(
      "Form elements must have labels",
    );
  });

  it("flattens nodes at the floor, skipping disabled rules", () => {
    const rows = flattenSlackA11yViolations(
      [contrast(".a"), label, region],
      { route: "/", width: 1280 },
      { floor: "serious", disable: ["label"] },
    );
    expect(rows.map((row) => row.rule)).toEqual(["color-contrast"]);
    expect(rows[0]).toMatchObject({
      impact: "serious",
      target: ".a",
      wcag: "WCAG 2 AA 1.4.3",
      fix: "Element has insufficient color contrast of 2.1 (foreground #aaa, background #fff)",
    });
  });
});

describe("diffSlackA11yIssues", () => {
  it("keeps head issues the base hasn't got, once per route, rule and selector", () => {
    const page = { route: "/settings", width: 1280 };
    const opts = { floor: "minor" as const, disable: [] };
    const head = [
      ...flattenSlackA11yViolations([contrast(".old"), contrast(".new"), label], page, opts),
      ...flattenSlackA11yViolations([contrast(".new")], { ...page, width: 390 }, opts),
    ];
    const base = flattenSlackA11yViolations([contrast(".old")], { ...page, width: 390 }, opts);
    expect(diffSlackA11yIssues(head, base).map((row) => `${row.rule} ${row.target}`)).toEqual([
      "color-contrast .new",
      "label #email",
    ]);
  });
});

describe("slackA11yIssueFile", () => {
  it("maps an element to a changed component by its class, id or selector", () => {
    const files = ["src/components/SaveButton.tsx", "src/components/Button.tsx", "src/x/index.tsx"];
    expect(slackA11yIssueFile({ target: "div > .save-button__label", html: "" }, files)).toBe(
      "src/components/SaveButton.tsx",
    );
    expect(slackA11yIssueFile({ target: "button", html: '<button class="button">' }, files)).toBe(
      undefined,
    );
    expect(
      slackA11yIssueFile({ target: "#z", html: '<div data-testid="save_button-row">' }, files),
    ).toBe("src/components/SaveButton.tsx");
  });
});

describe("selectSlackA11yFindings", () => {
  const routes = [{ path: "/settings", files: ["src/pages/Settings.tsx"] }];

  it("reports only new issues when the base was scanned", () => {
    const scans: SlackA11yPageScan[] = [
      { route: "/settings", width: 1280, side: "preview", violations: [contrast(".old"), label] },
      { route: "/settings", width: 1280, side: "base", violations: [contrast(".old")] },
    ];
    const out = selectSlackA11yFindings({
      scans,
      routes,
      check: { ...SLACK_REVIEW_ACCESSIBILITY_DEFAULT, enabled: true },
    });
    expect(out.record).toMatchObject({
      pages: 1,
      failed: 0,
      compared: true,
      scope: "new",
      issues: 1,
      existing: 1,
      reported: 1,
      byImpact: { critical: 1 },
    });
    expect(out.comments).toEqual([
      expect.objectContaining({
        path: "src/pages/Settings.tsx",
        line: 0,
        severity: "major",
        category: "bug",
        source: "visual-check",
        body: expect.stringContaining(
          "Accessibility (/settings at 1280px, critical): Form elements must have labels on `#email`. Fix: Form elements must have labels (WCAG 2 A 4.1.2 1.3.1, https://dequeuniversity.com/rules/axe/4.14/label)",
        ),
      }),
    ]);
    expect(formatSlackA11yLine(out.record)).toBe(
      "\n:wheelchair: *Accessibility:* 1 new critical issue",
    );
    expect(formatSlackA11yNote(out.record)).toBe("accessibility: 1 new issue");
  });

  it("without a base, keeps changed components, else serious and up, and caps", () => {
    const many = Array.from({ length: 7 }, (_, i) => contrast(`.x${i}`));
    const routesTwo = [{ path: "/", files: ["src/A.tsx", "src/ProfileCard.tsx"] }];
    const all = selectSlackA11yFindings({
      scans: [{ route: "/", width: 390, side: "preview", violations: [...many, region] }],
      routes: routesTwo,
      check: { ...SLACK_REVIEW_ACCESSIBILITY_DEFAULT, enabled: true, minImpact: "minor" },
    });
    expect(all.record).toMatchObject({ compared: false, scope: "all", issues: 7, reported: 5 });
    expect(all.comments[0]!.path).toBe("");
    expect(formatSlackA11yLine(all.record)).toBe(
      "\n:wheelchair: *Accessibility:* 7 serious issues, 5 shown",
    );

    const mapped = selectSlackA11yFindings({
      scans: [
        {
          route: "/",
          width: 390,
          side: "preview",
          violations: [...many, contrast(".profile-card h2", "critical")],
        },
      ],
      routes: routesTwo,
      check: { ...SLACK_REVIEW_ACCESSIBILITY_DEFAULT, enabled: true },
    });
    expect(mapped.record).toMatchObject({ scope: "changed-components", issues: 1 });
    expect(mapped.comments[0]!.path).toBe("src/ProfileCard.tsx");
    expect(formatSlackA11yLine(mapped.record)).toBe(
      "\n:wheelchair: *Accessibility:* 1 critical issue in changed components",
    );
  });

  it("counts failed pages and says nothing when nothing is new", () => {
    const out = selectSlackA11yFindings({
      scans: [
        { route: "/settings", width: 1280, side: "preview", violations: [contrast(".a")] },
        { route: "/settings", width: 1280, side: "base", violations: [contrast(".a")] },
        { route: "/settings", width: 390, side: "preview", error: "axe timed out" },
      ],
      routes,
      check: { ...SLACK_REVIEW_ACCESSIBILITY_DEFAULT, enabled: true },
    });
    expect(out.comments).toEqual([]);
    expect(formatSlackA11yLine(out.record)).toBe("");
    expect(formatSlackA11yNote(out.record)).toBe(
      "accessibility: no new issues, 1 page not scanned",
    );
    expect(formatSlackA11yNote({ ...out.record, skipped: "no screenshot" })).toBe(
      "accessibility skipped: no screenshot",
    );
  });

  it("lists several impacts", () => {
    const out = selectSlackA11yFindings({
      scans: [
        { route: "/settings", width: 1280, side: "preview", violations: [contrast(".a"), label] },
        { route: "/settings", width: 1280, side: "base", violations: [] },
      ],
      routes,
      check: { ...SLACK_REVIEW_ACCESSIBILITY_DEFAULT, enabled: true },
    });
    expect(out.comments.map((row) => row.body.slice(0, 41))).toEqual([
      "Accessibility (/settings at 1280px, criti",
      "Accessibility (/settings at 1280px, serio",
    ]);
    expect(formatSlackA11yLine(out.record)).toBe(
      "\n:wheelchair: *Accessibility:* 2 new issues (1 critical, 1 serious)",
    );
  });
});
