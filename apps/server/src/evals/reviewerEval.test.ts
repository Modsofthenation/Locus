import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  compactPullDiff,
  parseSlackReviewers,
  SLACK_REVIEW_VERIFY_SYSTEM,
  type AiProvider,
  type LocusConfig,
  type SlackBenchmarkScore,
} from "@locus/shared";
import type { ChatEvent, CompleteRequest } from "@locus/providers";
import type { JsonStore } from "../core/store.js";
import {
  resolveReviewerEvalExpected,
  reviewerEvalAddedLines,
  reviewerEvalConfig,
  reviewerEvalGate,
  runReviewerEval,
} from "./reviewerEval.js";
import { evalPatch, REVIEWER_EVAL_CASES, type ReviewerEvalCase } from "./reviewerEvalCases.js";

const provider: AiProvider = {
  id: "anthropic",
  name: "Anthropic",
  kind: "anthropic" as AiProvider["kind"],
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-test",
  models: ["claude-opus-5-5"],
  defaultModel: "claude-opus-5-5",
  enabled: true,
  extraHeaders: {},
  inputUsdPerMillion: 4,
  outputUsdPerMillion: 20,
};

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function evalStore(): Promise<JsonStore> {
  const dataDir = await mkdtemp(join(tmpdir(), "reviewer-eval-"));
  dirs.push(dataDir);
  const config = reviewerEvalConfig(
    { providers: [provider], skills: [], forges: [], integrations: [] } as unknown as LocusConfig,
    { providerId: provider.id, model: "claude-opus-5-5" },
  );
  return { dataDir, loadConfig: async () => config } as unknown as JsonStore;
}

/** The case a review request is for, from the PR title in its prompt. */
function caseOf(req: CompleteRequest): ReviewerEvalCase | undefined {
  const text = req.messages.map((m) => JSON.stringify(m.content)).join("\n");
  return REVIEWER_EVAL_CASES.find((row) => text.includes(row.title));
}

/**
 * A stand-in model: `answer` gives each case's findings. The double-check confirms everything,
 * so what the eval scores is what `answer` said.
 */
function scripted(answer: (row: ReviewerEvalCase) => Array<{ path: string; line: number }>) {
  const calls: CompleteRequest[] = [];
  const complete = async function* (req: CompleteRequest): AsyncIterable<ChatEvent> {
    calls.push(req);
    if (req.system.startsWith(SLACK_REVIEW_VERIFY_SYSTEM.slice(0, 60))) {
      const findings = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, status: "confirmed" }));
      yield { type: "text", text: JSON.stringify({ findings }) };
      return;
    }
    const row = caseOf(req);
    const comments = (row ? answer(row) : []).map((at) => ({
      ...at,
      severity: "major",
      confidence: "high",
      body: "Planted bug.",
    }));
    yield {
      type: "text",
      text: JSON.stringify({
        verdict: comments.length ? "request_changes" : "approve",
        summary: row ? `Reviewed ${row.id}.` : "Unknown case.",
        comments,
      }),
    };
    yield { type: "usage", inputTokens: 1000, outputTokens: 100 };
  };
  return { complete, calls };
}

const perfect = (row: ReviewerEvalCase) =>
  resolveReviewerEvalExpected(row).map((e) => ({ path: e.path, line: e.line! }));

describe("reviewer eval fixtures", () => {
  it("have unique ids and titles, and at least one clean case", () => {
    const ids = REVIEWER_EVAL_CASES.map((row) => row.id);
    const titles = REVIEWER_EVAL_CASES.map((row) => row.title);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(titles).size).toBe(titles.length);
    expect(REVIEWER_EVAL_CASES.some((row) => row.expected.length === 0)).toBe(true);
  });

  it.each(REVIEWER_EVAL_CASES.map((row) => [row.id, row] as const))(
    "%s: each expected finding is on one added line the reviewer can comment on",
    (_id, row) => {
      const reviewer = parseSlackReviewers([{ id: "x", name: "x" }])[0]!;
      const diff = compactPullDiff(row.files, reviewer);
      expect(diff.reviewed.sort()).toEqual(row.files.map((f) => f.path).sort());
      for (const want of resolveReviewerEvalExpected(row)) {
        expect(diff.commentable.get(want.path)?.has(want.line!)).toBe(true);
      }
    },
  );

  it("resolve an expected finding only when exactly one added line matches", () => {
    const row: ReviewerEvalCase = {
      id: "dup",
      title: "t",
      body: "",
      files: [{ path: "a.ts", status: "added", patch: "@@ -0,0 +1,2 @@\n+x = 1\n+x = 1" }],
      expected: [{ path: "a.ts", contains: "x = 1", note: "n" }],
    };
    expect(() => resolveReviewerEvalExpected(row)).toThrow(/matches 2 added lines/);
    expect(() =>
      resolveReviewerEvalExpected({ ...row, expected: [{ ...row.expected[0]!, contains: "y" }] }),
    ).toThrow(/matches 0 added lines/);
  });
});

