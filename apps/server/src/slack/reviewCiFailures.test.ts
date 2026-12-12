import { describe, expect, it } from "vitest";
import {
  parseSlackReviewCiFailures,
  type GitForgeAccount,
  type ParsedPullUrl,
  type PullCheck,
} from "@locus/shared";
import { ForgeClient } from "../git/forge.js";
import { readCiFailures } from "./reviewCiFailures.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain" } });
}

function account(kind: GitForgeAccount["kind"], apiBaseUrl: string): GitForgeAccount {
  return { id: kind, kind, name: kind, apiBaseUrl, token: `${kind}-token` };
}

function client(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const route = routes[url];
    return route ? route() : json({ message: "Not Found" }, 404);
  };
  return { forge: new ForgeClient(fetchFn), calls };
}

const pr: ParsedPullUrl = {
  host: "github.com",
  owner: "acme",
  repo: "app",
  number: 7,
  repoUrl: "https://github.com/acme/app",
};

const NOISE = Array.from({ length: 300 }, (_, i) => `✓ src/ok${i}.test.ts (2 tests) 3ms`);
const UNIT_LOG = [
  "2026-12-01T10:00:00.0000000Z ##[group]Run npm test",
  ...NOISE.map((line) => `2026-12-01T10:00:00.0000000Z ${line}`),
  "2026-12-01T10:00:01.0000000Z  FAIL  src/cart.test.ts > cart > applies discount",
  "2026-12-01T10:00:01.0000000Z AssertionError: expected 90 to be 80",
  "2026-12-01T10:00:02.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");

const settings = parseSlackReviewCiFailures({ enabled: true, maxJobs: 2, maxLogChars: 1_500 });

describe("readCiFailures on GitHub", () => {
  const gh = account("github", "https://api.github.com");
  const api = "https://api.github.com/repos/acme/app";
  const checks: PullCheck[] = [
    { name: "deploy-preview", status: "failure" },
    { name: "e2e", status: "failure" },
    { name: "unit", status: "failure" },
    { name: "lint", status: "success" },
  ];
  const runs = {
    check_runs: [
      {
        id: 11,
        name: "unit",
        status: "completed",
        conclusion: "failure",
        app: { slug: "github-actions" },
      },
      {
        id: 12,
        name: "e2e",
        status: "completed",
        conclusion: "failure",
        app: { slug: "github-actions" },
      },
      {
        id: 13,
        name: "deploy-preview",
        status: "completed",
        conclusion: "failure",
        app: { slug: "vercel" },
        output: { title: "Build quota exceeded" },
      },
    ],
  };

  it("reads the most relevant job logs, marks flaky checks and records the causes", async () => {
    const { forge, calls } = client({
      [`${api}/commits/sha1/check-runs?filter=latest&per_page=100`]: () => json(runs),
      [`${api}/commits/sha1/status`]: () => json({ statuses: [] }),
      [`${api}/actions/jobs/11/logs`]: () =>
        new Response(null, { status: 302, headers: { location: "https://blob.example/11" } }),
      ["https://blob.example/11"]: () => text(UNIT_LOG),
      [`${api}/actions/jobs/12/logs`]: () =>
        new Response(null, { status: 302, headers: { location: "https://blob.example/12" } }),
      ["https://blob.example/12"]: () => text("Error: Timed out waiting for http://localhost:3000"),
      // e2e failed, was re-run and passed, then failed again: flaky.
      [`${api}/commits/sha1/check-runs?filter=all&per_page=100`]: () =>
        json({
          check_runs: [
            ...runs.check_runs,
            {
              id: 9,
              name: "e2e",
              status: "completed",
              conclusion: "success",
              completed_at: "2026-12-01T09:00:00Z",
            },
          ],
        }),
      [`${api}/commits/main`]: () => json({ sha: "base1" }),
      [`${api}/commits/base1/check-runs?filter=all&per_page=100`]: () =>
        json({ check_runs: [{ name: "unit", status: "completed", conclusion: "success" }] }),
    });
    const read = await readCiFailures({
      forge,
      account: gh,
      pr,
      pull: { headSha: "sha1", baseRef: "main", checks },
      settings,
    });
    // unit first (a test, not flaky), then deploy-preview; e2e is flaky so it ranks last and is skipped.
    expect(read.record).toEqual({
      checks: [
        {
          name: "unit",
          status: "failure",
          cause: "failing test: src/cart.test.ts > cart > applies discount",
        },
        expect.objectContaining({ name: "deploy-preview", cause: "Build quota exceeded" }),
      ],
      skipped: 1,
    });
    expect(read.section).toContain("CI failures at the head commit");
    expect(read.section).toContain("AssertionError: expected 90 to be 80");
    expect(read.section).not.toContain("src/ok150.test.ts");
    expect(read.note).toBe("CI failures: read unit, deploy-preview; 1 more not read");
    // The blob URL is fetched, and the e2e log never is.
    expect(calls).toContain("https://blob.example/11");
    expect(calls).not.toContain("https://blob.example/12");
  });

  it("tells the model not to blame the PR for a check failing on the base branch", async () => {
    const { forge } = client({
      [`${api}/commits/sha1/check-runs?filter=latest&per_page=100`]: () => json(runs),
      [`${api}/commits/sha1/status`]: () => json({ statuses: [] }),
      [`${api}/actions/jobs/11/logs`]: () => text(UNIT_LOG),
      [`${api}/commits/sha1/check-runs?filter=all&per_page=100`]: () => json(runs),
      [`${api}/commits/main`]: () => json({ sha: "base1" }),
      [`${api}/commits/base1/check-runs?filter=all&per_page=100`]: () =>
        json({ check_runs: [{ name: "unit", status: "completed", conclusion: "failure" }] }),
    });
    const read = await readCiFailures({
      forge,
      account: gh,
      pr,
      pull: { headSha: "sha1", baseRef: "main", checks: [{ name: "unit", status: "failure" }] },
      settings,
    });
    expect(read.record!.checks[0]).toMatchObject({ name: "unit", flaky: "base" });
    expect(read.section).toContain("Likely flaky / pre-existing: it fails on the base branch");
    expect(read.note).toBe("CI failures: read unit (likely flaky)");
  });

  it("skips flaky detection when it is off, and never throws on a failed log", async () => {
    const { forge, calls } = client({
      [`${api}/commits/sha1/check-runs?filter=latest&per_page=100`]: () => json(runs),
      [`${api}/commits/sha1/status`]: () => json({ statuses: [] }),
      [`${api}/actions/jobs/11/logs`]: () => text("gone", 410),
    });
    const read = await readCiFailures({
      forge,
      account: gh,
      pr,
      pull: { headSha: "sha1", baseRef: "main", checks: [{ name: "unit", status: "failure" }] },
      settings: { ...settings, flaky: false },
    });
    expect(calls.some((url) => url.includes("filter=all"))).toBe(false);
    expect(read.record!.checks[0]!.name).toBe("unit");
    expect(read.section).toContain("Job log expired or not found.");
  });
});

