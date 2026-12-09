import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "./slackReviewer.js";
import { slackReviewerNeededScopes } from "./slackReviewerHealth.js";
import {
  buildSlackVisualInspectMessage,
  expandSlackGlobBraces,
  formatSlackVisualNote,
  formatSlackVisualRoutesText,
  parseSlackVisualInspectResult,
  parseSlackVisualRoutesText,
  pickSlackVisualDeploymentUrl,
  slackBranchSlug,
  slackVisualCheckHealth,
  slackVisualPreviewFromTemplate,
  slackVisualRouteUrl,
  slackVisualRoutes,
  slackVisualUiFiles,
  slackVisualUrlProblem,
} from "./slackReviewVisual.js";

describe("expandSlackGlobBraces", () => {
  it("expands alternatives, nested ones and leaves bad braces alone", () => {
    expect(expandSlackGlobBraces("**/*.{tsx,css}")).toEqual(["**/*.tsx", "**/*.css"]);
    expect(expandSlackGlobBraces("src/{a,b/{c,d}}/x")).toEqual([
      "src/a/x",
      "src/b/c/x",
      "src/b/d/x",
    ]);
    expect(expandSlackGlobBraces("src/{a")).toEqual(["src/{a"]);
    expect(expandSlackGlobBraces("plain/*.ts")).toEqual(["plain/*.ts"]);
  });
});

describe("slackVisualUiFiles and slackVisualRoutes", () => {
  const files = [
    { path: "src/pages/settings/Billing.tsx" },
    { path: "src/components/Button.css" },
    { path: "src/api/server.ts" },
    { path: "src/pages/Old.tsx", status: "removed" },
  ];

  it("keeps changed UI files only", () => {
    expect(slackVisualUiFiles(files, ["**/*.{tsx,jsx,css}"])).toEqual([
      "src/pages/settings/Billing.tsx",
      "src/components/Button.css",
    ]);
  });

  it("maps files to routes, falls back to / and caps", () => {
    const ui = ["src/pages/settings/Billing.tsx", "src/components/Button.css"];
    const routes = { "src/pages/settings/**": ["/settings", "/settings/billing"] };
    expect(slackVisualRoutes(ui, routes, 5)).toEqual([
      { path: "/settings", files: ["src/pages/settings/Billing.tsx"] },
      { path: "/settings/billing", files: ["src/pages/settings/Billing.tsx"] },
      { path: "/", files: ["src/components/Button.css"] },
    ]);
    expect(slackVisualRoutes(ui, routes, 1)).toHaveLength(1);
    expect(slackVisualRoutes(["a.css", "b.css"], {}, 3)).toEqual([
      { path: "/", files: ["a.css", "b.css"] },
    ]);
  });
});

describe("routes text", () => {
  it("round-trips Settings' lines", () => {
    const routes = parseSlackVisualRoutesText(
      "src/pages/settings/** = /settings, /settings/billing\nbad line\nsrc/x.tsx = nope\n",
    );
    expect(routes).toEqual({ "src/pages/settings/**": ["/settings", "/settings/billing"] });
    expect(formatSlackVisualRoutesText(routes)).toBe(
      "src/pages/settings/** = /settings, /settings/billing",
    );
  });
});

describe("preview URL", () => {
  it("fills a template and refuses a missing field or unsafe result", () => {
    expect(
      slackVisualPreviewFromTemplate("https://pr-{number}.preview.acme.dev/{shortSha}", {
        number: 42,
        sha: "abcdef1234",
      }),
    ).toBe("https://pr-42.preview.acme.dev/abcdef1");
    expect(
      slackVisualPreviewFromTemplate("https://{branchSlug}.acme.dev", {
        number: 1,
        branch: "Feat/New_UI",
      }),
    ).toBe("https://feat-new-ui.acme.dev");
    expect(slackVisualPreviewFromTemplate("https://{branch}.acme.dev", { number: 1 })).toBe(
      undefined,
    );
    expect(slackVisualPreviewFromTemplate("http://localhost:{number}", { number: 3000 })).toBe(
      undefined,
    );
    expect(slackBranchSlug("--A b--")).toBe("a-b");
  });

  it("picks the newest successful preview deployment of the head", () => {
    const url = pickSlackVisualDeploymentUrl(
      [
        {
          id: 1,
          sha: "abc123",
          environment: "Production",
          statuses: [{ state: "success", environmentUrl: "https://acme.dev" }],
        },
        {
          id: 2,
          sha: "abc123",
          environment: "Preview",
          statuses: [
            {
              state: "success",
              environmentUrl: "https://old.vercel.app",
              createdAt: "2026-01-01T00:00:00Z",
            },
            {
              state: "success",
              environmentUrl: "https://new.vercel.app",
              createdAt: "2026-01-02T00:00:00Z",
            },
            {
              state: "failure",
              environmentUrl: "https://bad.vercel.app",
              createdAt: "2026-01-03T00:00:00Z",
            },
          ],
        },
        {
          id: 3,
          sha: "other",
          environment: "Preview",
          statuses: [{ state: "success", environmentUrl: "https://wrong.vercel.app" }],
        },
      ],
      "abc123",
    );
    expect(url).toBe("https://new.vercel.app");
    expect(pickSlackVisualDeploymentUrl([], "abc")).toBeUndefined();
    expect(
      pickSlackVisualDeploymentUrl([
        {
          id: 1,
          environment: "qa",
          statuses: [{ state: "success", targetUrl: "http://10.0.0.5" }],
        },
      ]),
    ).toBeUndefined();
  });
});

