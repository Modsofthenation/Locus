/**
 * Headless Slack reviewer eval for CI (`.github/workflows/benchmark.yml`).
 *
 *   LOCUS_BENCH_API_KEY=… npx tsx apps/server/bench/reviewerEvalCi.ts \
 *     --provider anthropic --model <model id> [--case ts-missing-await,py-sql-injection] \
 *     [--out reviewer-eval-run.json] [--baseline apps/server/bench/reviewer-eval-baseline.json] \
 *     [--max-drop 0.15]
 *
 * Boots a throwaway Locus data dir, enables one built-in provider (matched by kind or name;
 * `LOCUS_BENCH_BASE_URL` overrides its base URL), reviews the fixture PRs in
 * `src/evals/reviewerEvalCases.ts` as dry runs on the shipped reviewer defaults, writes the run
 * and its score as JSON, and exits 1 when recall or the precision proxy drops more than the
 * allowed amount below the baseline. Without an API key it prints a notice and exits 0.
 * Exit 2: setup problem.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SlackBenchmarkRun, SlackBenchmarkScore } from "@locus/shared";
import { JsonStore } from "../src/core/store.js";
import {
  reviewerEvalConfig,
  reviewerEvalGate,
  runReviewerEval,
  type ReviewerEvalBaseline,
} from "../src/evals/reviewerEval.js";
import { REVIEWER_EVAL_CASES } from "../src/evals/reviewerEvalCases.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

function notice(text: string) {
  console.log(process.env.GITHUB_ACTIONS ? `::notice title=Reviewer eval::${text}` : text);
}

const pct = (value: number | undefined) =>
  value === undefined ? "-" : `${Math.round(value * 100)}%`;

function summaryMarkdown(run: SlackBenchmarkRun, score: SlackBenchmarkScore, gate: string) {
  const rows = run.cases.map((row, i) => {
    const s = score.perCase[i]!;
    const why = (row.reason ?? "").replace(/\|/g, "\\|").slice(0, 120);
    return `| ${row.caseId} | ${row.status} | ${s.found.length}/${s.expected} | ${s.matched}/${s.findings} | ${why} |`;
  });
  return [
    "### Slack reviewer eval",
    "",
    `Recall ${pct(score.recall)} · precision proxy ${pct(score.precisionProxy)} · ${score.usd != null ? `$${score.usd.toFixed(4)}` : "cost unknown"} · ${gate}`,
    "",
    "| Case | Result | Bugs found | Findings matched | Why |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

async function main(): Promise<number> {
  const apiKey = process.env.LOCUS_BENCH_API_KEY?.trim();
  if (!apiKey) {
    notice("LOCUS_BENCH_API_KEY is not set; skipping the reviewer eval.");
    return 0;
  }
  const providerName = arg("provider") ?? process.env.LOCUS_BENCH_PROVIDER;
  const model = arg("model") ?? process.env.LOCUS_BENCH_MODEL;
  if (!providerName || !model) {
    console.error(
      "Pass --provider <kind|name> and --model <id> (or LOCUS_BENCH_PROVIDER / _MODEL).",
    );
    return 2;
  }
  const out = resolve(arg("out") ?? "reviewer-eval-run.json");
  const baselinePath = arg("baseline") ?? process.env.LOCUS_REVIEWER_EVAL_BASELINE;
  const maxDropRaw = arg("max-drop") ?? process.env.LOCUS_REVIEWER_EVAL_MAX_DROP;
  const caseIds = (arg("case") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const cases = caseIds.length
    ? REVIEWER_EVAL_CASES.filter((row) => caseIds.includes(row.id))
    : REVIEWER_EVAL_CASES;
  if (!cases.length) {
    console.error(`No case matches ${caseIds.join(", ")}.`);
    return 2;
  }

  const dataDir = await mkdtemp(join(tmpdir(), "locus-reviewer-eval-"));
  try {
    const store = new JsonStore(dataDir);
    await store.init();
    const config = await store.loadConfig();
    const wanted = providerName.toLowerCase();
    const matches = config.providers.filter(
      (p) => p.kind.toLowerCase() === wanted || p.name.toLowerCase() === wanted,
    );
    const provider =
      matches.length === 1 ? matches[0] : matches.find((p) => p.name.toLowerCase() === wanted);
    if (!provider) {
      console.error(
        `No single built-in provider matches "${providerName}". Use one of: ${config.providers.map((p) => p.name).join(", ")}`,
      );
      return 2;
    }
    provider.apiKey = apiKey;
    provider.enabled = true;
    if (process.env.LOCUS_BENCH_BASE_URL?.trim())
      provider.baseUrl = process.env.LOCUS_BENCH_BASE_URL.trim();
    if (!provider.models.includes(model)) provider.models = [...provider.models, model];
    await store.saveConfig(reviewerEvalConfig(config, { providerId: provider.id, model }));

    console.log(`Reviewing ${cases.length} fixture PRs on ${provider.name} ${model}`);
    const { run, score } = await runReviewerEval({
      store,
      cases,
      onCase: (row) => {
        const s = scoreRow(row.findings?.length ?? 0, row.expected.length);
        console.log(
          `${row.status.padEnd(7)} ${row.caseId} · ${s}${row.reason ? ` · ${row.reason}` : ""}`,
        );
      },
    });
    writeFileSync(out, `${JSON.stringify({ ...run, model, score }, null, 2)}\n`);
    console.log(`Wrote ${out}`);

    let exit = 0;
    let gateText = `recall ${pct(score.recall)}, precision proxy ${pct(score.precisionProxy)}; no baseline`;
    if (baselinePath) {
      const baseline = JSON.parse(
        readFileSync(resolve(baselinePath), "utf8"),
      ) as ReviewerEvalBaseline;
      const maxDrop =
        maxDropRaw !== undefined && maxDropRaw !== "" ? Number(maxDropRaw) : baseline.maxDrop;
      const gate = reviewerEvalGate(
        score,
        baseline,
        Number.isFinite(maxDrop) ? maxDrop : undefined,
      );
      gateText = gate.message;
      if (!gate.ok) {
        if (process.env.GITHUB_ACTIONS)
          console.log(`::error title=Reviewer eval regression::${gate.message}`);
        exit = 1;
      }
    }
    console.log(`Gate: ${gateText}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(run, score, gateText));
    }
    return exit;
  } finally {
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function scoreRow(findings: number, expected: number): string {
  return expected
    ? `${findings} finding(s), ${expected} planted`
    : `${findings} finding(s) on a clean PR`;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    process.exit(2);
  },
);
