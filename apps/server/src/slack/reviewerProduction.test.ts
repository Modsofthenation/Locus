import { describe, expect, it } from "vitest";
import {
  SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT,
  SLACK_REVIEW_PROVE_DEFAULT,
  type IntegrationAccount,
  type SlackReviewer,
  type SlackReviewSeverity,
} from "@locus/shared";
import {
  applyProductionStrictness,
  productionStrict,
  readProductionContext,
} from "./reviewerProduction.js";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const sentry = {
  id: "s",
  kind: "sentry",
  baseUrl: "https://sentry.io",
  token: "t",
} as IntegrationAccount;
const incidentio = {
  id: "i",
  kind: "incidentio",
  baseUrl: "https://api.incident.io",
  token: "k",
} as IntegrationAccount;
const files = [
  { path: "src/auth/refresh.ts", status: "modified", patch: "+a\n+b" },
  { path: "README.md", status: "modified", patch: "+x" },
];
const pr = { owner: "acme", repo: "payments" };

function reviewer(over: Partial<SlackReviewer["productionContext"]> = {}) {
  return {
    ignorePaths: [],
    productionContext: { ...SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT, ...over },
  };
}

const ISSUES = JSON.stringify({
  org: "acme",
  issues: [
    {
      shortId: "PAY-1A2",
      title: "TypeError: Cannot read 'id' of null",
      culprit: "refreshSession",
      count: "3104",
      userCount: 212,
      lastSeen: "2026-12-06T10:00:00Z",
      project: "api",
      metadata: { filename: "src/auth/refresh.ts" },
    },
  ],
});
const INCIDENTS = JSON.stringify({
  incidents: [
    {
      reference: "INC-7",
      name: "Login outage",
      summary: "refresh.ts threw after deploy",
      created_at: "2026-12-04T12:00:00Z",
    },
  ],
});

function client(answers: Partial<Record<"sentry_search" | "incidentio_search", string>>) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    call: async (name: "sentry_search" | "incidentio_search", args: Record<string, unknown>) => {
      calls.push({ name, args });
      const output = answers[name];
      return output ? { ok: true, output } : { ok: false, output: "HTTP 401: bad token" };
    },
  };
}

