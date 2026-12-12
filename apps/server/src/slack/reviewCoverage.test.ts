import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseSlackReviewCoverage,
  parseSlackReviewer,
  type GitForgeAccount,
  type SlackReviewResult,
} from "@locus/shared";
import { zipStore } from "../media/unzip.js";
import {
  coverageFilesFromZip,
  coverageFromCheckout,
  coverageFromForge,
  coverageFromFound,
  finishReviewCoverage,
  githubCoverageArtifact,
  gitlabCoverageArtifact,
  startReviewCoverage,
  withCoverageFindings,
  withCoverageVar,
} from "./reviewCoverage.js";
import { listZipEntries, readZipEntryText } from "./reviewCoverageZip.js";
import type { ReviewAnnounced, ReviewPipelineContext } from "./reviewRun.js";

const LCOV = [
  "SF:/home/runner/work/api/api/src/a.ts",
  "DA:1,1",
  "DA:2,0",
  "DA:3,0",
  "DA:4,0",
  "DA:5,0",
  "DA:6,0",
  "end_of_record",
].join("\n");
/** Adds lines 1-6 of src/a.ts. */
const PATCH = "@@ -0,0 +1,6 @@\n+a\n+b\n+c\n+d\n+e\n+f";
const FILES = [{ path: "src/a.ts", status: "modified" as const, patch: PATCH }];

const github: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  token: "ghp_test",
  apiBaseUrl: "https://api.github.com",
};
const gitlab: GitForgeAccount = {
  id: "gl",
  kind: "gitlab",
  name: "GitLab",
  token: "glpat-test",
  apiBaseUrl: "https://gitlab.com/api/v4",
};

type Call = { url: string; headers: Record<string, string> };