describe("slackVisualUrlProblem", () => {
  it("allows public http(s) and refuses local, private and odd URLs", () => {
    expect(slackVisualUrlProblem("https://pr-1.vercel.app/x")).toBeUndefined();
    for (const bad of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "http://localhost:7420",
      "http://127.0.0.1",
      "http://192.168.1.4",
      "http://172.20.0.1",
      "http://169.254.169.254/latest",
      "http://[::1]/",
      "http://[fd00::1]/",
      "http://box.internal",
      "https://user:pw@acme.dev",
      "not a url",
    ]) {
      expect(slackVisualUrlProblem(bad), bad).toBeTruthy();
    }
  });

  it("joins routes under the base's path", () => {
    expect(slackVisualRouteUrl("https://acme.dev/app/", "/settings?tab=2")).toBe(
      "https://acme.dev/app/settings?tab=2",
    );
    expect(slackVisualRouteUrl("https://acme.dev", "/")).toBe("https://acme.dev/");
    expect(slackVisualRouteUrl("http://127.0.0.1", "/")).toBeUndefined();
  });
});

describe("inspect call", () => {
  const images = [
    { route: "/settings", width: 1280, compare: true, files: ["src/pages/Settings.tsx"] },
    { route: "/", width: 390, compare: false, files: ["src/App.css"] },
  ];

  it("describes each image", () => {
    const text = buildSlackVisualInspectMessage(images, {
      owner: "acme",
      repo: "web",
      number: 7,
      title: "New settings",
    });
    expect(text).toContain("acme/web#7: New settings");
    expect(text).toContain("1. /settings at 1280px, before | after");
    expect(text).toContain("2. / at 390px, after only (changed: src/App.css)");
  });

  it("turns the reply into findings and skips bad rows", () => {
    const findings = parseSlackVisualInspectResult(
      'Here: {"findings":[{"image":2,"severity":"major","confidence":"high","body":"Header overlaps the menu"},{"image":9,"body":"x"},{"image":1,"severity":"blocker","body":"Button text cut off"},{"image":1}]}',
      images,
    );
    expect(findings).toEqual([
      {
        path: "src/App.css",
        line: 0,
        severity: "major",
        confidence: "high",
        category: "bug",
        body: "Visual (/ at 390px): Header overlaps the menu",
        source: "visual-check",
      },
      expect.objectContaining({ path: "src/pages/Settings.tsx", severity: "minor" }),
    ]);
    expect(parseSlackVisualInspectResult('{"findings":[]}', images)).toEqual([]);
    expect(() => parseSlackVisualInspectResult("nothing", images)).toThrow();
  });
});

describe("formatSlackVisualNote and health", () => {
  it("summarises a run", () => {
    expect(formatSlackVisualNote(undefined)).toBe("");
    expect(
      formatSlackVisualNote({ shots: [], posted: 0, findings: 0, skipped: "no preview" }),
    ).toBe("visual check skipped: no preview");
    expect(
      formatSlackVisualNote({
        shots: [
          { route: "/", width: 1280, preview: true, base: true },
          { route: "/", width: 390, preview: true, base: false },
          { route: "/x", width: 1280, preview: false, base: false, error: "timeout" },
        ],
        posted: 2,
        findings: 1,
      }),
    ).toBe("visual check: 1 route, 1 finding, 1 screenshot failed");
  });

  it("warns without Chrome or with a CLI agent", () => {
    const reviewer = parseSlackReviewer({ id: "r", channelId: "C1", visualCheck: true })!;
    expect(slackVisualCheckHealth(reviewer, { chrome: false })[0]?.status).toBe("warn");
    expect(slackVisualCheckHealth(reviewer, { chrome: true, cliModel: true })[0]?.detail).toContain(
      "CLI agent",
    );
    expect(slackVisualCheckHealth(reviewer, { chrome: true })[0]?.status).toBe("ok");
    const off = parseSlackReviewer({ id: "r", channelId: "C1" })!;
    expect(slackVisualCheckHealth(off, { chrome: false })).toEqual([]);
    expect(slackReviewerNeededScopes(reviewer).map((row) => row.scope)).toContain("files:write");
    expect(slackReviewerNeededScopes(off).map((row) => row.scope)).not.toContain("files:write");
  });
});