describe("readProductionContext", () => {
  it("does nothing without an account, or when off", async () => {
    const c = client({ sentry_search: ISSUES });
    const none = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files,
      integrations: [],
      client: c,
    });
    expect(none.section).toBe("");
    expect(none.note).toBe("");
    const off = await readProductionContext({
      reviewer: reviewer({ enabled: false }),
      pr,
      files,
      integrations: [sentry],
      client: c,
    });
    expect(off.note).toBe("");
    expect(c.calls).toEqual([]);
  });

  it("reads Sentry and incident.io side by side and builds the section", async () => {
    const c = client({ sentry_search: ISSUES, incidentio_search: INCIDENTS });
    const out = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files,
      integrations: [sentry, incidentio],
      client: c,
      now: NOW,
    });
    expect(c.calls.map((row) => row.name).sort()).toEqual(["incidentio_search", "sentry_search"]);
    expect(c.calls.find((row) => row.name === "sentry_search")!.args).toMatchObject({
      query: 'is:unresolved stack.filename:"*auth/refresh.*"',
      statsPeriod: "14d",
      sort: "freq",
    });
    expect(out.hotFiles).toEqual(["src/auth/refresh.ts"]);
    expect(out.incidentFiles).toEqual(["src/auth/refresh.ts"]);
    expect(out.section).toContain("PAY-1A2 (api) 3,104 events / 212 users in 14d");
    expect(out.section).toContain("INC-7");
    expect(out.note).toBe("Production context: 1 Sentry issue (1 hot file), 1 incident");
    expect(out.usage).toBe("prod: 1 issue, 1 incident");
  });

  it("notes what it couldn't read and never throws", async () => {
    const out = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files,
      integrations: [sentry, incidentio],
      client: {
        call: async (name) => {
          if (name === "sentry_search") throw new Error("socket hang up");
          return { ok: true, output: INCIDENTS };
        },
      },
      now: NOW,
    });
    expect(out.issues).toEqual([]);
    expect(out.incidents).toHaveLength(1);
    expect(out.note).toBe(
      "Production context: 0 Sentry issues, 1 incident; couldn't read Sentry: socket hang up",
    );
  });

  it("uses only the accounts it has and the sources that are on", async () => {
    const c = client({ sentry_search: ISSUES, incidentio_search: INCIDENTS });
    const out = await readProductionContext({
      reviewer: reviewer({ incidents: false }),
      pr,
      files,
      integrations: [sentry, incidentio],
      client: c,
      now: NOW,
    });
    expect(c.calls.map((row) => row.name)).toEqual(["sentry_search"]);
    expect(out.note).toBe("Production context: 1 Sentry issue (1 hot file)");
  });

  it("skips a PR with no changed source file", async () => {
    const c = client({ sentry_search: ISSUES });
    const out = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files: [{ path: "docs/a.md", status: "modified" }],
      integrations: [sentry],
      client: c,
    });
    expect(out.note).toBe("");
    expect(c.calls).toEqual([]);
  });

  it("gives up on slow accounts within the timeout", async () => {
    const slow: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const started = Date.now();
    const out = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files,
      integrations: [sentry],
      fetchFn: slow,
      timeoutMs: 30,
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(out.section).toBe("");
    expect(out.note).toMatch(/^Production context: /);
  });

  it("goes through the integrations client with a fetch", async () => {
    const urls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/api/0/organizations/"))
        return new Response(JSON.stringify([{ slug: "acme" }]));
      if (url.includes("/organizations/acme/issues/")) {
        return new Response(JSON.stringify(JSON.parse(ISSUES).issues));
      }
      return new Response("nope", { status: 404 });
    };
    const out = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files,
      integrations: [sentry],
      fetchFn,
      now: NOW,
    });
    expect(out.issues.map((row) => row.shortId)).toEqual(["PAY-1A2"]);
    const search = new URL(urls.find((url) => url.includes("/issues/"))!);
    expect(search.searchParams.get("query")).toBe('is:unresolved stack.filename:"*auth/refresh.*"');
    expect(search.searchParams.get("statsPeriod")).toBe("14d");
  });
});

describe("applyProductionStrictness", () => {
  function run(over: Partial<SlackReviewer> = {}, strictOnHot = true) {
    return {
      reviewer: {
        minSeverity: "major",
        verifyFindings: false,
        verifyScope: "uncertain",
        proveFindings: { ...SLACK_REVIEW_PROVE_DEFAULT },
        productionContext: { ...SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT, strictOnHot },
        ...over,
      } as SlackReviewer,
      effective: {
        minSeverityFor: (path: string): SlackReviewSeverity =>
          path.startsWith("db/") ? "blocker" : "major",
      },
    };
  }
  const hot = { hotFiles: ["src/a.ts"], incidentFiles: [] };

  it("raises this run's settings when something is hot", () => {
    const r = run();
    const saved = r.reviewer;
    expect(applyProductionStrictness(r, hot)).toEqual([
      "floor major → minor",
      "double-check every finding",
    ]);
    expect(r.reviewer).toMatchObject({
      minSeverity: "minor",
      verifyFindings: true,
      verifyScope: "all",
    });
    expect(saved.minSeverity).toBe("major");
    expect(r.effective.minSeverityFor("db/x.sql")).toBe("minor");
  });

  it("does nothing when off or nothing is hot, and keeps a request floor", () => {
    const off = run({}, false);
    expect(applyProductionStrictness(off, hot)).toEqual([]);
    expect(off.reviewer.minSeverity).toBe("major");
    const cold = run();
    expect(applyProductionStrictness(cold, { hotFiles: [], incidentFiles: [] })).toEqual([]);
    expect(productionStrict(cold.reviewer, { hotFiles: [], incidentFiles: ["src/a.ts"] })).toBe(
      true,
    );
    const asked = run();
    expect(applyProductionStrictness(asked, hot, { requestFloor: true })).toEqual([
      "double-check every finding",
    ]);
    expect(asked.effective.minSeverityFor("db/x.sql")).toBe("blocker");
  });
});
