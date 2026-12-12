/**
 * Coverage of changed lines (`coverage`): find the coverage report CI already made for the PR head
 * and say which added lines no test runs. Sources, in order: a CI artifact (GitHub Actions
 * artifact by name; on GitLab, the artifacts of the job with that name), then `path` in the clone
 * (or, without a clone, read through the forge at the head commit). Codecov is not read: Locus has
 * no stored Codecov credential to read it with. Never fails or holds up a review for long: one
 * overall timeout, and a missing report or an error is a trace note.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  buildSlackReviewCoverage,
  formatSlackCoverageNote,
  formatSlackCoverageVar,
  mergeSlackCoverageFindings,
  mergeSlackCoverageReports,
  parseSlackCoverageReport,
  pickSlackCoverageReportFiles,
  slackCoverageFindings,
  slackCoverageOfChanges,
  slackCoverageReportRank,
  summarizeSlackCoverage,
  type GitForgeAccount,
  type PullFile,
  type SlackCoverageFileResult,
  type SlackCoverageSummary,
  type SlackReviewComment,
  type SlackReviewCoverage,
  type SlackReviewResult,
} from "@locus/shared";
import {
  forgeJson,
  githubAuthHeaders,
  gitlabAuthHeaders,
  gitlabProject,
  apiRoot,
  type ForgeFetcher,
} from "../git/forgeHttp.js";
import { resolveCheckoutPath } from "./reviewCheckout.js";
import { listZipEntries, readZipEntryText } from "./reviewCoverageZip.js";
import type { ReviewCheckout } from "./reviewCheckout.js";
import type { ReviewAnnounced, ReviewModelRan, ReviewPipelineContext } from "./reviewRun.js";

/** All coverage lookups of one review together. */
export const REVIEW_COVERAGE_TIMEOUT_MS = 45_000;
/** Largest artifact zip downloaded. */
export const REVIEW_COVERAGE_ARTIFACT_MAX_BYTES = 50 * 1024 * 1024;
/** Largest single report file read (from a zip or the clone). */
export const REVIEW_COVERAGE_FILE_MAX_BYTES = 50 * 1024 * 1024;
/** Names tried inside a `path` that is a folder, or through the forge. */
const REPORT_NAMES = [
  "lcov.info",
  "coverage-final.json",
  "cobertura-coverage.xml",
  "coverage.xml",
  "coverage-summary.json",
];

/** Report files found in one place, with a label for the trace and the prompt. */
export interface CoverageFound {
  label: string;
  files: Array<{ name: string; text: string }>;
}

/** Where a lookup ended: the report files, or why there are none. */
export type CoverageLookup = { found: CoverageFound } | { note: string };

export interface ReviewCoverageRead {
  summary?: SlackCoverageSummary;
  results: SlackCoverageFileResult[];
  /** The fenced "Coverage of changed lines" section; empty for a CLI agent or with no report. */
  section: string;
  /** Minor `tests` findings for the largest uncovered ranges (`findings` on). */
  findings: SlackReviewComment[];
  notes: string[];
}

export const NO_COVERAGE: ReviewCoverageRead = {
  results: [],
  section: "",
  findings: [],
  notes: [],
};

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 120);
}

