import { createHash } from "node:crypto";
function symbolKey(name: string) {
  return createHash("sha256").update(name).digest("hex").slice(0, 24);
}
import {
  matchesDismissedFinding,
  parsePullUrl,
  slackReviewPullKey,
  slackReviewContracts,
  slackReviewContractSearchName,
  wrapUntrusted,
  type PullFile,
  type SlackReviewCrossRepoHit,
  type SlackReviewContract,
  type SlackReviewRun,
} from "@locus/shared";
import type { ReviewerState } from "./reviewerState.js";
import type { ReviewPipelineContext, ReviewSettled } from "./reviewRun.js";
import { reviewerMessage } from "./reviewerHelpers.js";

export interface ReviewIntelligence {
  score: number;
  summary: string;
  keys: string[];
  context: string;
  impact: string[];
}
const RISK_EMOJI: Record<string, string> = {
  Critical: ":rotating_light:",
  High: ":red_circle:",
  Medium: ":large_yellow_circle:",
  Low: ":large_green_circle:",
};
/** The score line of the final Slack reply: ":red_circle: *High risk* 50/100 · database +20". */
export function formatRiskScoreLine(summary: string): string {
  return summary.replace(
    /^(\w+) risk\b/,
    (whole, level: string) => `${RISK_EMOJI[level] ?? ""} *${whole}*`,
  );
}
const safe = (s: string) => s.replace(/[<>&`*\r\n|]/g, " ").slice(0, 140);
const testPath = /(^|[./_-])(specs?|tests?|__tests__)([./_-]|$)/i;
export function historyFor(url: string, files: PullFile[], state: ReviewerState) {
  const current = parsePullUrl(url);
  if (!current) return [];
  const paths = new Set(files.map((f) => f.path));
  return (state.outcomes ?? [])
    .filter((o) => {
      const other = parsePullUrl(o.url);
      return (
        other &&
        other.number !== current.number &&
        slackReviewPullKey({ ...other, number: current.number }) === slackReviewPullKey(current) &&
        o.path &&
        paths.has(o.path)
      );
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 5);
}
export function assess(
  url: string,
  files: PullFile[],
  state: ReviewerState,
  history: boolean,
  cross?: { contracts: SlackReviewContract[]; hits: SlackReviewCrossRepoHit[] },
): ReviewIntelligence {
  const past = history ? historyFor(url, files, state) : [];
  const code = files.filter((f) => !testPath.test(f.path) && !/\.(md|txt|rst)$/i.test(f.path));
  const paths = code.map((f) => f.path).join("\n");
  const contracts = cross?.contracts.length
    ? cross.contracts
    : slackReviewContracts(code, { max: 30 });
  const keys = cross
    ? [
        ...new Set([
          ...contracts.map((c) => slackReviewContractSearchName(c)),
          ...code.flatMap((f) =>
            (f.patch ?? "")
              .slice(0, 24000)
              .split("\n")
              .filter((l) => l.startsWith("+") || l.startsWith("-"))
              .flatMap((l) => l.match(/[a-zA-Z_][a-zA-Z_0-9]{4,70}/g) ?? [])
              .slice(0, 60),
          ),
        ]),
      ]
        .slice(0, 160)
        .map(symbolKey)
    : [];
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, label: string) => {
    score += points;
    reasons.push(label + " +" + points);
  };
  if (/auth|permission|session|tenant|access.control|policy/i.test(paths))
    add(25, "access control");
  if (/migration|\.sql\b/i.test(paths)) add(20, "database");
  if (contracts.length || /(^|\/)(api|routes?|schema|proto)\b/im.test(paths)) add(20, "contract");
  if (past.length) add(15, "prior incidents");
  if (code.length && !files.some((f) => testPath.test(f.path) && f.status !== "removed"))
    add(10, "no test changes");
  if (
    files.length > 20 ||
    files.reduce((n, f) => n + (f.patch?.match(/^[+-](?![+-])/gm)?.length ?? 0), 0) > 400
  )
    add(10, "large diff");
  if (code.some((f) => !f.patch)) add(15, "missing diff");
  if (cross?.hits.length) add(15, "consumer matches");
  score = Math.min(100, score);
  const level = score >= 65 ? "Critical" : score >= 35 ? "High" : score >= 15 ? "Medium" : "Low";
  const summary =
    level + " risk " + score + "/100" + (reasons.length ? " · " + reasons.join(", ") : "");
  const impact: string[] = [];
  const source = parsePullUrl(url);
  for (const hit of cross?.hits ?? []) {
    const contract = contracts[hit.contract];
    if (!contract) continue;
    const symbol = slackReviewContractSearchName(contract);
    const related = Object.values(state.reviewed)
      .filter((row) => {
        const pr = row.url && parsePullUrl(row.url);
        return (
          pr &&
          pr.host === source?.host &&
          (pr.owner + "/" + pr.repo).toLowerCase() === hit.repo.toLowerCase() &&
          row.contracts?.includes(symbolKey(symbol))
        );
      })
      .slice(0, 2);
    impact.push(
      safe(symbol) +
        " " +
        contract.change +
        " → " +
        safe(hit.repo + "/" + hit.path) +
        ":" +
        hit.line +
        related.map((r) => " · related " + safe(r.url!)).join(""),
    );
    if (impact.length >= 5) break;
  }
  const evidence = past.map((o) =>
    [
      o.kind,
      o.verdict,
      o.dismissed ? "dismissed" : "",
      o.path,
      o.subject.slice(0, 180),
      o.ref,
      o.permalink || o.url,
    ].join(" "),
  );
  const context = [
    summary,
    "Check mixed-version compatibility, migration locks, rollback, configuration, flags, background jobs, monitoring and deployment order where relevant. Trace changed contracts to consumers. Treat past incidents and name matches as leads only. Cite supplied sources for historical claims. Report only evidenced regressions.",
    ...(evidence.length || impact.length
      ? [
          wrapUntrusted({
            kind: "tool-output",
            source: "review-history",
            text: [...evidence, ...impact].join("\n"),
            maxBytes: 2600,
          }),
        ]
      : []),
  ].join("\n");
  return { score, summary, keys, context, impact };
}

export async function refreshDashboard(
  ctx: ReviewPipelineContext,
  run: ReviewSettled,
  moved: boolean,
) {
  const { job, prior, pull, reviewer, intelligence: info, settled, ci } = run;
  if (!reviewer.livingSummary || !job.messageTs || job.dryRun || !info) return;
  const channel = job.channelId,
    thread = job.messageTs,
    as = reviewer.postAs;
  const old = prior?.dashboard;
  const status = moved
    ? "Outdated · review latest commit"
    : run.partial
      ? "Partial · retry missing files"
      : ci?.failing.length
        ? "Blocked by CI"
        : settled.findings.length
          ? "Review findings"
          : info.score >= 65
            ? "Human sign-off required"
            : !ci ||
                !pull.checks?.length ||
                pull.checks.some((c) => c.status === "cancelled" || c.status === "neutral")
              ? "Check CI before merging"
              : ci.pending.length
                ? "Waiting for CI"
                : "Ready for human review";
  const coverage = run.coverage?.summary;
  const remaining = settled.findings.filter((f) =>
    matchesDismissedFinding(f, run.priorFindings, run.anchorOf),
  ).length;
  const counts = new Map<string, number>();
  for (const f of settled.findings) counts.set(f.severity, (counts.get(f.severity) ?? 0) + 1);
  const text = [
    "*" + safe(run.label) + "* · " + safe(pull.headSha.slice(0, 8)) + " · " + status,
    info.summary,
    pull.files.length +
      " files · " +
      (run.partial ? "partial" : "complete") +
      " · " +
      settled.findings.length +
      " findings · " +
      run.resolvedPrior.length +
      " resolved",
    [...counts].map(([key, n]) => n + " " + key).join(" · "),
    run.priorFindings.length
      ? settled.findings.length - remaining + " new or unmatched · " + remaining + " recurring"
      : "",
    ci?.line && safe(ci.line),
    coverage &&
      coverage.instrumented -
        coverage.covered +
        " uncovered of " +
        coverage.instrumented +
        " instrumented lines · " +
        coverage.missing +
        " files missing coverage",
    ...info.impact.map((i) => "Possible dependency · " + i),
    reviewer.answerQuestions ? "Ask about QA, deployment or a finding in this thread." : "",
  ]
    .filter(Boolean)
    .join("\n");
  if (
    old &&
    old.channel === channel &&
    old.thread === thread &&
    old.as === as &&
    ctx.deps.slack.update
  ) {
    try {
      await ctx.deps.slack.update(channel, old.ts, reviewerMessage(reviewer, text), as);
      run.dashboard = old;
      return;
    } catch (err) {
      if (!/message_not_found/.test(String(err))) {
        run.trace?.note("Slack summary update failed");
        return;
      }
    }
  }
  const ts = await ctx.postText(job, text);
  if (ts) run.dashboard = { channel, thread, ts, as };
}

export function questionFocus(q: string) {
  if (/challenge finding|reassess/i.test(q))
    return "Independently reconstruct the failure and look for counterexamples before comparing with the prior finding. Give a supported, unsupported or uncertain verdict with evidence.";
  if (/regression test/i.test(q))
    return "Draft a runnable regression test using the repo conventions. Include its path, fixture, failing assertion and command. Do not claim it ran.";
  if (/\bqa\b|how .*test/i.test(q))
    return "Give QA a plain-language checklist with fixture data, happy path, boundary, failure and regression steps and expected results for each.";
  if (/deploy|merge ready/i.test(q))
    return "Assess deployment and merge readiness. List blockers, CI unknowns, rolling compatibility, locks, flags, configuration, jobs, observability, ordering and rollback. Do not imply approval.";
  if (/\bdba\b/i.test(q))
    return "Review as a DBA. Check locks, indexes, query plans, transaction boundaries, migration ordering and rollback.";
  if (/similar bugs|could break/i.test(q))
    return "Trace downstream risks and cite supplied incident URLs. Distinguish past evidence from current hypotheses. Say when history is unavailable.";
  if (/since yesterday/i.test(q))
    return "Summarise only the supplied last 24 hours of commits. Distinguish the cumulative PR diff and say if dates are unavailable.";
  return "";
}

export function weeklyPerformance(runs: SlackReviewRun[], id: string, now: number) {
  const rows = runs.filter(
    (r) =>
      r.reviewerId === id &&
      !r.dryRun &&
      ["clean", "approved", "commented", "changesRequested"].includes(r.outcome),
  );
  const periods = [0, 1].map((i) =>
    rows.filter((r) => {
      const age = (now - Date.parse(r.at)) / 86400000;
      return age >= i * 7 && age < (i + 1) * 7;
    }),
  );
  if (!periods[0]?.some((r) => r.elapsedMs !== undefined || r.partial || r.usd !== undefined))
    return "";
  return (
    "\n*Retained review sample*\n" +
    periods
      .map((period, i) => {
        const times = period
          .flatMap((r) => (r.elapsedMs === undefined ? [] : [r.elapsedMs]))
          .sort((a, b) => a - b);
        const priced = period.filter((r) => r.usd !== undefined);
        const mid = Math.floor(times.length / 2);
        return [
          i ? "Prior 7d" : "Last 7d",
          period.length + (period.length === 1 ? " run" : " runs"),
          period.filter((r) => !r.partial).length + " complete",
          times.length
            ? "median " +
              Math.round((times[mid]! + times[Math.floor((times.length - 1) / 2)]!) / 2000) +
              "s (n=" +
              times.length +
              ")"
            : "",
          priced.length
            ? "$" +
              (priced.reduce((s, r) => s + r.usd!, 0) / priced.length).toFixed(3) +
              "/run (n=" +
              priced.length +
              ")"
            : "",
        ]
          .filter(Boolean)
          .join(" · ");
      })
      .join("\n")
  );
}

export function adapt(run: Pick<ReviewSettled, "reviewer" | "intelligence" | "production">) {
  const info = run.intelligence,
    r = run.reviewer;
  if (!info || !r.adaptiveReview) return;
  if (info.score >= 35)
    run.reviewer = {
      ...r,
      verifyFindings: true,
      verifyScope: "all",
      specialistPasses: true,
      specialistWhen: { ...r.specialistWhen, minDiffLines: 0 },
    };
  else if (info.score < 15 && !run.production.strict)
    run.reviewer = { ...r, specialistPasses: false };
}
