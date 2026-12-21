/**
 * Review before the PR (`POST /api/slack/reviewers/:id/local-review`, `locus review`): a dry run
 * of a local branch, from a base/head pair on the forge or a unified diff sent with the request.
 * Nothing is posted to Slack or the forge. The branch's last findings are kept so they can be
 * dismissed, and those dismissals carry over to the branch's PR (`slackLocalBranchDismissed`).
 * See docs/slack-pr-reviewer/when-it-reviews.md#review-before-the-pr.
 */
import { randomUUID } from "node:crypto";
import {
  dismissSlackLocalFindings,
  mergeSlackRepoNotes,
  parseSlackLocalReviewRequest,
  pruneSlackLocalBranches,
  slackDiffAnchors,
  slackDismissReason,
  slackLocalBranchKey,
  slackLocalDiffFiles,
  slackLocalReviewLabel,
  slackLocalReviewPull,
  slackLocalSameFiles,
  slackPriorFindings,
  slackRepoNotesKey,
  type GitForgeAccount,
  type LocusConfig,
  type ParsedPullUrl,
  type PullFile,
  type SlackPriorFinding,
  type SlackReviewComment,
  type SlackReviewRun,
  type SlackReviewTriage,
  type SlackReviewer,
} from "@locus/shared";
import type { SlackReviewerForge } from "./reviewerDeps.js";
import type { ReviewPull } from "./reviewRun.js";
import type { SlackReviewTraceRecorder } from "./reviewTrace.js";
import {
  reviewerStateFor,
  type ReviewJob,
  type SlackLocalReviewJob,
  type StateFile,
} from "./reviewerState.js";

/** A bad request (400) or an unknown reviewer (404). */
export class SlackLocalReviewError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 = 400,
  ) {
    super(message);
  }
}

/** What the service lends: its config, state, clock, and a dry-run queue for the job. */
export interface SlackLocalReviewHost {
  loadConfig(): Promise<LocusConfig>;
  loadState(): Promise<StateFile>;
  saveState(): Promise<void>;
  now(): number;
  /** Queue the job like any review and resolve with its run. */
  run(job: ReviewJob): Promise<SlackReviewRun>;
}

/** The endpoint's answer. */
export interface SlackLocalReviewResult {
  reviewerId: string;
  repo: string;
  branch?: string;
  outcome: SlackReviewRun["outcome"];
  reason?: string;
  findings: SlackReviewComment[];
  summary?: string;
  risk?: SlackReviewTriage["risk"];
  model?: string;
  usage?: SlackReviewRun["usage"];
  usd?: number;
  traceId?: string;
  /** Findings left out because they were dismissed on this branch before. */
  dismissed: number;
}

async function reviewerFor(host: SlackLocalReviewHost, id: string): Promise<SlackReviewer> {
  const reviewer = ((await host.loadConfig()).slackReviewers ?? []).find((row) => row.id === id);
  if (!reviewer) throw new SlackLocalReviewError(`No Slack reviewer ${id}`, 404);
  return reviewer;
}

/** Review a local branch as a dry run; keep its findings for `dismiss` when a branch is named. */
export async function reviewLocalBranch(
  host: SlackLocalReviewHost,
  reviewerId: string,
  body: unknown,
): Promise<SlackLocalReviewResult> {
  let request;
  try {
    request = parseSlackLocalReviewRequest(body);
  } catch (err) {
    throw new SlackLocalReviewError(err instanceof Error ? err.message : String(err));
  }
  const reviewer = await reviewerFor(host, reviewerId);
  const pr = slackLocalReviewPull(request.repo);
  const local: SlackLocalReviewJob = {
    id: randomUUID(),
    base: request.base,
    ...(request.head ? { head: request.head } : {}),
    ...(request.diff ? { diff: request.diff } : {}),
    ...(request.branch ? { branch: request.branch } : {}),
    ...(request.baseBranch ? { baseBranch: request.baseBranch } : {}),
    ...(request.title ? { title: request.title } : {}),
    ...(request.description ? { description: request.description } : {}),
  };
  const url = `${pr.repoUrl}/tree/${encodeURI(request.branch ?? request.head ?? request.base)}`;
  const run = await host.run({
    reviewer,
    pr,
    url,
    channelId: reviewer.channelId,
    dryRun: true,
    local,
  });
  const findings = run.findings ?? [];
  const state = await host.loadState();
  const rs = reviewerStateFor(state, reviewer);
  const key = request.branch ? slackLocalBranchKey(pr, request.branch) : undefined;
  const before = key ? rs.localBranches?.[key] : undefined;
  if (key && (run.outcome !== "failed" || before)) {
    const records = pruneSlackLocalBranches(rs.localBranches, host.now());
    const kept =
      run.outcome === "failed" || run.outcome === "skipped"
        ? (before?.findings ?? [])
        : slackPriorFindings(findings, slackDiffAnchors(local.files ?? []));
    delete records[key];
    records[key] = {
      at: new Date(host.now()).toISOString(),
      base: request.base,
      ...(request.head ? { head: request.head } : {}),
      findings: kept,
      ...(before?.dismissed?.length ? { dismissed: before.dismissed } : {}),
    };
    rs.localBranches = records;
    await host.saveState().catch(() => undefined);
  }
  return {
    reviewerId,
    repo: request.repo,
    ...(request.branch ? { branch: request.branch } : {}),
    outcome: run.outcome,
    ...(run.reason ? { reason: run.reason } : {}),
    findings,
    ...(run.summary ? { summary: run.summary } : {}),
    ...(run.triage?.risk ? { risk: run.triage.risk } : {}),
    ...(run.model ? { model: run.model } : {}),
    ...(run.usage ? { usage: run.usage } : {}),
    ...(run.usd !== undefined ? { usd: run.usd } : {}),
    ...(run.traceId ? { traceId: run.traceId } : {}),
    dismissed: local.carried ?? 0,
  };
}