/** A response body as a buffer, refusing one over `max` bytes. */
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const length = Number(res.headers.get("content-length"));
  if (Number.isFinite(length) && length > max) throw new Error(`artifact is over ${max} bytes`);
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`artifact is over ${max} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Download a zip that the API answers with a redirect to signed storage (no token sent there). */
async function downloadZip(
  fetchFn: ForgeFetcher,
  url: string,
  headers: Record<string, string>,
): Promise<Buffer> {
  const res = await fetchFn(url, { headers, redirect: "manual" });
  const location = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && location) {
    const blob = await fetchFn(location, { redirect: "follow" });
    if (!blob.ok) throw new Error(`download failed (HTTP ${blob.status})`);
    return readCapped(blob, REVIEW_COVERAGE_ARTIFACT_MAX_BYTES);
  }
  if (!res.ok) {
    throw new Error(
      res.status === 403 || res.status === 401
        ? "the token can't read Actions artifacts"
        : `download failed (HTTP ${res.status})`,
    );
  }
  return readCapped(res, REVIEW_COVERAGE_ARTIFACT_MAX_BYTES);
}

/** The best report files in a zip, as text. */
export function coverageFilesFromZip(buf: Buffer): Array<{ name: string; text: string }> {
  const entries = listZipEntries(buf);
  const picked = pickSlackCoverageReportFiles(entries.map((row) => row.name));
  return picked.flatMap((name) => {
    const entry = entries.find((row) => row.name === name)!;
    try {
      return [{ name, text: readZipEntryText(buf, entry, REVIEW_COVERAGE_FILE_MAX_BYTES) }];
    } catch {
      return [];
    }
  });
}

type ArtifactInput = {
  fetchFn: ForgeFetcher;
  account: GitForgeAccount;
  pr: { owner: string; repo: string };
  headSha: string;
  artifact: string;
};

const sameSha = (a: unknown, b: string) =>
  typeof a === "string" && Boolean(a) && Boolean(b) && (a.startsWith(b) || b.startsWith(a));

/** GitHub Actions: the newest unexpired artifact with that name from a run at the head commit. */
export async function githubCoverageArtifact(input: ArtifactInput): Promise<CoverageLookup> {
  const { fetchFn, account, pr, headSha, artifact } = input;
  const base = `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}`;
  const listed = await forgeJson<{
    artifacts?: Array<{
      id?: number;
      name?: string;
      expired?: boolean;
      size_in_bytes?: number;
      workflow_run?: { head_sha?: string };
    }>;
  }>(
    fetchFn,
    account,
    `${base}/actions/artifacts?name=${encodeURIComponent(artifact)}&per_page=50`,
    undefined,
    githubAuthHeaders,
  );
  if (!listed.ok) {
    return {
      note:
        listed.status === 403 || listed.status === 401
          ? "the token can't list Actions artifacts"
          : `listing artifacts failed (HTTP ${listed.status})`,
    };
  }
  const rows = (listed.json.artifacts ?? []).filter(
    (row) => row.name === artifact && sameSha(row.workflow_run?.head_sha, headSha),
  );
  const row = rows.find((item) => !item.expired);
  if (!row?.id) {
    return {
      note: rows.length
        ? `artifact \`${artifact}\` for ${headSha.slice(0, 7)} has expired`
        : `no artifact \`${artifact}\` from a workflow run at ${headSha.slice(0, 7)}`,
    };
  }
  if ((row.size_in_bytes ?? 0) > REVIEW_COVERAGE_ARTIFACT_MAX_BYTES) {
    return { note: `artifact \`${artifact}\` is too large to read` };
  }
  const zip = await downloadZip(
    fetchFn,
    `${apiRoot(account)}${base}/actions/artifacts/${row.id}/zip`,
    githubAuthHeaders(account),
  );
  const files = coverageFilesFromZip(zip);
  if (!files.length) return { note: `artifact \`${artifact}\` holds no coverage report` };
  return { found: { label: `artifact \`${artifact}\``, files } };
}

/** GitLab: the artifacts of the newest job with that name in a pipeline for the head commit. */
export async function gitlabCoverageArtifact(input: ArtifactInput): Promise<CoverageLookup> {
  const { fetchFn, account, pr, headSha, artifact } = input;
  const base = `/projects/${gitlabProject(pr.owner, pr.repo)}`;
  const pipelines = await forgeJson<Array<{ id?: number }>>(
    fetchFn,
    account,
    `${base}/pipelines?sha=${encodeURIComponent(headSha)}&per_page=5`,
    undefined,
    gitlabAuthHeaders,
  );
  if (!pipelines.ok) return { note: `listing pipelines failed (HTTP ${pipelines.status})` };
  const wanted = artifact.toLowerCase();
  for (const pipeline of (Array.isArray(pipelines.json) ? pipelines.json : []).slice(0, 5)) {
    if (!pipeline.id) continue;
    const jobs = await forgeJson<
      Array<{ id?: number; name?: string; status?: string; artifacts_file?: { filename?: string } }>
    >(
      fetchFn,
      account,
      `${base}/pipelines/${pipeline.id}/jobs?per_page=100`,
      undefined,
      gitlabAuthHeaders,
    );
    if (!jobs.ok || !Array.isArray(jobs.json)) continue;
    const job = jobs.json.find(
      (row) => row.id && row.name?.toLowerCase() === wanted && row.artifacts_file?.filename,
    );
    if (!job) continue;
    const zip = await downloadZip(
      fetchFn,
      `${apiRoot(account)}${base}/jobs/${job.id}/artifacts`,
      gitlabAuthHeaders(account),
    );
    const files = coverageFilesFromZip(zip);
    if (!files.length) return { note: `job \`${job.name}\`'s artifacts hold no coverage report` };
    return { found: { label: `job \`${job.name}\` artifacts`, files } };
  }
  return { note: `no job \`${artifact}\` with artifacts in a pipeline at ${headSha.slice(0, 7)}` };
}

