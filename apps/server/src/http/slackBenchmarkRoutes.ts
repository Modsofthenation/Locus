import type { Context, Hono } from "hono";
import { SlackBenchmarkError } from "../slack/reviewBenchmark.js";
import type { SlackReviewerService } from "../slack/slackReviewer.js";
import { errorMessage } from "./sessionJson.js";

/**
 * Slack reviewer benchmarks under `/api/slack/reviewers/:id/benchmarks`: sets of past PRs pinned
 * to the commits humans reviewed, runs that replay them through the reviewer's dry run, and the
 * comparison of two runs. See docs/slack-pr-reviewer/trusting-findings.md#benchmark. Also the reviewer's preview on
 * recent PRs under `/api/slack/reviewers/:id/preview`, which runs on the same machinery.
 */
export function registerSlackBenchmarkRoutes(app: Hono, reviewers?: SlackReviewerService): void {
  const base = "/api/slack/reviewers/:id/benchmarks";

  const handle = async (c: Context, task: () => Promise<unknown>) => {
    if (!reviewers) return c.json({ error: "Slack reviewers are not running" }, 503);
    try {
      return c.json(await task());
    } catch (err) {
      const status = err instanceof SlackBenchmarkError ? err.status : 400;
      return c.json({ error: errorMessage(err) }, status);
    }
  };
  const body = async (c: Context): Promise<Record<string, unknown>> => {
    const raw: unknown = await c.req.json().catch(() => ({}));
    return raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  };

  /** The reviewer's sets with case and expected counts and the newest run's score. */
  app.get(base, (c) =>
    handle(c, async () => ({ sets: await reviewers!.benchmarks.listSets(c.req.param("id")) })),
  );

  /** `{ name, repo?, cases? }`: a new set, empty or with cases given in full. */
  app.post(base, (c) =>
    handle(c, async () => reviewers!.benchmarks.createSet(c.req.param("id"), await body(c))),
  );

  /**
   * `{ repo | urls, count?, setId?, name?, tolerance?, bugsOnly? }`: add cases from merged PRs'
   * human review comments, later fixes, and later reverts or bug fixes on the base branch
   * (`bugsOnly`: only PRs with those). Returns `{ set, added, skipped }`.
   */
  app.post(`${base}/build`, (c) =>
    handle(c, async () => reviewers!.benchmarks.build(c.req.param("id"), await body(c))),
  );

  /** `{ set, runs }`: the set and its runs (newest first, scored, without per-case rows). */
  app.get(`${base}/:setId`, (c) =>
    handle(c, () => reviewers!.benchmarks.getSet(c.req.param("id"), c.req.param("setId"))),
  );

  /** `{ name }`: rename a set. */
  app.patch(`${base}/:setId`, (c) =>
    handle(c, async () =>
      reviewers!.benchmarks.renameSet(
        c.req.param("id"),
        c.req.param("setId"),
        (await body(c)).name,
      ),
    ),
  );

  /** Delete a set and its runs, cancelling a run in progress. */
  app.delete(`${base}/:setId`, (c) =>
    handle(c, async () => {
      await reviewers!.benchmarks.deleteSet(c.req.param("id"), c.req.param("setId"));
      return { ok: true };
    }),
  );

  /** `{ url, baseSha, headSha, title?, expected? }`: add a case by hand. Returns the set. */
  app.post(`${base}/:setId/cases`, (c) =>
    handle(c, async () =>
      reviewers!.benchmarks.addCase(c.req.param("id"), c.req.param("setId"), await body(c)),
    ),
  );

  /** `{ expected?, baseSha?, headSha?, title? }`: change a case. `expected` replaces the list. */
  app.put(`${base}/:setId/cases/:caseId`, (c) =>
    handle(c, async () =>
      reviewers!.benchmarks.updateCase(
        c.req.param("id"),
        c.req.param("setId"),
        c.req.param("caseId"),
        await body(c),
      ),
    ),
  );

  app.delete(`${base}/:setId/cases/:caseId`, (c) =>
    handle(c, () =>
      reviewers!.benchmarks.deleteCase(
        c.req.param("id"),
        c.req.param("setId"),
        c.req.param("caseId"),
      ),
    ),
  );

  /**
   * `{ override?, maxUsd?, label?, tolerance? }`: start a run. Returns it at once with every case
   * queued; poll `GET …/runs/:runId`.
   */
  app.post(`${base}/:setId/runs`, (c) =>
    handle(c, async () =>
      reviewers!.benchmarks.startRun(c.req.param("id"), c.req.param("setId"), await body(c)),
    ),
  );

  /** One run with per-case findings and its `score`. */
  app.get(`${base}/:setId/runs/:runId`, (c) =>
    handle(c, () =>
      reviewers!.benchmarks.getRun(c.req.param("id"), c.req.param("setId"), c.req.param("runId")),
    ),
  );

  /** Stop starting cases; the ones running finish. */
  app.post(`${base}/:setId/runs/:runId/cancel`, (c) =>
    handle(c, () =>
      reviewers!.benchmarks.cancelRun(
        c.req.param("id"),
        c.req.param("setId"),
        c.req.param("runId"),
      ),
    ),
  );

  /**
   * Preview on recent PRs: `{ preview, estimate }`, the latest preview (or null) and the estimated
   * cost per PR. See docs/slack-pr-reviewer/setup.md#preview-on-recent-prs.
   */
  app.get("/api/slack/reviewers/:id/preview", (c) =>
    handle(c, () => reviewers!.benchmarks.getPreview(c.req.param("id"))),
  );

  /**
   * `{ repos, count?, maxUsd? }`: review the newest `count` (default 5, at most 10) merged PRs of
   * `repos` as dry runs. Returns the preview at once; poll `GET …/preview`.
   */
  app.post("/api/slack/reviewers/:id/preview", (c) =>
    handle(c, async () => reviewers!.benchmarks.startPreview(c.req.param("id"), await body(c))),
  );

  /** Stop the preview; reviews already running finish. */
  app.post("/api/slack/reviewers/:id/preview/cancel", (c) =>
    handle(c, () => reviewers!.benchmarks.cancelPreview(c.req.param("id"))),
  );

  /** `?a=<runId>&b=<runId>`: B against A, metric deltas and per-case newly found / missed. */
  app.get(`${base}/:setId/compare`, (c) =>
    handle(c, async () => {
      const a = c.req.query("a")?.trim();
      const b = c.req.query("b")?.trim();
      if (!a || !b) throw new SlackBenchmarkError("a and b are required");
      return reviewers!.benchmarks.compare(c.req.param("id"), c.req.param("setId"), a, b);
    }),
  );
}