describe("reviewerEvalAddedLines", () => {
  it("numbers added lines in the new file, skipping removed lines", () => {
    const patch = evalPatch([
      { oldStart: 10, newStart: 10, lines: [" a", "-b", "+B", "+C", " d", "+E"] },
      { oldStart: 40, newStart: 41, lines: [" x", "+y"] },
    ]);
    expect(patch.split("\n")[0]).toBe("@@ -10,3 +10,5 @@");
    expect(reviewerEvalAddedLines(patch)).toEqual([
      { line: 11, text: "B" },
      { line: 12, text: "C" },
      { line: 14, text: "E" },
      { line: 42, text: "y" },
    ]);
  });
});

describe("runReviewerEval", () => {
  it("scores a model that finds every planted bug and nothing else at 100%", async () => {
    const model = scripted(perfect);
    const { run, score } = await runReviewerEval({
      store: await evalStore(),
      complete: model.complete,
    });
    expect(score.cases).toBe(REVIEWER_EVAL_CASES.length);
    expect(score.ran).toBe(REVIEWER_EVAL_CASES.length);
    expect(score.failed).toBe(0);
    expect(score.recall).toBe(1);
    expect(score.precisionProxy).toBe(1);
    expect(score.expected).toBe(REVIEWER_EVAL_CASES.filter((row) => row.expected.length).length);
    // Every review went through the model, and the planted findings were double-checked.
    expect(model.calls.some((req) => req.system.startsWith("You double-check"))).toBe(true);
    for (const row of run.cases) {
      expect(row.findings?.every((f) => typeof f.line === "number")).toBe(true);
    }
  });

  it("scores a silent model at 0% recall, and the gate fails it", async () => {
    const { score } = await runReviewerEval({
      store: await evalStore(),
      complete: scripted(() => []).complete,
    });
    expect(score.ran).toBe(REVIEWER_EVAL_CASES.length);
    expect(score.recall).toBe(0);
    expect(score.findings).toBe(0);
    const gate = reviewerEvalGate(score, { recall: 0.6, precisionProxy: 0.6, maxDrop: 0.15 });
    expect(gate.ok).toBe(false);
    expect(gate.message).toContain("recall 0%");
  });

  it("counts findings on clean cases against the precision proxy", async () => {
    const clean = REVIEWER_EVAL_CASES.filter((row) => !row.expected.length);
    const { score } = await runReviewerEval({
      store: await evalStore(),
      complete: scripted((row) =>
        row.expected.length
          ? perfect(row)
          : [
              {
                path: row.files[0]!.path,
                line: reviewerEvalAddedLines(row.files[0]!.patch!)[0]!.line,
              },
            ],
      ).complete,
    });
    expect(score.recall).toBe(1);
    expect(score.matchedFindings).toBe(score.expected);
    expect(score.findings).toBe(score.expected + clean.length);
    expect(score.precisionProxy).toBeLessThan(1);
  });

  it("records a case whose review throws as failed and keeps going", async () => {
    let n = 0;
    const model = scripted(perfect);
    const { score, run } = await runReviewerEval({
      store: await evalStore(),
      cases: REVIEWER_EVAL_CASES.slice(0, 2),
      complete: async function* (req) {
        if (n++ === 0) throw new Error("provider down");
        yield* model.complete(req);
      },
    });
    expect(run.cases[0]!.status).toBe("failed");
    expect(run.cases[0]!.reason).toMatch(/provider down/);
    expect(score.ran).toBe(1);
  });
});

describe("reviewerEvalGate", () => {
  const score = (patch: Partial<SlackBenchmarkScore>): SlackBenchmarkScore =>
    ({
      cases: 10,
      ran: 10,
      expected: 8,
      found: 6,
      recall: 0.75,
      findings: 8,
      matchedFindings: 6,
      precisionProxy: 0.75,
      ...patch,
    }) as SlackBenchmarkScore;
  const baseline = { recall: 0.8, precisionProxy: 0.8, maxDrop: 0.1 };

  it("passes within the allowed drop", () => {
    expect(reviewerEvalGate(score({}), baseline)).toMatchObject({ ok: true });
  });

  it("fails on a recall or precision drop, or when most cases didn't run", () => {
    expect(reviewerEvalGate(score({ recall: 0.6 }), baseline).message).toContain("recall 60%");
    expect(reviewerEvalGate(score({ precisionProxy: 0.5 }), baseline).ok).toBe(false);
    expect(reviewerEvalGate(score({ ran: 4 }), baseline).message).toContain("only 4 of 10");
  });

  it("takes an explicit max drop over the baseline's", () => {
    expect(reviewerEvalGate(score({ recall: 0.6 }), baseline, 0.25).ok).toBe(true);
  });
});