/** The artifact lookup for the account's forge; a note on forges without one. */
export async function coverageArtifact(input: ArtifactInput): Promise<CoverageLookup> {
  if (input.account.kind === "github") return githubCoverageArtifact(input);
  if (input.account.kind === "gitlab") return gitlabCoverageArtifact(input);
  return { note: `CI artifacts aren't read on ${input.account.kind}` };
}

/** `path` in the clone: a report file, or a folder searched two levels deep for one. */
export async function coverageFromCheckout(dir: string, path: string): Promise<CoverageLookup> {
  const target = await resolveCheckoutPath(dir, path);
  if ("error" in target) return { note: `\`${path}\`: ${target.error}` };
  const info = await stat(target.abs).catch(() => undefined);
  if (!info) return { note: `\`${path}\` isn't in the clone` };
  const read = async (abs: string, name: string) => {
    const size = (await stat(abs)).size;
    if (size > REVIEW_COVERAGE_FILE_MAX_BYTES) return [];
    return [{ name, text: await readFile(abs, "utf8") }];
  };
  if (info.isFile()) {
    const files = await read(target.abs, path);
    return files.length
      ? { found: { label: `\`${path}\``, files } }
      : { note: `\`${path}\` is too large to read` };
  }
  const names: string[] = [];
  for (const entry of await readdir(target.abs, { withFileTypes: true })) {
    if (entry.isFile()) names.push(entry.name);
    else if (entry.isDirectory() && !entry.name.startsWith(".")) {
      const inner = await readdir(join(target.abs, entry.name), { withFileTypes: true }).catch(
        () => [],
      );
      for (const row of inner) if (row.isFile()) names.push(`${entry.name}/${row.name}`);
    }
  }
  const picked = pickSlackCoverageReportFiles(names);
  const files = (
    await Promise.all(picked.map((name) => read(join(target.abs, name), `${path}/${name}`)))
  ).flat();
  return files.length
    ? { found: { label: `\`${path}\``, files } }
    : { note: `no coverage report in \`${path}\`` };
}

/** `path` read through the forge at the head commit, for a review without a clone. */
export async function coverageFromForge(
  readForgeFile: (path: string) => Promise<string | undefined>,
  path: string,
): Promise<CoverageLookup> {
  const tries = slackCoverageReportRank(path)
    ? [path]
    : REPORT_NAMES.map((name) => `${path.replace(/\/+$/, "")}/${name}`);
  for (const name of tries) {
    const text = await readForgeFile(name).catch(() => undefined);
    if (text) return { found: { label: `\`${name}\``, files: [{ name, text }] } };
  }
  return { note: `\`${path}\` isn't at the head commit` };
}

