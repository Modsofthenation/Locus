import { beforeEach, describe, expect, it } from "vitest";
import { SLACK_REVIEW_OVERLAP_DEFAULT, type GitForgeAccount, type PullFile } from "@locus/shared";
import { clearOverlapCache, readOpenPrOverlap, type OverlapInput } from "./reviewerOverlap.js";

const account = { id: "gh", kind: "github" } as GitForgeAccount;
const pr = { owner: "acme", repo: "api", number: 7 } as OverlapInput["pr"];
const ours: PullFile[] = [
  { path: "src/a.ts", status: "modified", patch: "@@ -10,2 +10,2 @@\n-old()\n+neu()\n x" },
];

function open(number: number, extra: Record<string, unknown> = {}) {
  return {
    forge: "github",
    number,
    title: `PR ${number}`,
    state: "open",
    headRef: `b${number}`,
    baseRef: "main",
    headSha: `sha${number}`,
    url: "",
    updatedAt: `2026-12-0${number % 9}T00:00:00Z`,
    ...extra,
  };
}

function forge(rows: Array<Record<string, unknown>>, files: Record<string, PullFile[]>) {
  const calls: string[] = [];
  return {
    calls,
    forge: {
      listPulls: async () => rows as never,
      compareCommits: async (_a: unknown, _o: string, _r: string, base: string, head: string) => {
        calls.push(`compare ${base}...${head}`);
        return files[head];
      },
      getPull: async (_a: unknown, _o: string, _r: string, number: number) => {
        calls.push(`get ${number}`);
        return { files: files[`#${number}`] ?? [] } as never;
      },
    } as unknown as OverlapInput["forge"],
  };
}

const input = (f: OverlapInput["forge"], settings = {}): OverlapInput => ({
  settings: { ...SLACK_REVIEW_OVERLAP_DEFAULT, enabled: true, ...settings },
  forge: f,
  account,
  pr,
  pull: { number: 7, headRef: "feat", baseRef: "main", files: ours },
});

describe("readOpenPrOverlap", () => {
  beforeEach(() => clearOverlapCache());

  it("finds a PR editing the same lines, and leaves out this PR, stacks and other bases", async () => {
    const f = forge(
      [
        open(7),
        open(1),
        open(2, { draft: true }),
        open(3, { baseRef: "release" }),
        open(4, { baseRef: "feat" }),
      ],
      {
        sha1: [{ path: "src/a.ts", status: "modified", patch: "@@ -11,1 +11,1 @@\n-y\n+z" }],
        sha2: [{ path: "src/other.ts", status: "modified", patch: "@@ -1,1 +1,1 @@\n-y\n+z" }],
      },
    );
    const read = await readOpenPrOverlap(input(f.forge));
    expect(f.calls.sort()).toEqual(["compare main...sha1", "compare main...sha2"]);
    expect(read.hits).toEqual([{ kind: "lines", pr: 1, path: "src/a.ts", start: 10, end: 10 }]);
    expect(read.line).toContain("#1 edits `src/a.ts:10` too");
    expect(read.section).toContain("Other open PRs:");
    expect(read.forge).toContain("Overlaps with other open PRs");
    expect(read.usage).toBe("compared with 2 open PRs (1 overlap)");
    expect(read.note).toContain("1 stacked left out");
  });

  it("caches diffs by head SHA and falls back to the whole PR", async () => {
    const f = forge([open(1)], { "#1": [] });
    await readOpenPrOverlap(input(f.forge));
    await readOpenPrOverlap(input(f.forge));
    expect(f.calls).toEqual(["compare main...sha1", "get 1"]);
  });

  it("caps the PRs read at maxPrs, newest first", async () => {
    const f = forge([open(1), open(2), open(3)], {});
    await readOpenPrOverlap(input(f.forge, { maxPrs: 1 }));
    expect(f.calls[0]).toBe("compare main...sha3");
    expect(f.calls.filter((row) => row.startsWith("compare"))).toHaveLength(1);
  });

  it("never throws: a failed listing or the time limit is a note", async () => {
    const failing = {
      listPulls: async () => {
        throw new Error("502");
      },
      getPull: async () => ({}) as never,
    } as unknown as OverlapInput["forge"];
    expect((await readOpenPrOverlap(input(failing))).note).toContain(
      "couldn't list open PRs (502)",
    );

    const slow = {
      listPulls: () => new Promise(() => undefined),
      getPull: async () => ({}) as never,
    } as unknown as OverlapInput["forge"];
    const read = await readOpenPrOverlap({ ...input(slow), timeoutMs: 10 });
    expect(read.note).toContain("ran out of time");
    expect(read.section).toBe("");

    const none = { getPull: async () => ({}) as never } as unknown as OverlapInput["forge"];
    expect((await readOpenPrOverlap(input(none))).note).toContain("can't list open PRs");
  });

  it("counts a PR whose diff can't be read", async () => {
    const f = {
      listPulls: async () => [open(1)] as never,
      getPull: async () => {
        throw new Error("404");
      },
    } as unknown as OverlapInput["forge"];
    const read = await readOpenPrOverlap(input(f));
    expect(read.note).toContain("1 couldn't be read");
    expect(read.hits).toEqual([]);
  });
});