describe("readCiFailures on GitLab", () => {
  const gl = account("gitlab", "https://gitlab.example/api/v4");
  const api = "https://gitlab.example/api/v4/projects/acme%2Fapp";

  it("reads the job trace and spots a retried job that passed", async () => {
    const { forge } = client({
      [`${api}/merge_requests/7/pipelines`]: () => json([{ id: 5, sha: "sha1", status: "failed" }]),
      [`${api}/pipelines/5/jobs?per_page=100`]: () =>
        json([
          { id: 31, name: "rspec", stage: "test", status: "failed", web_url: "https://gl/31" },
          { id: 32, name: "integration", stage: "test", status: "failed" },
        ]),
      [`${api}/jobs/31/trace`]: () =>
        text(
          [
            "section_start:1:step_script\r\u001b[0K$ bundle exec rspec",
            "Failures:",
            "  1) Cart applies discount",
            "     Failure/Error: expect(total).to eq(80)",
            "rspec ./spec/cart_spec.rb:12 # Cart applies discount",
            "ERROR: Job failed: exit code 1",
          ].join("\n"),
        ),
      [`${api}/jobs/32/trace`]: () => text("Error: connection refused (db:5432)"),
      [`${api}/repository/commits/sha1/statuses?all=true&per_page=100`]: () =>
        json([
          { name: "integration", status: "success", finished_at: "2026-12-01T09:00:00Z" },
          { name: "integration", status: "failed", finished_at: "2026-12-01T10:00:00Z" },
          { name: "rspec", status: "failed", finished_at: "2026-12-01T10:00:00Z" },
        ]),
      [`${api}/repository/commits/main`]: () => json({ id: "base1" }),
      [`${api}/repository/commits/base1/statuses?all=true&per_page=100`]: () =>
        json([{ name: "rspec", status: "success" }]),
    });
    const read = await readCiFailures({
      forge,
      account: gl,
      pr: { ...pr, host: "gitlab.example" },
      pull: {
        headSha: "sha1",
        baseRef: "main",
        checks: [
          { name: "integration", status: "failure" },
          { name: "rspec", status: "failure" },
        ],
      },
      settings,
    });
    expect(read.record!.checks.map((row) => [row.name, row.flaky])).toEqual([
      ["rspec", undefined],
      ["integration", "rerun"],
    ]);
    expect(read.record!.checks[0]!.cause).toBe("Failure/Error: expect(total).to eq(80)");
    expect(read.section).toContain("expect(total).to eq(80)");
    expect(read.section).toContain("Likely flaky / pre-existing: it also passed on a re-run");
    expect(read.section).not.toContain("section_start");
  });
});

describe("readCiFailures on other forges", () => {
  it("skips with a trace note", async () => {
    const { forge, calls } = client({});
    const read = await readCiFailures({
      forge,
      account: account("bitbucket", "https://api.bitbucket.org/2.0"),
      pr,
      pull: { headSha: "sha1", baseRef: "main", checks: [{ name: "build", status: "failure" }] },
      settings,
    });
    expect(read.section).toBe("");
    expect(read.record).toBeUndefined();
    expect(read.note).toMatch(/^CI failures: skipped, job logs aren't available on Bitbucket/);
    expect(calls).toEqual([]);
  });

  it("does nothing when no check is failing", async () => {
    const { forge } = client({});
    const read = await readCiFailures({
      forge,
      account: account("github", "https://api.github.com"),
      pr,
      pull: { headSha: "sha1", baseRef: "main", checks: [{ name: "build", status: "success" }] },
      settings,
    });
    expect(read).toEqual({ section: "", note: "" });
  });
});
