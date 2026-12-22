/**
 * Offline replay benchmark for Slack PR reviewers. A set is a list of past PRs pinned to the
 * commits humans reviewed, with the findings a good review should make. A run replays every case
 * through the reviewer's own dry run (nothing posted, nothing recorded in Recent reviews or the
 * accuracy ledger; spend still goes to the daily budget ledger) and scores the findings with
 * `scoreSlackBenchmarkRun`.
 *
 * Files: `<dataDir>/slack-reviewers/benchmarks/<reviewer>/sets/<setId>.json` and
 * `…/<reviewer>/runs/<setId>/<runId>.json`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  compareSlackBenchmarkRuns,
  estimateSlackReviewPreviewUsd,
  isSlackBenchmarkId,
  isSlackBenchmarkSha,
  parseAzureDevOpsUrl,
  parsePullUrl,
  parseSlackReviewPreviewCount,
  parseSlackBenchmarkExpectedList,
  parseSlackBenchmarkName,
  parseSlackBenchmarkOverride,
  parseSlackBenchmarkTolerance,
  pickSlackBenchmarkHead,
  resolveUsageRates,
  scoreSlackBenchmarkRun,
  slackBenchmarkExpectedFromBugs,
  slackBenchmarkExpectedFromHistory,
  slackBenchmarkFinding,
  slackPatchOldRanges,
  slackReviewPullKey,
  slackReviewPullLabel,
  summarizeSlackBenchmarkRun,
  SLACK_BENCHMARK_MAX_BUG_DIFFS_PER_BUILD,
  SLACK_BENCHMARK_MAX_BUILD,
  SLACK_BENCHMARK_MAX_CASES,
  SLACK_BENCHMARK_MAX_EXPECTED,
  SLACK_BENCHMARK_MAX_LATER_BUGS,
  SLACK_BENCHMARK_MAX_LATER_COMMITS,
  SLACK_BENCHMARK_MAX_RUNS,
  SLACK_BENCHMARK_MAX_SETS,
  SLACK_REVIEW_PREVIEW_MAX_REPOS,
  type GitForgeAccount,
  type LocusConfig,
  type ParsedPullUrl,
  type SlackBenchmarkBuildResult,
  type SlackBenchmarkCase,
  type SlackBenchmarkCaseResult,
  type SlackBenchmarkComparison,
  type SlackBenchmarkLaterCommit,
  type SlackBenchmarkOverride,
  type SlackBenchmarkRun,
  type SlackBenchmarkRunWithScore,
  type SlackBenchmarkSet,
  type SlackBenchmarkSetDetail,
  type SlackBenchmarkSetSummary,
  type SlackReviewPreview,
  type SlackReviewPreviewEstimate,
  type SlackReviewPreviewState,
  type SlackReviewRun,
} from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import type { SlackReviewerDeps, SlackReviewerForge } from "./reviewerDeps.js";
import type { SlackReviewPin } from "./reviewerState.js";
import { errorText, pickReviewProvider } from "./reviewerHelpers.js";
import { readSlackBenchmarkHistory } from "./reviewBenchmarkHistory.js";
import {
  findSlackBenchmarkLaterBugs,
  forgeBenchmarkHistory,
  type SlackBenchmarkBugBudget,
  type SlackBenchmarkHistory,
} from "./reviewBenchmarkBugs.js";

/** What the benchmark needs from `SlackReviewerService`. */
export interface SlackReviewBenchmarkHost {
  store: JsonStore;
  forge: SlackReviewerForge;
  forgeAccount(
    config: LocusConfig,
    pr: Pick<ParsedPullUrl, "host" | "repoUrl">,
  ): Promise<GitForgeAccount>;
  /** A dry run of `url` at `pin`, with `override` applied to the reviewer's saved settings. */
  review(
    reviewerId: string,
    url: string,
    pin: SlackReviewPin,
    override?: SlackBenchmarkOverride,
  ): Promise<SlackReviewRun>;
  budgets?: SlackReviewerDeps["budgets"];
  now(): number;
  /** Base-branch history for `later-bug` findings. Defaults to the forge's `listCommits`. */
  history?: SlackBenchmarkHistory;
  /** Costs of the reviewer's recent reviews, newest first, for the preview's estimate. */
  pastReviewUsd?(reviewerId: string): Promise<number[]>;
}

/** A 4xx for the HTTP layer: bad input, missing set, or a limit. */
export class SlackBenchmarkError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

interface ActiveRun {
  run: SlackBenchmarkRun;
  cancelled: boolean;
  stop?: string;
  done: Promise<void>;
}

interface ActivePreview {
  preview: SlackReviewPreview;
  entry: ActiveRun;
}

/** Merged PRs a preview reads per PR it wants, at most, before giving up on finding more. */
const PREVIEW_READS_PER_PR = 3;

function shortId(): string {
  return randomBytes(6).toString("hex");
}

/** A reviewer id as a folder name: anything outside `[A-Za-z0-9_-]` becomes `_`. */
function folderName(reviewerId: string): string {
  return reviewerId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "_";
}

