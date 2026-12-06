import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compareSlackBenchmarkRuns,
  parseSlackReviewers,
  scoreSlackBenchmarkRun,
  summarizeSlackBenchmarkRun,
  type SlackBenchmarkRun,
  type SlackBenchmarkSet,
} from "@locus/shared";

const apiMock = vi.hoisted(() => ({
  slackBenchmarkSets: vi.fn(),
  slackBenchmarkSet: vi.fn(),
  slackBenchmarkRun: vi.fn(),
  slackBenchmarkStart: vi.fn(),
  slackBenchmarkCompare: vi.fn(),
  slackBenchmarkBuild: vi.fn(),
  slackReviewerAccuracyWatch: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));

import { SlackReviewerBenchmark } from "./SlackReviewerBenchmark";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const [reviewer] = parseSlackReviewers([{ id: "r1", channelId: "C1", prompt: "Be strict." }]);
const expected = [
  { id: "e1", path: "src/a.ts", line: 12, note: "Off by one", source: "human-comment" as const },
  { id: "e2", path: "src/a.ts", line: 41, note: "Later fix", source: "later-fix" as const },
];
const set: SlackBenchmarkSet = {
  id: "s1",
  reviewerId: "r1",
  name: "acme/api",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  cases: [
    {
      id: "c1",
      url: "https://github.com/acme/api/pull/1",
      pr: "acme/api#1",
      baseSha: "aaaaaaa",
      headSha: "bbbbbbb",
      expected,
    },
  ],
};
const run = (
  id: string,
  lines: number[],
  extra: Partial<SlackBenchmarkRun> = {},
): SlackBenchmarkRun => ({
  id,
  setId: "s1",
  reviewerId: "r1",
  setName: "acme/api",
  status: "done",
  startedAt: `2026-12-01T10:0${id === "a" ? 0 : 5}:00.000Z`,
  finishedAt: `2026-12-01T10:0${id === "a" ? 1 : 6}:00.000Z`,
  tolerance: 5,
  cases: [
    {
      caseId: "c1",
      pr: "acme/api#1",
      url: set.cases[0]!.url,
      headSha: "bbbbbbb",
      expected,
      status: "done",
      findings: lines.map((line) => ({ path: "src/a.ts", line, severity: "major" })),
      usd: 0.05,
      model: "claude-opus-5-5",
    },
  ],
  ...extra,
});

describe("SlackReviewerBenchmark", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    for (const fn of Object.values(apiMock)) fn.mockReset();
    apiMock.slackReviewerAccuracyWatch.mockResolvedValue({ settings: {}, results: [] });
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("loads on open, shows runs with recall and the precision proxy, compares, and runs with an edited prompt", async () => {
    const a = run("a", [12]);
    const b = run("b", [12, 40], { label: "harder", override: { prompt: "LOOK HARDER" } });
    apiMock.slackBenchmarkSets.mockResolvedValue({
      sets: [{ id: "s1", name: "acme/api", createdAt: "", updatedAt: "", cases: 1, expected: 2 }],
    });
    apiMock.slackBenchmarkSet.mockResolvedValue({
      set,
      runs: [summarizeSlackBenchmarkRun(b), summarizeSlackBenchmarkRun(a)],
    });
    apiMock.slackBenchmarkRun.mockResolvedValue({ ...b, score: scoreSlackBenchmarkRun(b) });
    apiMock.slackBenchmarkCompare.mockResolvedValue(compareSlackBenchmarkRuns(a, b));
    apiMock.slackBenchmarkStart.mockResolvedValue(run("c", []));

    await act(async () =>
      root.render(
        <SlackReviewerBenchmark
          reviewer={reviewer!}
          providers={[]}
          onPatch={() => undefined}
          onPersist={async () => true}
        />,
      ),
    );
    expect(apiMock.slackBenchmarkSets).not.toHaveBeenCalled();
    const details = host.querySelector<HTMLDetailsElement>(
      '[data-testid="slack-benchmark-section-r1"]',
    )!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(apiMock.slackBenchmarkSet).toHaveBeenCalledWith("r1", "s1");
    const rows = [...host.querySelectorAll('[data-testid="slack-benchmark-runs-r1"] tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("harder");
    expect(rows[0]!.textContent).toContain("100% (2/2)");
    expect(rows[1]!.textContent).toContain("50% (1/2)");
    expect(host.querySelector('[data-testid="slack-benchmark-result-r1"]')!.textContent).toContain(
      "found 2/2",
    );

    const radios = rows.map((row) => row.querySelectorAll<HTMLInputElement>("input[type=radio]"));
    await act(async () => {
      radios[1]![0]!.click();
      radios[0]![1]!.click();
    });
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-testid="slack-benchmark-compare-r1"]')!.click(),
    );
    expect(apiMock.slackBenchmarkCompare).toHaveBeenCalledWith("r1", "s1", "a", "b");
    const diff = host.querySelector('[data-testid="slack-benchmark-diff-r1"]')!.textContent;
    expect(diff).toContain("+50%");
    expect(diff).toContain("newly found src/a.ts:41");

    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-testid="slack-benchmark-edit-r1"]')!.click(),
    );
    const prompt = host.querySelector<HTMLTextAreaElement>(
      '[data-testid="slack-benchmark-prompt-r1"]',
    )!;
    expect(prompt.value).toBe("Be strict.");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(prompt, "LOOK HARDER");
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-testid="slack-benchmark-run-r1"]')!.click(),
    );
    expect(apiMock.slackBenchmarkStart).toHaveBeenCalledWith("r1", "s1", {
      override: { prompt: "LOOK HARDER" },
    });
  });

  it("shows the accuracy watch: settings, a no-cases hint and recent results", async () => {
    const [watched] = parseSlackReviewers([
      { id: "r1", channelId: "C1", accuracyWatch: { cadence: "daily", dropPoints: 10 } },
    ]);
    apiMock.slackBenchmarkSets.mockResolvedValue({ sets: [] });
    apiMock.slackReviewerAccuracyWatch.mockResolvedValue({
      settings: watched!.accuracyWatch,
      results: [
        {
          at: "2026-12-02T10:00:00.000Z",
          reason: "change",
          status: "done",
          recall: 0.5,
          precision: 0.6,
          drops: [{ metric: "recall", from: 0.8, to: 0.5, points: 30 }],
        },
        {
          at: "2026-12-01T10:00:00.000Z",
          reason: "schedule",
          status: "skipped",
          note: "Daily spend cap reached",
        },
      ],
    });
    const patches: unknown[] = [];
    await act(async () =>
      root.render(
        <SlackReviewerBenchmark
          reviewer={watched!}
          providers={[]}
          onPatch={(patch) => patches.push(patch)}
          onPersist={async () => true}
        />,
      ),
    );
    const details = host.querySelector<HTMLDetailsElement>(
      '[data-testid="slack-benchmark-section-r1"]',
    )!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(apiMock.slackReviewerAccuracyWatch).toHaveBeenCalledWith("r1");
    expect(host.querySelector('[data-testid="slack-benchmark-watch-no-cases-r1"]')).not.toBeNull();
    const results = host.querySelector('[data-testid="slack-benchmark-watch-results-r1"]')!;
    expect(results.textContent).toContain("after a change · recall 50% · precision 60%");
    expect(results.textContent).toContain("dropped recall −30 pts");
    expect(results.textContent).toContain("skipped: Daily spend cap reached");

    await act(async () =>
      host
        .querySelector<HTMLElement>('[data-testid="slack-benchmark-watch-on-change-r1"]')!
        .click(),
    );
    expect(patches.at(-1)).toEqual({
      accuracyWatch: { cadence: "daily", onChange: false, dropPoints: 10 },
    });
  });
});