/**
 * `{ repo, branch, ids: number[] | "all", reason? }`: dismiss findings of the branch's last local
 * review. With `learnFromDismissals` they also join the repo's notes, as Slack dismissals do.
 */
export async function dismissLocalFindings(
  host: SlackLocalReviewHost,
  reviewerId: string,
  body: unknown,
): Promise<{ dismissed: Array<SlackPriorFinding & { id: number }>; total: number }> {
  const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const repo = typeof raw.repo === "string" ? raw.repo.trim() : "";
  const branch = typeof raw.branch === "string" ? raw.branch.trim() : "";
  let pr: ParsedPullUrl;
  try {
    pr = slackLocalReviewPull(repo);
  } catch (err) {
    throw new SlackLocalReviewError(err instanceof Error ? err.message : String(err));
  }
  if (!branch) throw new SlackLocalReviewError("branch is required");
  const ids =
    raw.ids === "all"
      ? ("all" as const)
      : Array.isArray(raw.ids)
        ? raw.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];
  if (ids !== "all" && !ids.length)
    throw new SlackLocalReviewError("ids must list finding numbers");
  const reason = typeof raw.reason === "string" ? raw.reason.slice(0, 500) : "";
  const reviewer = await reviewerFor(host, reviewerId);
  const state = await host.loadState();
  const rs = reviewerStateFor(state, reviewer);
  const record = rs.localBranches?.[slackLocalBranchKey(pr, branch)];
  if (!record?.findings.length) {
    throw new SlackLocalReviewError(`No local review of ${branch} with findings to dismiss`, 404);
  }
  const added = dismissSlackLocalFindings(record, ids, host.now());
  if (ids !== "all" && !added.length && !ids.some((id) => record.findings[id - 1])) {
    throw new SlackLocalReviewError(
      `The last local review of ${branch} has findings #1–#${record.findings.length}. None of them matched.`,
    );
  }
  if (reviewer.learnFromDismissals && added.length) {
    const at = new Date(host.now()).toISOString();
    const notesKey = slackRepoNotesKey(pr);
    const notes = (rs.repoNotes ??= {});
    notes[notesKey] = mergeSlackRepoNotes(
      notes[notesKey],
      added.map((row) => ({
        path: row.path,
        severity: row.severity,
        body: row.body,
        reason: slackDismissReason(reason),
        pr: slackLocalReviewLabel(pr, branch),
        at,
      })),
    );
  }
  await host.saveState().catch(() => undefined);
  return { dismissed: added, total: record.dismissed?.length ?? 0 };
}

/**
 * The pipeline's PR read for a local review: the diff from the request, or the forge's compare
 * of base and head, as a PR with number 0. Without a commit on the forge that matches the diff,
 * clone-based tools are off (`noClone`, with a trace note). Sets `local.files` for the findings'
 * anchors.
 */
export async function readLocalReviewPull(
  forge: SlackReviewerForge,
  account: GitForgeAccount,
  pr: ParsedPullUrl,
  local: SlackLocalReviewJob,
  now: number,
  trace?: SlackReviewTraceRecorder,
): Promise<{ pull: ReviewPull; noClone: boolean } | { reason: string }> {
  const compare = (head: string) =>
    forge.compareCommits?.(account, pr.owner, pr.repo, local.base, head).catch(() => undefined);
  let files: PullFile[];
  let noClone = false;
  if (local.diff) {
    files = slackLocalDiffFiles(local.diff);
    if (!files.length) return { reason: "the diff has no file changes" };
    const onForge = local.head ? await compare(local.head) : undefined;
    if (!onForge?.length || !slackLocalSameFiles(files, onForge)) {
      noClone = true;
      trace?.note(
        "Local review of a sent diff: no commit on the forge matches it, so the clone and the tools that read it are off.",
      );
    }
  } else {
    const head = local.head!;
    const read = await compare(head);
    if (!read?.length) {
      return {
        reason: `couldn't read the diff from ${local.base.slice(0, 12)} to ${head.slice(0, 12)} on the forge. Push the branch, or send the diff`,
      };
    }
    files = read;
  }
  local.files = files;
  trace?.note(
    `Local review of ${local.branch ?? "a local branch"}: ${files.length} file${files.length === 1 ? "" : "s"} against ${local.base.slice(0, 12)}. Nothing is posted.`,
  );
  const at = new Date(now).toISOString();
  const pull = {
    repoId: "",
    forge: account.kind,
    number: 0,
    title: local.title ?? `Local branch ${local.branch ?? ""}`.trim(),
    state: "open",
    headRef: local.branch ?? "",
    baseRef: local.baseBranch ?? local.base,
    headSha: noClone ? local.base : (local.head ?? local.base),
    url: pr.repoUrl,
    updatedAt: at,
    ...(local.description ? { body: local.description } : {}),
    labels: [],
    files,
    comments: [],
    commits: [],
    checks: [],
  } as unknown as ReviewPull;
  return { pull, noClone };
}