/** A fetch that answers by URL prefix and records each call. */
function fakeFetch(routes: Record<string, () => Response>, calls: Call[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    return key ? routes[key]!() : new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const json = (body: unknown) => () =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("coverage zip", () => {
  it("lists entries and reads stored and deflated ones", () => {
    const big = "DA:1,1\n".repeat(200);
    const zip = zipStore({ "coverage/lcov.info": big, "notes.txt": "hi" });
    const entries = listZipEntries(zip);
    expect(entries.map((row) => row.name)).toEqual(["coverage/lcov.info", "notes.txt"]);
    expect(entries[0]!.method).toBe(8);
    expect(readZipEntryText(zip, entries[0]!, 1_000_000)).toBe(big);
    expect(readZipEntryText(zip, entries[1]!, 100)).toBe("hi");
    expect(() => readZipEntryText(zip, entries[0]!, 10)).toThrow(/over 10 bytes/);
    expect(() => listZipEntries(Buffer.from("nope"))).toThrow(/not a zip/);
  });

  it("picks the best report files in an artifact", () => {
    const zip = zipStore({
      "coverage-summary.json": "{}",
      "lcov.info": LCOV,
      "pkg/lcov.info": "SF:b.ts\nDA:1,1\nend_of_record",
    });
    expect(coverageFilesFromZip(zip).map((row) => row.name)).toEqual([
      "lcov.info",
      "pkg/lcov.info",
    ]);
  });
});

describe("coverage artifacts", () => {
  const input = {
    account: github,
    pr: { owner: "acme", repo: "api" },
    headSha: "abc1234def",
    artifact: "coverage",
  };

  it("downloads the head commit's GitHub artifact without sending the token to storage", async () => {
    const calls: Call[] = [];
    const fetchFn = fakeFetch(
      {
        "https://api.github.com/repos/acme/api/actions/artifacts?name=coverage": json({
          artifacts: [
            { id: 1, name: "coverage", workflow_run: { head_sha: "other" } },
            { id: 2, name: "coverage", expired: false, workflow_run: { head_sha: "abc1234def" } },
          ],
        }),
        "https://api.github.com/repos/acme/api/actions/artifacts/2/zip": () =>
          new Response(null, { status: 302, headers: { location: "https://blob.example/zip" } }),
        "https://blob.example/zip": () => new Response(zipStore({ "lcov.info": LCOV })),
      },
      calls,
    );
    const got = await githubCoverageArtifact({ ...input, fetchFn });
    expect("found" in got && got.found.label).toBe("artifact `coverage`");
    expect("found" in got && got.found.files[0]!.text).toBe(LCOV);
    const blob = calls.find((row) => row.url.startsWith("https://blob.example"))!;
    expect(JSON.stringify(blob.headers)).not.toContain("ghp_test");
    expect(calls[0]!.headers.authorization).toBe("Bearer ghp_test");
  });

  it("says why there is no GitHub artifact", async () => {
    const none = await githubCoverageArtifact({
      ...input,
      fetchFn: fakeFetch({
        "https://api.github.com/repos/acme/api/actions/artifacts": json({ artifacts: [] }),
      }),
    });
    expect(none).toEqual({ note: "no artifact `coverage` from a workflow run at abc1234" });
    const expired = await githubCoverageArtifact({
      ...input,
      fetchFn: fakeFetch({
        "https://api.github.com/repos/acme/api/actions/artifacts": json({
          artifacts: [
            { id: 3, name: "coverage", expired: true, workflow_run: { head_sha: "abc1234def" } },
          ],
        }),
      }),
    });
    expect(expired).toEqual({ note: "artifact `coverage` for abc1234 has expired" });
    const forbidden = await githubCoverageArtifact({
      ...input,
      fetchFn: fakeFetch({
        "https://api.github.com/repos/acme/api/actions/artifacts": () =>
          new Response("{}", { status: 403 }),
      }),
    });
    expect(forbidden).toEqual({ note: "the token can't list Actions artifacts" });
  });

  it("reads the artifacts of the GitLab job with that name", async () => {
    const calls: Call[] = [];
    const fetchFn = fakeFetch(
      {
        "https://gitlab.com/api/v4/projects/acme%2Fapi/pipelines?sha=abc1234def": json([{ id: 9 }]),
        "https://gitlab.com/api/v4/projects/acme%2Fapi/pipelines/9/jobs": json([
          { id: 1, name: "lint" },
          { id: 2, name: "Coverage", artifacts_file: { filename: "artifacts.zip" } },
        ]),
        "https://gitlab.com/api/v4/projects/acme%2Fapi/jobs/2/artifacts": () =>
          new Response(zipStore({ "coverage/cobertura-coverage.xml": "<coverage/>" })),
      },
      calls,
    );
    const got = await gitlabCoverageArtifact({ ...input, account: gitlab, fetchFn });
    expect("found" in got && got.found.label).toBe("job `Coverage` artifacts");
    expect(calls.at(-1)!.headers["private-token"]).toBe("glpat-test");
  });
});

describe("coverage from the clone and the forge", () => {
  it("reads a report file or finds one in a folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "coverage-"));
    dirs.push(dir);
    await mkdir(join(dir, "coverage", "pkg"), { recursive: true });
    await writeFile(join(dir, "coverage", "pkg", "lcov.info"), LCOV);
    await writeFile(join(dir, "coverage", "coverage-summary.json"), "{}");
    const file = await coverageFromCheckout(dir, "coverage/pkg/lcov.info");
    expect("found" in file && file.found.files[0]!.name).toBe("coverage/pkg/lcov.info");
    const folder = await coverageFromCheckout(dir, "coverage");
    expect("found" in folder && folder.found.files.map((row) => row.name)).toEqual([
      "coverage/pkg/lcov.info",
    ]);
    expect(await coverageFromCheckout(dir, "nope")).toEqual({
      note: expect.stringContaining("`nope`"),
    });
    expect("note" in (await coverageFromCheckout(dir, "../etc"))).toBe(true);
  });

  it("tries the usual names under a folder through the forge", async () => {
    const asked: string[] = [];
    const got = await coverageFromForge(async (path) => {
      asked.push(path);
      return path === "coverage/coverage-final.json" ? "{}" : undefined;
    }, "coverage/");
    expect(asked).toEqual(["coverage/lcov.info", "coverage/coverage-final.json"]);
    expect("found" in got && got.found.label).toBe("`coverage/coverage-final.json`");
  });
});

describe("coverage read", () => {
  const settings = parseSlackReviewCoverage({ enabled: true, findings: true, minPercent: 80 });

  it("counts changed lines and builds the section, summary and findings", () => {
    const read = coverageFromFound(
      { label: "artifact `coverage`", files: [{ name: "lcov.info", text: LCOV }] },
      { settings, files: FILES, withSection: true },
    );
    expect(read.summary).toMatchObject({ covered: 1, instrumented: 6, belowTarget: 80 });
    expect(read.section).toContain("not run by any test: lines 2-6");
    expect(read.findings).toHaveLength(1);
    expect(read.notes[0]).toContain(
      "Coverage: artifact coverage (lcov): Changed lines covered: 16.6% (1/6)",
    );
    const cli = coverageFromFound(
      { label: "x", files: [{ name: "lcov.info", text: LCOV }] },
      { settings, files: FILES, withSection: false },
    );
    expect(cli.section).toBe("");
    const junk = coverageFromFound(
      { label: "`x.txt`", files: [{ name: "x.txt", text: "hello" }] },
      { settings, files: FILES, withSection: true },
    );
    expect(junk.notes).toEqual(["Coverage: `x.txt` isn't a coverage report I can read"]);
  });

  it("adds findings and the reply line", () => {
    const read = coverageFromFound(
      { label: "artifact `coverage`", files: [{ name: "lcov.info", text: LCOV }] },
      { settings, files: FILES, withSection: true },
    );
    const result: SlackReviewResult = { verdict: "comment", summary: "", comments: [] };
    expect(withCoverageFindings(result, { coverage: read }).comments).toHaveLength(1);
    expect(withCoverageFindings(result, {}).comments).toHaveLength(0);
    const vars = withCoverageVar({ risk: "\nrisk", reviewers: "" }, { coverage: read });
    expect(vars.risk).toBe(
      "\nrisk\n:test_tube: Changed lines covered: 16.6% (1/6). Below the team's 80% target",
    );
  });
});

describe("coverage stage", () => {
  type Notes = string[];
  function fakeRun(
    coverage: unknown,
    opts: { pin?: boolean; files?: Record<string, string> } = {},
  ): { run: ReviewAnnounced; ctx: ReviewPipelineContext; notes: Notes } {
    const notes: Notes = [];
    const reviewer = parseSlackReviewer({ id: "r", channelId: "C", coverage })!;
    const run = {
      reviewer,
      job: { reviewer, ...(opts.pin ? { pin: { baseSha: "a", headSha: "b" } } : {}) },
      account: github,
      pr: { owner: "acme", repo: "api", number: 7 },
      pull: { headSha: "abc1234def", files: FILES },
      pick: { cli: undefined },
      trace: { note: (text: string) => notes.push(text) },
    } as unknown as ReviewAnnounced;
    const ctx = {
      deps: {
        fetch: fakeFetch({
          "https://api.github.com/repos/acme/api/actions/artifacts": json({ artifacts: [] }),
        }),
      },
      forge: {
        readFile: async (_a: unknown, _o: string, _r: string, path: string, ref: string) =>
          opts.files?.[`${path}@${ref}`],
      },
    } as unknown as ReviewPipelineContext;
    return { run, ctx, notes };
  }

  it("does nothing when off or for a pinned replay", async () => {
    const off = fakeRun(undefined);
    expect(startReviewCoverage(off.ctx, off.run)).toBeUndefined();
    const pinned = fakeRun(true, { pin: true });
    expect(startReviewCoverage(pinned.ctx, pinned.run)).toBeUndefined();
    await finishReviewCoverage(off.ctx, off.run, undefined, undefined);
    expect(off.run.coverage).toBeUndefined();
  });

  it("falls back from the artifact to the path, read through the forge without a clone", async () => {
    const { run, ctx, notes } = fakeRun(
      { enabled: true, path: "coverage/lcov.info" },
      { files: { "coverage/lcov.info@abc1234def": LCOV } },
    );
    await finishReviewCoverage(ctx, run, undefined, startReviewCoverage(ctx, run));
    expect(run.coverage?.summary).toMatchObject({ source: "coverage/lcov.info", covered: 1 });
    expect(run.coverage?.section).toContain("Coverage of changed lines");
    expect(notes).toEqual([
      expect.stringContaining("Coverage: coverage/lcov.info (lcov): Changed lines covered"),
    ]);
  });

  it("notes when no report is found, without failing", async () => {
    const { run, ctx, notes } = fakeRun({ enabled: true, path: "coverage" });
    await finishReviewCoverage(ctx, run, undefined, startReviewCoverage(ctx, run));
    expect(run.coverage?.summary).toBeUndefined();
    expect(notes).toEqual([
      "Coverage: no report found (no artifact `coverage` from a workflow run at abc1234; `coverage` isn't at the head commit)",
    ]);
  });
});