/** `owner/repo`, or a repo or PR URL, as a host + owner + repo. */
function parseRepoInput(
  raw: string,
): Pick<ParsedPullUrl, "host" | "owner" | "repo" | "repoUrl"> | undefined {
  const text = raw
    .trim()
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  if (/^[\w.-]+\/[\w.-]+$/.test(text)) {
    const [owner, repo] = text.split("/") as [string, string];
    return { host: "github.com", owner, repo, repoUrl: `https://github.com/${owner}/${repo}` };
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const azure = parseAzureDevOpsUrl(url);
  if (azure) {
    return { host: "dev.azure.com", owner: azure.owner, repo: azure.repo, repoUrl: azure.repoUrl };
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const cut = parts.findIndex((part) =>
    ["-", "pull", "pulls", "merge_requests", "pull-requests"].includes(part),
  );
  const repoParts = cut >= 0 ? parts.slice(0, cut) : parts;
  if (repoParts.length < 2) return undefined;
  const repo = repoParts.at(-1)!;
  const owner = repoParts.slice(0, -1).join("/");
  return { host: url.host, owner, repo, repoUrl: `${url.protocol}//${url.host}/${owner}/${repo}` };
}

export class SlackReviewBenchmarks {
  private readonly active = new Map<string, ActiveRun>();
  /** Previews in progress, by reviewer id. */
  private readonly previews = new Map<string, ActivePreview>();
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly host: SlackReviewBenchmarkHost) {}

  private get root(): string {
    return join(this.host.store.dataDir, "slack-reviewers", "benchmarks");
  }

  private setsDir(reviewerId: string): string {
    return join(this.root, folderName(reviewerId), "sets");
  }

  private runsDir(reviewerId: string, setId: string): string {
    return join(this.root, folderName(reviewerId), "runs", setId);
  }

  private stamp(): string {
    return new Date(this.host.now()).toISOString();
  }

  /** Run `task` after every earlier task on the same `key` has finished. */
  private async locked<T>(key: string, task: () => Promise<T>): Promise<T> {
    const before = this.locks.get(key) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(task);
    this.locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
  }

  private async writeJson(path: string, value: unknown): Promise<void> {
    await mkdir(join(path, ".."), { recursive: true });
    const tmp = `${path}.${process.pid}.${shortId()}.tmp`;
    await writeFile(tmp, JSON.stringify(value));
    await rename(tmp, path);
  }

  private async readJson<T>(path: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(path, "utf8")) as T;
    } catch {
      return undefined;
    }
  }

  private async reviewerExists(reviewerId: string): Promise<LocusConfig> {
    const config = await this.host.store.loadConfig();
    if (!(config.slackReviewers ?? []).some((row) => row.id === reviewerId)) {
      throw new SlackBenchmarkError(`No Slack reviewer ${reviewerId}`, 404);
    }
    return config;
  }

  // -------------------------------------------------------------------------------------------
  // Sets

  private async loadSets(reviewerId: string): Promise<SlackBenchmarkSet[]> {
    let names: string[] = [];
    try {
      names = (await readdir(this.setsDir(reviewerId))).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    const sets = await Promise.all(
      names.map((name) => this.readJson<SlackBenchmarkSet>(join(this.setsDir(reviewerId), name))),
    );
    return sets
      .filter((row): row is SlackBenchmarkSet => Boolean(row && Array.isArray(row.cases)))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private async loadSet(reviewerId: string, setId: string): Promise<SlackBenchmarkSet> {
    if (!isSlackBenchmarkId(setId)) throw new SlackBenchmarkError("No such benchmark set", 404);
    const set = await this.readJson<SlackBenchmarkSet>(
      join(this.setsDir(reviewerId), `${setId}.json`),
    );
    if (!set || !Array.isArray(set.cases))
      throw new SlackBenchmarkError("No such benchmark set", 404);
    return set;
  }

  private async saveSet(set: SlackBenchmarkSet): Promise<void> {
    set.updatedAt = this.stamp();
    await this.writeJson(join(this.setsDir(set.reviewerId), `${set.id}.json`), set);
  }

  /** Change one set under its lock. */
  private async editSet<T>(
    reviewerId: string,
    setId: string,
    edit: (set: SlackBenchmarkSet) => T | Promise<T>,
  ): Promise<{ set: SlackBenchmarkSet; result: T }> {
    await this.reviewerExists(reviewerId);
    return this.locked(`set:${reviewerId}:${setId}`, async () => {
      const set = await this.loadSet(reviewerId, setId);
      const result = await edit(set);
      await this.saveSet(set);
      return { set, result };
    });
  }

  async listSets(reviewerId: string): Promise<SlackBenchmarkSetSummary[]> {
    await this.reviewerExists(reviewerId);
    const sets = await this.loadSets(reviewerId);
    return Promise.all(
      sets.map(async (set): Promise<SlackBenchmarkSetSummary> => {
        const [last] = await this.loadRuns(reviewerId, set.id, 1);
        return {
          id: set.id,
          name: set.name,
          ...(set.repo ? { repo: set.repo } : {}),
          createdAt: set.createdAt,
          updatedAt: set.updatedAt,
          cases: set.cases.length,
          expected: set.cases.reduce((sum, row) => sum + row.expected.length, 0),
          ...(last ? { lastRun: summarizeSlackBenchmarkRun(last) } : {}),
        };
      }),
    );
  }

  async getSet(reviewerId: string, setId: string): Promise<SlackBenchmarkSetDetail> {
    await this.reviewerExists(reviewerId);
    const set = await this.loadSet(reviewerId, setId);
    const runs = await this.loadRuns(reviewerId, setId);
    return { set, runs: runs.map(summarizeSlackBenchmarkRun) };
  }

  async createSet(
    reviewerId: string,
    input: { name?: unknown; repo?: unknown; cases?: unknown },
  ): Promise<SlackBenchmarkSet> {
    await this.reviewerExists(reviewerId);
    const name = parseSlackBenchmarkName(input.name);
    if (!name) throw new SlackBenchmarkError("name is required");
    const rawCases = input.cases ?? [];
    if (!Array.isArray(rawCases)) throw new SlackBenchmarkError("cases must be an array");
    if (rawCases.length > SLACK_BENCHMARK_MAX_CASES)
      throw new SlackBenchmarkError(`At most ${SLACK_BENCHMARK_MAX_CASES} cases per set`);
    const cases: SlackBenchmarkCase[] = [];
    for (const raw of rawCases) {
      const parsed = this.parseCase(raw, cases);
      cases.push(parsed);
    }
    return this.locked(`sets:${reviewerId}`, async () => {
      const existing = await this.loadSets(reviewerId);
      if (existing.length >= SLACK_BENCHMARK_MAX_SETS) {
        throw new SlackBenchmarkError(
          `At most ${SLACK_BENCHMARK_MAX_SETS} benchmark sets per reviewer. Delete one first.`,
          409,
        );
      }
      const now = this.stamp();
      const repo = typeof input.repo === "string" ? input.repo.trim().slice(0, 200) : "";
      const set: SlackBenchmarkSet = {
        id: shortId(),
        reviewerId,
        name,
        ...(repo ? { repo } : {}),
        createdAt: now,
        updatedAt: now,
        cases,
      };
      await this.saveSet(set);
      return set;
    });
  }

  async renameSet(reviewerId: string, setId: string, nameRaw: unknown): Promise<SlackBenchmarkSet> {
    const name = parseSlackBenchmarkName(nameRaw);
    if (!name) throw new SlackBenchmarkError("name is required");
    return (
      await this.editSet(reviewerId, setId, (set) => {
        set.name = name;
      })
    ).set;
  }

  /** Delete a set and its runs. A run in progress is cancelled first. */
  async deleteSet(reviewerId: string, setId: string): Promise<void> {
    await this.reviewerExists(reviewerId);
    await this.loadSet(reviewerId, setId);
    for (const entry of this.active.values()) {
      if (entry.run.reviewerId === reviewerId && entry.run.setId === setId) {
        entry.cancelled = true;
        await entry.done;
      }
    }
    await this.locked(`set:${reviewerId}:${setId}`, async () => {
      await unlink(join(this.setsDir(reviewerId), `${setId}.json`)).catch(() => undefined);
      await rm(this.runsDir(reviewerId, setId), { recursive: true, force: true });
    });
  }

  /** A case from input, checked against `others` for duplicates. Throws on bad input. */
  private parseCase(
    raw: unknown,
    others: readonly SlackBenchmarkCase[],
    id = shortId(),
  ): SlackBenchmarkCase {
    if (!raw || typeof raw !== "object")
      throw new SlackBenchmarkError("each case must be an object");
    const value = raw as Record<string, unknown>;
    const url = typeof value.url === "string" ? value.url.trim() : "";
    const pr = parsePullUrl(url);
    if (!pr) throw new SlackBenchmarkError("case url must be a pull request URL");
    if (!isSlackBenchmarkSha(value.baseSha) || !isSlackBenchmarkSha(value.headSha)) {
      throw new SlackBenchmarkError("case needs baseSha and headSha (hex commit SHAs)");
    }
    const expected = parseSlackBenchmarkExpectedList(value.expected);
    if (typeof expected === "string") throw new SlackBenchmarkError(expected);
    const headSha = value.headSha.trim();
    const duplicate = others.find(
      (row) =>
        row.id !== id &&
        row.headSha === headSha &&
        slackReviewPullKey(parsePullUrl(row.url) ?? pr) === slackReviewPullKey(pr),
    );
    if (duplicate)
      throw new SlackBenchmarkError(
        `${duplicate.pr} at ${headSha.slice(0, 7)} is already in the set`,
      );
    const title = typeof value.title === "string" ? value.title.trim().slice(0, 300) : "";
    return {
      id,
      url,
      pr: slackReviewPullLabel(pr),
      ...(title ? { title } : {}),
      baseSha: value.baseSha.trim(),
      headSha,
      expected,
    };
  }

  async addCase(reviewerId: string, setId: string, raw: unknown): Promise<SlackBenchmarkSet> {
    return (
      await this.editSet(reviewerId, setId, (set) => {
        if (set.cases.length >= SLACK_BENCHMARK_MAX_CASES)
          throw new SlackBenchmarkError(`At most ${SLACK_BENCHMARK_MAX_CASES} cases per set`, 409);
        set.cases.push(this.parseCase(raw, set.cases));
      })
    ).set;
  }

  /**
   * Change a case: any of `expected` (the whole list), `baseSha`, `headSha`, `title`. Runs already
   * made keep the expected findings they were scored against.
   */
  async updateCase(
    reviewerId: string,
    setId: string,
    caseId: string,
    raw: unknown,
  ): Promise<SlackBenchmarkSet> {
    return (
      await this.editSet(reviewerId, setId, (set) => {
        const index = set.cases.findIndex((row) => row.id === caseId);
        if (index < 0) throw new SlackBenchmarkError("No such case", 404);
        const old = set.cases[index]!;
        const patch = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
        set.cases[index] = this.parseCase(
          {
            url: old.url,
            title: patch.title ?? old.title,
            baseSha: patch.baseSha ?? old.baseSha,
            headSha: patch.headSha ?? old.headSha,
            expected: patch.expected ?? old.expected,
          },
          set.cases,
          old.id,
        );
      })
    ).set;
  }

  async deleteCase(reviewerId: string, setId: string, caseId: string): Promise<SlackBenchmarkSet> {
    return (
      await this.editSet(reviewerId, setId, (set) => {
        const before = set.cases.length;
        set.cases = set.cases.filter((row) => row.id !== caseId);
        if (set.cases.length === before) throw new SlackBenchmarkError("No such case", 404);
      })
    ).set;
  }

  // -------------------------------------------------------------------------------------------
  // Build from history

  /**
   * Add cases from merged PRs with human inline review comments or later bugs (a revert of the
   * PR, or a base-branch fix of lines it added): the newest `count` (default 10, at most 20) of the
   * PRs the forge lists for `repo`, or the given `urls`. Into `setId`, or a new set named `name`.
   * `bugsOnly` keeps only PRs with later bugs, reading further down the list to find them.
   */
  async build(
    reviewerId: string,
    input: {
      setId?: unknown;
      name?: unknown;
      repo?: unknown;
      count?: unknown;
      urls?: unknown;
      tolerance?: unknown;
      bugsOnly?: unknown;
    },
  ): Promise<SlackBenchmarkBuildResult> {
    const config = await this.reviewerExists(reviewerId);
    const urls = Array.isArray(input.urls)
      ? input.urls.filter((row): row is string => typeof row === "string" && Boolean(row.trim()))
      : [];
    const repoText = typeof input.repo === "string" ? input.repo.trim() : "";
    if (!urls.length && !repoText) throw new SlackBenchmarkError("repo or urls is required");
    if (urls.length > SLACK_BENCHMARK_MAX_BUILD)
      throw new SlackBenchmarkError(`At most ${SLACK_BENCHMARK_MAX_BUILD} urls at once`);
    const rawCount = Number(input.count ?? 10);
    const count = Number.isFinite(rawCount)
      ? Math.min(SLACK_BENCHMARK_MAX_BUILD, Math.max(1, Math.round(rawCount)))
      : 10;
    const tolerance = parseSlackBenchmarkTolerance(input.tolerance);
    const setId = typeof input.setId === "string" && input.setId ? input.setId : undefined;
    const name = parseSlackBenchmarkName(input.name);
    const bugsOnly = input.bugsOnly === true;
    const bugBudget: SlackBenchmarkBugBudget = { diffs: SLACK_BENCHMARK_MAX_BUG_DIFFS_PER_BUILD };

    // Candidate PRs: the given links, or the repo's merged PRs, newest first.
    let candidates: Array<{ url: string; pr: ParsedPullUrl }> = [];
    const skipped: SlackBenchmarkBuildResult["skipped"] = [];
    let repoLabel: string | undefined;
    if (urls.length) {
      for (const url of urls) {
        const pr = parsePullUrl(url.trim());
        if (pr) candidates.push({ url: url.trim(), pr });
        else skipped.push({ url, reason: "not a pull request URL" });
      }
    } else {
      const repo = parseRepoInput(repoText);
      if (!repo) throw new SlackBenchmarkError("repo must be owner/repo or the repo's URL");
      repoLabel = `${repo.owner}/${repo.repo}`;
      if (!this.host.forge.listPulls)
        throw new SlackBenchmarkError("This forge can't list pull requests");
      let account: GitForgeAccount;
      try {
        account = await this.host.forgeAccount(config, repo);
      } catch (err) {
        throw new SlackBenchmarkError(errorText(err));
      }
      const listed = await this.host.forge
        .listPulls(account, repo.owner, repo.repo, "all")
        .catch((err: unknown) => {
          throw new SlackBenchmarkError(`couldn't list pull requests (${errorText(err)})`);
        });
      candidates = listed
        .filter((row) => row.state === "merged")
        .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
        .flatMap((row) => {
          const url = row.url || `${repo.repoUrl}/pull/${row.number}`;
          const pr = parsePullUrl(url);
          return pr ? [{ url, pr }] : [];
        });
      if (!candidates.length)
        throw new SlackBenchmarkError(`No merged pull requests listed for ${repoLabel}`);
    }

    // Read each PR before taking the set's lock: this is the slow part.
    const target = setId ? await this.loadSet(reviewerId, setId) : undefined;
    const room = SLACK_BENCHMARK_MAX_CASES - (target?.cases.length ?? 0);
    const limit = Math.min(urls.length ? candidates.length : count, room);
    const built: SlackBenchmarkCase[] = [];
    for (const candidate of candidates) {
      if (built.length >= limit) break;
      try {
        const made = await this.caseFromPull(config, candidate, tolerance, {
          bugsOnly,
          budget: bugBudget,
        });
        if (typeof made === "string") skipped.push({ url: candidate.url, reason: made });
        else built.push(made);
      } catch (err) {
        skipped.push({ url: candidate.url, reason: errorText(err) });
      }
    }
    if (room <= 0)
      skipped.push({ url: "", reason: `the set already has ${SLACK_BENCHMARK_MAX_CASES} cases` });

    const save = async (set: SlackBenchmarkSet) => {
      const added: string[] = [];
      for (const row of built) {
        if (set.cases.length >= SLACK_BENCHMARK_MAX_CASES) {
          skipped.push({ url: row.url, reason: "the set is full" });
          continue;
        }
        const dup = set.cases.find((old) => old.headSha === row.headSha && old.pr === row.pr);
        if (dup) {
          skipped.push({ url: row.url, reason: "already in the set at that commit" });
          continue;
        }
        set.cases.push(row);
        added.push(row.id);
      }
      return added;
    };
    if (target) {
      const { set, result } = await this.editSet(reviewerId, target.id, save);
      return { set, added: result, skipped };
    }
    const date = this.stamp().slice(0, 10);
    const set = await this.createSet(reviewerId, {
      name: name ?? `${repoLabel ?? "Selected PRs"} (${date})`,
      ...(repoLabel ? { repo: repoLabel } : {}),
    });
    const { set: saved, result } = await this.editSet(reviewerId, set.id, save);
    return { set: saved, added: result, skipped };
  }

  /**
   * One case from a PR's history, or why it can't be one. A merged PR's later bugs come first:
   * with them, a PR without human inline comments still makes a case, reviewed at its merged
   * head; with `bugsOnly`, a PR without them is left out before its other commits are read.
   */
  private async caseFromPull(
    config: LocusConfig,
    candidate: { url: string; pr: ParsedPullUrl },
    tolerance: number,
    opts: { bugsOnly?: boolean; budget?: SlackBenchmarkBugBudget; allowEmpty?: boolean } = {},
  ): Promise<SlackBenchmarkCase | string> {
    const { pr } = candidate;
    const account = await this.host.forgeAccount(config, pr);
    const pull = await readSlackBenchmarkHistory(this.host.forge, account, pr);
    if (typeof pull === "string") return pull;
    // Later bugs need the PR's state, merge commit and files, which the review history doesn't
    // carry: read the PR itself only when this forge can list the base branch's commits.
    const history = this.host.history ?? forgeBenchmarkHistory(this.host.forge);
    const full =
      history || opts.allowEmpty
        ? await this.host.forge
            .getPull(account, pr.owner, pr.repo, pr.number)
            .catch(() => undefined)
        : undefined;
    const bugs =
      history && full
        ? await findSlackBenchmarkLaterBugs({
            history,
            account,
            pr,
            pull: full,
            budget: opts.budget ?? { diffs: SLACK_BENCHMARK_MAX_BUG_DIFFS_PER_BUILD },
          }).catch(() => [])
        : [];
    if (opts.bugsOnly && !bugs.length) {
      if (!history) return "this forge can't list the base branch's commits";
      if (!full) return "couldn't read the PR";
      return full.state === "merged" ? "no revert or later fix of its lines found" : "not merged";
    }
    const picked = pickSlackBenchmarkHead(pull, account.username ? [account.username] : []);
    const firstBase = pull.commits[0]?.parents?.[0];
    const fullHead = full?.headSha;
    // No human comments but a later bug: review the merged head, with only the bugs expected.
    // A preview (`allowEmpty`) reviews it even with nothing expected.
    const pick =
      typeof picked === "string" && (bugs.length || opts.allowEmpty) && fullHead
        ? {
            headSha: fullHead,
            ...(firstBase ? { baseSha: firstBase } : {}),
            comments: [],
            later: [],
          }
        : picked;
    if (typeof pick === "string") return pick;
    const baseSha = pick.baseSha ?? pull.baseSha;
    if (!baseSha) {
      return "the forge doesn't report the PR's base commit: add it by hand with its base and head SHA";
    }
    const compare = this.host.forge.compareCommits;
    if (!compare) return "this forge can't diff two commits";
    const reviewed = await compare
      .call(this.host.forge, account, pr.owner, pr.repo, baseSha, pick.headSha)
      .catch(() => undefined);
    if (!reviewed?.length) {
      return `couldn't diff ${baseSha.slice(0, 7)}..${pick.headSha.slice(0, 7)} (force-pushed, or the forge can't compare)`;
    }
    const later: SlackBenchmarkLaterCommit[] = [];
    for (const row of pick.later.slice(0, SLACK_BENCHMARK_MAX_LATER_COMMITS)) {
      if ((row.commit.parents?.length ?? 0) > 1) continue;
      const files = await compare
        .call(this.host.forge, account, pr.owner, pr.repo, row.parent, row.commit.sha)
        .catch(() => undefined);
      later.push({
        sha: row.commit.sha,
        message: row.commit.message,
        hunks: (files ?? []).flatMap((file) =>
          slackPatchOldRanges(file.patch).map((range) => ({
            path: file.previousPath ?? file.path,
            ...range,
          })),
        ),
      });
    }
    const expected = slackBenchmarkExpectedFromHistory({
      comments: pick.comments,
      later,
      reviewedPaths: new Set(reviewed.map((row) => row.path)),
      tolerance,
    });
    const laterBugs = slackBenchmarkExpectedFromBugs({
      hits: bugs,
      reviewedFiles: reviewed,
      sameHead: pick.headSha === fullHead,
      startId: expected.length,
      max: Math.min(SLACK_BENCHMARK_MAX_LATER_BUGS, SLACK_BENCHMARK_MAX_EXPECTED - expected.length),
    });
    expected.push(...laterBugs);
    if (opts.bugsOnly && !laterBugs.length) {
      return "its later fixes changed lines the reviewed head didn't have";
    }
    if (!expected.length && !opts.allowEmpty) return "no expected findings";
    return {
      id: shortId(),
      url: candidate.url,
      pr: slackReviewPullLabel(pr),
      ...(pull.title ? { title: pull.title.slice(0, 300) } : {}),
      baseSha,
      headSha: pick.headSha,
      expected,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Runs

  private runPath(run: Pick<SlackBenchmarkRun, "reviewerId" | "setId" | "id">): string {
    return join(this.runsDir(run.reviewerId, run.setId), `${run.id}.json`);
  }

  private async saveRun(run: SlackBenchmarkRun): Promise<void> {
    await this.locked(`run:${run.id}`, () => this.writeJson(this.runPath(run), run));
  }

  /** A stored run; one left "running" by a restart reads as failed. */
  private settle(run: SlackBenchmarkRun): SlackBenchmarkRun {
    const live = this.active.get(run.id);
    if (live) return live.run;
    if (run.status !== "running") return run;
    return {
      ...run,
      status: "failed",
      reason: "Locus stopped during the run",
      cases: run.cases.map((row) =>
        row.status === "queued" || row.status === "running"
          ? { ...row, status: "skipped", reason: "Locus stopped during the run" }
          : row,
      ),
    };
  }

  /** Runs of a set, newest first. */
  private async loadRuns(
    reviewerId: string,
    setId: string,
    limit?: number,
  ): Promise<SlackBenchmarkRun[]> {
    let names: string[] = [];
    try {
      names = (await readdir(this.runsDir(reviewerId, setId))).filter((name) =>
        name.endsWith(".json"),
      );
    } catch {
      return [];
    }
    const runs = (
      await Promise.all(
        names.map((name) =>
          this.readJson<SlackBenchmarkRun>(join(this.runsDir(reviewerId, setId), name)),
        ),
      )
    )
      .filter((row): row is SlackBenchmarkRun => Boolean(row && Array.isArray(row.cases)))
      .map((row) => this.settle(row))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return limit ? runs.slice(0, limit) : runs;
  }

  private async loadRun(
    reviewerId: string,
    setId: string,
    runId: string,
  ): Promise<SlackBenchmarkRun> {
    const live = this.active.get(runId);
    if (live && live.run.reviewerId === reviewerId && live.run.setId === setId) return live.run;
    if (!isSlackBenchmarkId(runId)) throw new SlackBenchmarkError("No such run", 404);
    const run = await this.readJson<SlackBenchmarkRun>(
      join(this.runsDir(reviewerId, setId), `${runId}.json`),
    );
    if (!run || !Array.isArray(run.cases)) throw new SlackBenchmarkError("No such run", 404);
    return this.settle(run);
  }

  async getRun(
    reviewerId: string,
    setId: string,
    runId: string,
  ): Promise<SlackBenchmarkRunWithScore> {
    await this.reviewerExists(reviewerId);
    const run = await this.loadRun(reviewerId, setId, runId);
    return { ...run, score: scoreSlackBenchmarkRun(run) };
  }

  /**
   * Start a run of every case in the set. `override` changes reviewer settings for this run only;
   * `maxUsd` stops starting cases once the run's estimated spend reaches it. One run per set at a
   * time. Returns at once; poll `getRun`.
   */
  async startRun(
    reviewerId: string,
    setId: string,
    input: { override?: unknown; maxUsd?: unknown; label?: unknown; tolerance?: unknown } = {},
  ): Promise<SlackBenchmarkRun> {
    const config = await this.reviewerExists(reviewerId);
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId)!;
    const set = await this.loadSet(reviewerId, setId);
    if (!set.cases.length) throw new SlackBenchmarkError("The set has no cases");
    for (const entry of this.active.values()) {
      if (entry.run.reviewerId === reviewerId && entry.run.setId === setId) {
        throw new SlackBenchmarkError("This set is already running", 409);
      }
    }
    if (
      input.override !== undefined &&
      input.override !== null &&
      typeof input.override !== "object"
    )
      throw new SlackBenchmarkError("override must be an object");
    const override = parseSlackBenchmarkOverride(input.override);
    const maxRaw =
      input.maxUsd === undefined || input.maxUsd === null ? undefined : Number(input.maxUsd);
    if (maxRaw !== undefined && (!Number.isFinite(maxRaw) || maxRaw <= 0 || maxRaw > 1_000)) {
      throw new SlackBenchmarkError("maxUsd must be a number above 0, at most 1000");
    }
    const label = parseSlackBenchmarkName(input.label);
    const run: SlackBenchmarkRun = {
      id: randomUUID(),
      setId,
      reviewerId,
      setName: set.name,
      status: "running",
      ...(label ? { label } : {}),
      startedAt: this.stamp(),
      ...(override ? { override } : {}),
      tolerance: parseSlackBenchmarkTolerance(input.tolerance),
      ...(maxRaw !== undefined ? { maxUsd: maxRaw } : {}),
      cases: set.cases.map((row) => ({
        caseId: row.id,
        baseSha: row.baseSha,
        pr: row.pr,
        url: row.url,
        headSha: row.headSha,
        expected: structuredClone(row.expected),
        status: "queued",
      })),
    };
    // Registered before the first await, so a second start for this set is refused.
    const entry: ActiveRun = { run, cancelled: false, done: Promise.resolve() };
    this.active.set(run.id, entry);
    const limit = Math.min(4, Math.max(1, reviewer.maxConcurrentReviews || 1));
    entry.done = (async () => {
      await this.saveRun(run);
      await this.pruneRuns(reviewerId, setId, run.id);
      await this.execute(entry, set, limit);
    })()
      .catch(async (err: unknown) => {
        run.status = "failed";
        run.reason = errorText(err);
        run.finishedAt = this.stamp();
        await this.saveRun(run).catch(() => undefined);
      })
      .finally(() => {
        this.active.delete(run.id);
      });
    return run;
  }

  /** Stop starting cases. Cases already running finish and are kept. */
  async cancelRun(reviewerId: string, setId: string, runId: string): Promise<SlackBenchmarkRun> {
    await this.reviewerExists(reviewerId);
    const entry = this.active.get(runId);
    if (entry && entry.run.reviewerId === reviewerId && entry.run.setId === setId) {
      entry.cancelled = true;
      return entry.run;
    }
    return this.loadRun(reviewerId, setId, runId);
  }

  async compare(
    reviewerId: string,
    setId: string,
    a: string,
    b: string,
  ): Promise<SlackBenchmarkComparison> {
    await this.reviewerExists(reviewerId);
    const [left, right] = await Promise.all([
      this.loadRun(reviewerId, setId, a),
      this.loadRun(reviewerId, setId, b),
    ]);
    return compareSlackBenchmarkRuns(left, right);
  }

  /** Resolves when every run and preview in progress has finished (tests). */
  async idle(): Promise<void> {
    while (this.active.size || this.previews.size) {
      await Promise.all(
        [...this.active.values(), ...[...this.previews.values()].map((row) => row.entry)].map(
          (row) => row.done,
        ),
      );
    }
  }

  // -------------------------------------------------------------------------------------------
  // Preview on recent PRs: the reviewer's last few merged PRs as a benchmark run of their own.
  // Only the latest preview is kept, in `…/<reviewer>/preview.json`; it never shows in Benchmark.

  private previewPath(reviewerId: string): string {
    return join(this.root, folderName(reviewerId), "preview.json");
  }

  private async savePreview(preview: SlackReviewPreview): Promise<void> {
    await this.locked(`preview:${preview.reviewerId}`, () =>
      this.writeJson(this.previewPath(preview.reviewerId), preview),
    );
  }

  /** The latest preview (one left in progress by a restart reads as failed) and the estimate. */
  async getPreview(reviewerId: string): Promise<SlackReviewPreviewState> {
    const config = await this.reviewerExists(reviewerId);
    const live = this.previews.get(reviewerId)?.preview;
    let preview = live ?? (await this.readJson<SlackReviewPreview>(this.previewPath(reviewerId)));
    if (preview && !Array.isArray(preview.cases)) preview = undefined;
    if (preview && !live && (preview.status === "reading" || preview.status === "running")) {
      const why = "Locus stopped during the preview";
      preview = {
        ...preview,
        status: "failed",
        reason: why,
        cases: preview.cases.map((row) =>
          row.status === "queued" || row.status === "running"
            ? { ...row, status: "skipped", reason: why }
            : row,
        ),
      };
    }
    return { preview: preview ?? null, estimate: await this.previewEstimate(config, reviewerId) };
  }

  private async previewEstimate(
    config: LocusConfig,
    reviewerId: string,
  ): Promise<SlackReviewPreviewEstimate> {
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId)!;
    const pick = pickReviewProvider(config, reviewer);
    const rates = pick ? resolveUsageRates(pick.provider, pick.model) : undefined;
    const pastUsd = (await this.host.pastReviewUsd?.(reviewerId).catch(() => [])) ?? [];
    return estimateSlackReviewPreviewUsd({ reviewer, ...(rates ? { rates } : {}), pastUsd });
  }

  /**
   * Start a preview: the newest `count` (default 5, at most 10) merged PRs across `repos` (at most
   * 3), each reviewed as a pinned dry run on the reviewer's saved settings, at the commit people
   * first reviewed (or the merged head), and scored against their comments, later fixes and later
   * bugs. Nothing is posted or recorded; spend goes to the daily ledger. `maxUsd` stops starting
   * reviews once the preview's estimated spend reaches it. One preview per reviewer at a time.
   * Returns at once; poll `getPreview`.
   */
  async startPreview(
    reviewerId: string,
    input: { repos?: unknown; count?: unknown; maxUsd?: unknown } = {},
  ): Promise<SlackReviewPreview> {
    const config = await this.reviewerExists(reviewerId);
    const reviewer = (config.slackReviewers ?? []).find((row) => row.id === reviewerId)!;
    if (this.previews.has(reviewerId))
      throw new SlackBenchmarkError("A preview is already running", 409);
    const raw = Array.isArray(input.repos)
      ? input.repos
      : typeof input.repos === "string"
        ? [input.repos]
        : [];
    const repoTexts = [
      ...new Set(
        raw.filter((row): row is string => typeof row === "string").map((row) => row.trim()),
      ),
    ].filter(Boolean);
    if (!repoTexts.length) throw new SlackBenchmarkError("Pick a repo to preview");
    if (repoTexts.length > SLACK_REVIEW_PREVIEW_MAX_REPOS)
      throw new SlackBenchmarkError(`At most ${SLACK_REVIEW_PREVIEW_MAX_REPOS} repos at once`);
    const repos = repoTexts.map((text) => {
      const repo = parseRepoInput(text);
      if (!repo) throw new SlackBenchmarkError(`${text}: use owner/repo or the repo's URL`);
      return repo;
    });
    if (!this.host.forge.listPulls)
      throw new SlackBenchmarkError("This forge can't list pull requests");
    const maxRaw =
      input.maxUsd === undefined || input.maxUsd === null || input.maxUsd === ""
        ? undefined
        : Number(input.maxUsd);
    if (maxRaw !== undefined && (!Number.isFinite(maxRaw) || maxRaw <= 0 || maxRaw > 1_000)) {
      throw new SlackBenchmarkError("maxUsd must be a number above 0, at most 1000");
    }
    const capped = await this.dailyCapReached();
    if (capped) throw new SlackBenchmarkError(capped, 409);
    const preview: SlackReviewPreview = {
      id: randomUUID(),
      reviewerId,
      status: "reading",
      repos: repos.map((row) => `${row.owner}/${row.repo}`),
      count: parseSlackReviewPreviewCount(input.count),
      ...(maxRaw !== undefined ? { maxUsd: maxRaw } : {}),
      tolerance: parseSlackBenchmarkTolerance(undefined),
      startedAt: this.stamp(),
      skipped: [],
      cases: [],
    };
    const run: SlackBenchmarkRun = {
      id: preview.id,
      setId: "preview",
      reviewerId,
      setName: "Preview",
      status: "running",
      startedAt: preview.startedAt,
      tolerance: preview.tolerance,
      ...(maxRaw !== undefined ? { maxUsd: maxRaw } : {}),
      // The same rows: the run fills in the preview's cases as it goes.
      cases: preview.cases,
    };
    // Registered before the first await, so a second start is refused.
    const entry: ActiveRun = { run, cancelled: false, done: Promise.resolve() };
    this.previews.set(reviewerId, { preview, entry });
    const limit = Math.min(4, Math.max(1, reviewer.maxConcurrentReviews || 1));
    entry.done = (async () => {
      await this.savePreview(preview);
      const set = await this.readPreviewPulls(config, preview, repos, entry);
      if (entry.cancelled) {
        preview.status = "cancelled";
        preview.finishedAt = this.stamp();
        await this.savePreview(preview);
        return;
      }
      if (!set.cases.length) {
        preview.status = "failed";
        preview.reason = "No merged pull requests could be reviewed";
        preview.finishedAt = this.stamp();
        await this.savePreview(preview);
        return;
      }
      preview.status = "running";
      await this.savePreview(preview);
      await this.execute(entry, set, limit, () => this.savePreview(preview));
      preview.status = run.status;
      if (run.reason) preview.reason = run.reason;
      if (run.finishedAt) preview.finishedAt = run.finishedAt;
      await this.savePreview(preview);
    })()
      .catch(async (err: unknown) => {
        preview.status = "failed";
        preview.reason = errorText(err);
        preview.finishedAt = this.stamp();
        await this.savePreview(preview).catch(() => undefined);
      })
      .finally(() => {
        this.previews.delete(reviewerId);
      });
    return preview;
  }

  /** Stop the preview: no more PRs are read or reviewed; reviews already running finish. */
  async cancelPreview(reviewerId: string): Promise<SlackReviewPreview | null> {
    await this.reviewerExists(reviewerId);
    const live = this.previews.get(reviewerId);
    if (live) {
      live.entry.cancelled = true;
      return live.preview;
    }
    return (await this.getPreview(reviewerId)).preview;
  }

  /**
   * Read the newest merged PRs of `repos` into the preview's cases, queued, until it has `count`.
   * A PR that can't be a case (no diff, an unsupported forge) is skipped with why; at most 3 reads
   * per PR wanted.
   */
  private async readPreviewPulls(
    config: LocusConfig,
    preview: SlackReviewPreview,
    repos: Array<Pick<ParsedPullUrl, "host" | "owner" | "repo" | "repoUrl">>,
    entry: ActiveRun,
  ): Promise<{ cases: SlackBenchmarkCase[] }> {
    const listPulls = this.host.forge.listPulls!;
    const listed: Array<{ url: string; pr: ParsedPullUrl; at: string }> = [];
    for (const repo of repos) {
      if (entry.cancelled) break;
      try {
        const account = await this.host.forgeAccount(config, repo);
        const rows = await listPulls.call(this.host.forge, account, repo.owner, repo.repo, "all");
        for (const row of rows) {
          if (row.state !== "merged") continue;
          const url = row.url || `${repo.repoUrl}/pull/${row.number}`;
          const pr = parsePullUrl(url);
          if (pr) listed.push({ url, pr, at: row.updatedAt ?? "" });
        }
      } catch (err) {
        preview.skipped.push({
          url: repo.repoUrl,
          reason: `couldn't list pull requests (${errorText(err)})`,
        });
      }
    }
    if (!listed.length && !preview.skipped.length) {
      preview.skipped.push({ url: "", reason: "no merged pull requests listed" });
    }
    listed.sort((a, b) => b.at.localeCompare(a.at));
    const cases: SlackBenchmarkCase[] = [];
    const budget: SlackBenchmarkBugBudget = { diffs: SLACK_BENCHMARK_MAX_BUG_DIFFS_PER_BUILD };
    let reads = 0;
    for (const candidate of listed) {
      if (entry.cancelled || cases.length >= preview.count) break;
      if (reads >= preview.count * PREVIEW_READS_PER_PR) break;
      reads += 1;
      try {
        const made = await this.caseFromPull(config, candidate, preview.tolerance, {
          budget,
          allowEmpty: true,
        });
        if (typeof made === "string") {
          preview.skipped.push({ url: candidate.url, reason: made });
          continue;
        }
        cases.push(made);
        preview.cases.push({
          caseId: made.id,
          pr: made.pr,
          url: made.url,
          ...(made.title ? { title: made.title } : {}),
          headSha: made.headSha,
          expected: structuredClone(made.expected),
          status: "queued",
        });
        await this.savePreview(preview).catch(() => undefined);
      } catch (err) {
        preview.skipped.push({ url: candidate.url, reason: errorText(err) });
      }
    }
    return { cases };
  }

  private async pruneRuns(reviewerId: string, setId: string, keep: string): Promise<void> {
    const runs = await this.loadRuns(reviewerId, setId);
    const extra = runs.filter((row) => row.id !== keep && !this.active.has(row.id));
    const room = SLACK_BENCHMARK_MAX_RUNS - 1;
    for (const row of extra.slice(room)) {
      await unlink(this.runPath(row)).catch(() => undefined);
    }
  }

  /** Why the next case mustn't start: a daily budget cap or the run's own limit. */
  private async budgetStop(run: SlackBenchmarkRun, spentUsd: number): Promise<string | undefined> {
    if (run.maxUsd !== undefined && spentUsd >= run.maxUsd) {
      return `Reached this run's $${run.maxUsd.toFixed(2)} limit ($${spentUsd.toFixed(2)} spent)`;
    }
    return this.dailyCapReached();
  }

  /** The daily spend or token cap is reached (and not overridden): why, else undefined. */
  async dailyCapReached(): Promise<string | undefined> {
    const status = this.host.budgets?.status;
    if (!status) return undefined;
    const config = await this.host.store.loadConfig();
    const today = await status.call(this.host.budgets, config).catch(() => undefined);
    if (!today || today.overridden) return undefined;
    if (today.capUsd !== undefined && today.capUsd !== null && today.spentUsd >= today.capUsd) {
      return `Daily spend cap reached ($${today.spentUsd.toFixed(2)} / $${today.capUsd.toFixed(2)} today)`;
    }
    if (
      today.capTokens !== undefined &&
      today.capTokens !== null &&
      today.spentTokens >= today.capTokens
    ) {
      return `Daily token cap reached (${today.spentTokens.toLocaleString("en-US")} / ${today.capTokens.toLocaleString("en-US")} today)`;
    }
    return undefined;
  }

  private async execute(
    entry: ActiveRun,
    set: Pick<SlackBenchmarkSet, "cases">,
    limit: number,
    save: (run: SlackBenchmarkRun) => Promise<void> = (run) => this.saveRun(run),
  ): Promise<void> {
    const run = entry.run;
    const byId = new Map(set.cases.map((row) => [row.id, row]));
    let next = 0;
    let spent = 0;
    const worker = async () => {
      for (;;) {
        if (entry.cancelled || entry.stop) return;
        const index = next;
        if (index >= run.cases.length) return;
        next += 1;
        const row = run.cases[index]!;
        const stop = await this.budgetStop(run, spent);
        if (stop) {
          entry.stop = stop;
          return;
        }
        if (entry.cancelled) return;
        const source = byId.get(row.caseId)!;
        row.status = "running";
        await save(run).catch(() => undefined);
        const started = this.host.now();
        try {
          const result = await this.host.review(
            run.reviewerId,
            source.url,
            { baseSha: source.baseSha, headSha: source.headSha },
            run.override,
          );
          fillSlackBenchmarkCase(row, result);
          spent += result.usd ?? 0;
        } catch (err) {
          row.status = "failed";
          row.reason = errorText(err);
        }
        row.elapsedMs = this.host.now() - started;
        await save(run).catch(() => undefined);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, run.cases.length) }, worker));
    const why = entry.cancelled ? "Cancelled" : entry.stop;
    for (const row of run.cases) {
      if (row.status === "queued") {
        row.status = "skipped";
        if (why) row.reason = why;
      }
    }
    run.status = entry.cancelled ? "cancelled" : entry.stop ? "stopped" : "done";
    if (entry.stop && !entry.cancelled) run.reason = entry.stop;
    run.finishedAt = this.stamp();
    await save(run);
  }
}

/** Copy a dry run's result onto its case. A skipped review counts as failed: it found nothing. */
export function fillSlackBenchmarkCase(
  row: SlackBenchmarkCaseResult,
  result: SlackReviewRun,
): void {
  const ran = result.outcome !== "failed" && result.outcome !== "skipped";
  row.status = ran ? "done" : "failed";
  if (!ran) row.reason = `${result.outcome}${result.reason ? `: ${result.reason}` : ""}`;
  if (ran) {
    row.findings = (result.findings ?? []).map((finding) =>
      slackBenchmarkFinding(finding as Parameters<typeof slackBenchmarkFinding>[0]),
    );
  }
  if (result.summary) row.summary = result.summary;
  if (result.model) row.model = result.model;
  if (result.usage) {
    row.usage = {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      ...(result.usage.cachedInputTokens
        ? { cachedInputTokens: result.usage.cachedInputTokens }
        : {}),
    };
  }
  if (typeof result.usd === "number") row.usd = result.usd;
  if (result.traceId) row.traceId = result.traceId;
}