/** Parse what a lookup found and count the PR's changed lines against it. */
export function coverageFromFound(
  found: CoverageFound,
  input: {
    settings: SlackReviewCoverage;
    files: ReadonlyArray<Pick<PullFile, "path" | "patch" | "status">>;
    ignorePaths?: readonly string[];
    /** A CLI agent's prompt is already sized: no section. */
    withSection: boolean;
  },
): ReviewCoverageRead {
  const report = mergeSlackCoverageReports(
    found.files.flatMap((file) => {
      const parsed = parseSlackCoverageReport(file.name, file.text);
      return parsed ? [parsed] : [];
    }),
  );
  if (!report)
    return {
      ...NO_COVERAGE,
      notes: [`Coverage: ${found.label} isn't a coverage report I can read`],
    };
  const results = slackCoverageOfChanges(report, input.files, {
    ...(input.ignorePaths ? { ignorePaths: input.ignorePaths } : {}),
  });
  const summary = summarizeSlackCoverage(results, {
    source: found.label.replace(/`/g, ""),
    format: report.format,
    minPercent: input.settings.minPercent,
  });
  return {
    summary,
    results,
    section: input.withSection ? buildSlackReviewCoverage(results, summary) : "",
    findings: input.settings.findings
      ? slackCoverageFindings(results, input.settings, summary.source)
      : [],
    notes: [formatSlackCoverageNote(summary)],
  };
}

/** A fetch that gives up when the review's coverage lookups time out. */
function fetchWithSignal(fetchFn: typeof fetch, signal: AbortSignal): typeof fetch {
  return (input, init) =>
    fetchFn(input, {
      ...init,
      signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), signal]),
    });
}

/**
 * Start the artifact lookup (it runs while the repo is cloned). Undefined when coverage is off,
 * for a pinned replay (benchmark, shadow), or with no artifact name.
 */
export function startReviewCoverage(
  ctx: ReviewPipelineContext,
  run: ReviewAnnounced,
  timeoutMs = REVIEW_COVERAGE_TIMEOUT_MS,
): { signal: AbortSignal; artifact: Promise<CoverageLookup> | undefined } | undefined {
  const settings = run.reviewer.coverage;
  if (!settings.enabled || run.job.pin) return undefined;
  const signal = AbortSignal.timeout(timeoutMs);
  const artifact = settings.artifact
    ? coverageArtifact({
        fetchFn: fetchWithSignal(ctx.deps.fetch ?? fetch, signal),
        account: run.account,
        pr: run.pr,
        headSha: run.pull.headSha,
        artifact: settings.artifact,
      }).catch((err: unknown) => ({ note: `artifact lookup failed: ${errorText(err)}` }))
    : undefined;
  return { signal, artifact };
}

/**
 * Finish the lookup after the clone: the artifact, else `path` in the clone (or through the forge
 * without one). Sets `run.coverage` and notes what happened in the trace. Never throws.
 */
export async function finishReviewCoverage(
  ctx: ReviewPipelineContext,
  run: ReviewAnnounced,
  checkout: ReviewCheckout | undefined,
  started: ReturnType<typeof startReviewCoverage>,
): Promise<void> {
  if (!started) return;
  const settings = run.reviewer.coverage;
  const misses: string[] = [];
  try {
    let found: CoverageFound | undefined;
    if (started.artifact) {
      const got = await started.artifact;
      if ("found" in got) found = got.found;
      else misses.push(got.note);
    }
    if (!found && settings.path && !started.signal.aborted) {
      const got = checkout
        ? await coverageFromCheckout(checkout.dir, settings.path)
        : ctx.forge.readFile
          ? await coverageFromForge(
              (path) =>
                ctx.forge.readFile!(run.account, run.pr.owner, run.pr.repo, path, run.pull.headSha),
              settings.path,
            )
          : { note: "no clone to read it from" };
      if ("found" in got) found = got.found;
      else misses.push(got.note);
    }
    if (!found) {
      if (!settings.artifact && !settings.path) misses.push("no artifact or path is set");
      run.trace?.note(`Coverage: no report found (${misses.join("; ")})`);
      run.coverage = NO_COVERAGE;
      return;
    }
    run.coverage = coverageFromFound(found, {
      settings,
      files: run.pull.files,
      ignorePaths: run.reviewer.ignorePaths,
      withSection: !run.pick.cli,
    });
    for (const note of run.coverage.notes) run.trace?.note(note);
  } catch (err) {
    run.trace?.note(`Coverage: lookup failed (${errorText(err)})`);
    run.coverage = NO_COVERAGE;
  }
}

/** Add the coverage findings (`coverage.findings`) to the model's. */
export function withCoverageFindings(
  result: SlackReviewResult,
  run: Pick<ReviewModelRan, "coverage">,
): SlackReviewResult {
  const findings = run.coverage?.findings ?? [];
  return findings.length
    ? { ...result, comments: mergeSlackCoverageFindings(result.comments, findings) }
    : result;
}

/** The coverage line goes under the risk line of the final reply (`{risk}`), whatever the template. */
export function withCoverageVar<T extends { risk: string }>(
  vars: T,
  run: Pick<ReviewModelRan, "coverage">,
): T {
  const line = formatSlackCoverageVar(run.coverage?.summary);
  return line ? { ...vars, risk: `${vars.risk}${line}` } : vars;
}
