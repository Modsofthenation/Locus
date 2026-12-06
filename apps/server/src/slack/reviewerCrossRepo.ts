/**
 * Cross-repo impact (`crossRepoImpact`): when a PR changes a contract other code may use (an
 * exported symbol, a route, an event, a schema field, an env key), search the other linked repos
 * (Settings → Repos) for uses of the old name and hand the model a fenced "Uses in other repos"
 * section. Each repo's default branch is fetched at depth 1 into a `review-*` folder beside the
 * review clones (same safety rules: token through env, hooks off, no submodules or LFS), searched
 * with one `git grep` over the fetched tree (nothing is checked out), and deleted. Never fails a
 * review: a clone that fails or runs out of time is a trace note.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  buildSlackReviewCrossRepo,
  normalizeRepoUrl,
  remoteUrlForToken,
  repoDisplayName,
  resolveForgeAccount,
  reviewGlobToRegExp,
  slackReviewContractPattern,
  slackReviewContracts,
  slackReviewCrossRepoUsage,
  type GitForgeAccount,
  type LinkedRepo,
  type ParsedPullUrl,
  type PullFile,
  type SlackReviewContract,
  type SlackReviewCrossRepoHit,
  type SlackReviewCrossRepoImpact,
} from "@locus/shared";
import {
  git,
  gitEnv,
  reviewCheckoutAuthEnv,
  reviewRemoteUrl,
  safeBranchName,
} from "./reviewCheckout.js";

/** Everything: clones and searches of every repo. The review has 10 minutes with a checkout. */
export const CROSS_REPO_TIMEOUT_MS = 90_000;
/** Repos fetched and searched at once. */
export const CROSS_REPO_CONCURRENCY = 3;
/** Matching lines kept per file (`git grep --max-count`). */
const MAX_PER_FILE = 3;
/** Uses kept per contract per repo, before `maxHits` across all. */
const MAX_PER_CONTRACT_REPO = 5;
/** Same prefix as review clones, so the startup and 30-minute sweeps remove a leftover. */
const CROSS_REPO_PREFIX = "review-xrepo-";

/** Folders left out of the search: dependencies, build output, generated code. */
export const CROSS_REPO_EXCLUDES = [
  "node_modules",
  "vendor",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  "__generated__",
  "generated",
  "third_party",
];

/** One other linked repo to search. */
export interface CrossRepoTarget {
  /** `owner/repo`. */
  repo: string;
  url: string;
  /** Branch to fetch; the remote's default (`HEAD`) when unset. */
  ref?: string;
  account?: GitForgeAccount;
}

export interface CrossRepoGrepLine {
  path: string;
  line: number;
  text: string;
}

/** Fetch one repo and `git grep` it for any of `patterns`. Tests swap this. */
export type CrossRepoGrep = (input: {
  target: CrossRepoTarget;
  patterns: string[];
  parentDir: string;
  signal: AbortSignal;
}) => Promise<CrossRepoGrepLine[]>;

export interface ReviewCrossRepoRead {
  /** The fenced "Uses in other repos" section; empty with no uses. */
  section: string;
  hits: SlackReviewCrossRepoHit[];
  contracts: SlackReviewContract[];
  /** `owner/repo` of each repo searched in full. */
  reposSearched: string[];
  /** For the trace; empty when the PR changes no contract. */
  note: string;
  /** For the usage line (`checked 3 other repos (6 uses)`); empty when nothing was searched. */
  usage: string;
}

const EMPTY: ReviewCrossRepoRead = {
  section: "",
  hits: [],
  contracts: [],
  reposSearched: [],
  note: "",
  usage: "",
};

/** `owner/repo` of a linked repo, lower-case for matching. */
function linkedFullName(repo: LinkedRepo): string {
  return repoDisplayName(repo.checkout.url, repo.name);
}

/**
 * The other linked repos to search: every one but the PR's own, matching `patterns` (`owner/repo`
 * globs; empty = all), one per remote, at most `max`, most recently updated first.
 */
export function crossRepoTargets(
  repos: LinkedRepo[],
  pr: Pick<ParsedPullUrl, "repoUrl">,
  opts: { patterns: string[]; max: number },
): LinkedRepo[] {
  const own = normalizeRepoUrl(pr.repoUrl);
  const seen = new Set<string>([own]);
  const out: LinkedRepo[] = [];
  const sorted = [...repos].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  for (const repo of sorted) {
    const key = normalizeRepoUrl(repo.checkout.url);
    if (!key || seen.has(key)) continue;
    const name = linkedFullName(repo).toLowerCase();
    if (
      opts.patterns.length &&
      !opts.patterns.some((pattern) =>
        reviewGlobToRegExp(pattern.toLowerCase().replace(/\*\*/g, "*")).test(name),
      )
    )
      continue;
    seen.add(key);
    out.push(repo);
    if (out.length >= opts.max) break;
  }
  return out;
}

/** Pathspecs that leave dependency, build and generated folders, and minified files, out. */
function excludeSpecs(): string[] {
  return [
    ...CROSS_REPO_EXCLUDES.map((dir) => `:(exclude,glob)**/${dir}/**`),
    ":(exclude,glob)**/*.min.js",
    ":(exclude,glob)**/*.map",
    ":(exclude,glob)**/package-lock.json",
    ":(exclude,glob)**/yarn.lock",
    ":(exclude,glob)**/pnpm-lock.yaml",
  ];
}

/**
 * Parse `git grep -z -n <rev>` output: `<rev>:<path>\0<line>\0<text>` per line. The `<rev>:`
 * prefix is dropped.
 */
export function parseCrossRepoGrep(stdout: string, rev: string): CrossRepoGrepLine[] {
  const out: CrossRepoGrepLine[] = [];
  for (const row of stdout.split("\n")) {
    if (!row) continue;
    const [rawPath, rawLine, ...rest] = row.split("\0");
    const line = Number(rawLine);
    if (!rawPath || !Number.isInteger(line) || line < 1) continue;
    const path = rawPath.startsWith(`${rev}:`) ? rawPath.slice(rev.length + 1) : rawPath;
    out.push({ path, line, text: rest.join("\0") });
  }
  return out;
}

/**
 * The default `CrossRepoGrep`: `git init` a `review-xrepo-*` folder, fetch the branch at depth 1
 * (token as an env header, hooks off, no tags, no submodules), `git grep` the fetched tree for
 * every pattern at once, and delete the folder.
 */
export const cloneAndGrepRepo: CrossRepoGrep = async ({ target, patterns, parentDir, signal }) => {
  await mkdir(parentDir, { recursive: true });
  const dir = await mkdtemp(join(parentDir, CROSS_REPO_PREFIX));
  try {
    const remote = target.account
      ? reviewRemoteUrl(target.account, target.url)
      : remoteUrlForToken(target.url);
    const env = gitEnv(reviewCheckoutAuthEnv(remote, target.account?.token));
    const opts = { cwd: dir, env, timeoutMs: CROSS_REPO_TIMEOUT_MS, signal };
    const ok = async (args: string[]) => {
      const res = await git(args, opts);
      if (res.code !== 0) {
        throw new Error(
          (res.stderr || res.stdout).trim().split("\n").slice(-1).join(" ").slice(0, 200) ||
            `git ${args[0]} failed`,
        );
      }
      return res.stdout;
    };
    await ok(["init", "-q", "."]);
    await ok(["config", "core.symlinks", "false"]);
    await ok(["config", "core.hooksPath", process.platform === "win32" ? "NUL" : "/dev/null"]);
    await ok(["remote", "add", "origin", remote]);
    const branch = safeBranchName(target.ref);
    await ok([
      "fetch",
      "-q",
      "--depth",
      "1",
      "--no-tags",
      "--no-recurse-submodules",
      "origin",
      branch ? `refs/heads/${branch}` : "HEAD",
    ]);
    const rev = (await ok(["rev-parse", "FETCH_HEAD"])).trim();
    const res = await git(
      [
        "grep",
        "-z",
        "-n",
        "-I",
        "-E",
        "--no-color",
        "--full-name",
        `--max-count=${MAX_PER_FILE}`,
        ...patterns.flatMap((pattern) => ["-e", pattern]),
        rev,
        "--",
        ".",
        ...excludeSpecs(),
      ],
      opts,
    );
    // 1: no match.
    if (res.code === 1) return [];
    if (res.code !== 0) throw new Error((res.stderr || "grep failed").trim().slice(0, 200));
    return parseCrossRepoGrep(res.stdout, rev);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
};

/** Run `task` over `items`, `limit` at a time. */
async function eachLimited<T>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 160);
}

/**
 * Read cross-repo impact for one PR. Nothing is fetched when the PR changes no contract or there
 * is no other linked repo. Each repo is fetched and searched at most `CROSS_REPO_CONCURRENCY` at a
 * time, all within `timeoutMs`; a repo that fails or runs out of time is left out with a note.
 */
export async function readCrossRepoImpact(input: {
  settings: SlackReviewCrossRepoImpact;
  pr: Pick<ParsedPullUrl, "owner" | "repo" | "repoUrl">;
  files: PullFile[];
  /** Linked repos (Settings → Repos); read only when the PR changes a contract. */
  linkedRepos: () => Promise<LinkedRepo[]>;
  forges: GitForgeAccount[];
  /** Refresh an OAuth account's token before the fetch. */
  freshToken?: (account: GitForgeAccount) => Promise<GitForgeAccount>;
  /** Where the temporary clones go (the review checkouts folder). */
  parentDir: string;
  grep?: CrossRepoGrep;
  timeoutMs?: number;
  concurrency?: number;
}): Promise<ReviewCrossRepoRead> {
  const { settings } = input;
  const contracts = slackReviewContracts(input.files, { max: settings.maxContracts });
  if (!contracts.length) {
    return {
      ...EMPTY,
      note: "Cross-repo impact: no changed exports, routes, events, schema fields or env keys",
    };
  }
  const label = `Cross-repo impact: ${contracts.length} contract${contracts.length === 1 ? "" : "s"}`;
  let linked: LinkedRepo[];
  try {
    linked = await input.linkedRepos();
  } catch (err) {
    return { ...EMPTY, contracts, note: `${label}, couldn't read linked repos: ${errorText(err)}` };
  }
  const repos = crossRepoTargets(linked, input.pr, {
    patterns: settings.repos,
    max: settings.maxRepos,
  });
  if (!repos.length) {
    return {
      ...EMPTY,
      contracts,
      note: `${label}, but no other linked repo to search (Settings → Repos${settings.repos.length ? `, matching ${settings.repos.join(", ")}` : ""})`,
    };
  }
  const patterns = contracts.map(slackReviewContractPattern);
  const matchers = patterns.map((pattern) => new RegExp(pattern));
  const grep = input.grep ?? cloneAndGrepRepo;
  const controller = new AbortController();
  const timeoutMs = input.timeoutMs ?? CROSS_REPO_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const found = new Map<string, SlackReviewCrossRepoHit[]>();
  const failed: string[] = [];
  const failedNames = new Set<string>();
  const searched = new Set<string>();
  const work = eachLimited(repos, input.concurrency ?? CROSS_REPO_CONCURRENCY, async (repo) => {
    if (controller.signal.aborted) return;
    const name = linkedFullName(repo);
    try {
      const resolved = resolveForgeAccount(input.forges, {
        ...(repo.checkout.accountId ? { accountId: repo.checkout.accountId } : {}),
        kind: repo.checkout.forge,
        url: repo.checkout.url,
      });
      const account =
        resolved && input.freshToken
          ? await input.freshToken(resolved).catch(() => resolved)
          : resolved;
      const lines = await grep({
        target: {
          repo: name,
          url: repo.checkout.url,
          ...(repo.checkout.ref ? { ref: repo.checkout.ref } : {}),
          ...(account ? { account } : {}),
        },
        patterns,
        parentDir: input.parentDir,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const hits: SlackReviewCrossRepoHit[] = [];
      const perContract = new Map<number, number>();
      for (const row of lines) {
        matchers.forEach((re, contract) => {
          if (!re.test(row.text)) return;
          const n = perContract.get(contract) ?? 0;
          if (n >= MAX_PER_CONTRACT_REPO) return;
          perContract.set(contract, n + 1);
          hits.push({ contract, repo: name, path: row.path, line: row.line, text: row.text });
        });
      }
      found.set(name, hits);
      searched.add(name);
    } catch (err) {
      if (controller.signal.aborted) return;
      failed.push(`${name} (${errorText(err)})`);
      failedNames.add(name);
    }
  });
  // An injected search may ignore the signal: the deadline holds either way.
  await Promise.race([
    work,
    new Promise<void>((resolve) => controller.signal.addEventListener("abort", () => resolve())),
  ]);
  clearTimeout(timer);
  const reposSearched = repos.map(linkedFullName).filter((name) => searched.has(name));
  const hits = reposSearched
    .flatMap((name) => found.get(name) ?? [])
    .sort((a, b) => a.contract - b.contract);
  const kept = hits.slice(0, settings.maxHits);
  const withUses = reposSearched.filter((name) => found.get(name)?.length);
  const missed = repos
    .map(linkedFullName)
    .filter((name) => !searched.has(name) && !failedNames.has(name));
  const note = [
    `${label}, searched ${reposSearched.length} repo${reposSearched.length === 1 ? "" : "s"}`,
    hits.length
      ? `${hits.length} use${hits.length === 1 ? "" : "s"} in ${withUses.join(", ")}`
      : "no uses",
    failed.length ? `couldn't search ${failed.join(", ")}` : "",
    timedOut ? `stopped after ${Math.round(timeoutMs / 1000)}s` : "",
    timedOut && missed.length ? `not searched: ${missed.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return {
    section: buildSlackReviewCrossRepo(hits, {
      contracts,
      reposSearched,
      maxHits: settings.maxHits,
    }),
    hits: kept,
    contracts,
    reposSearched,
    note,
    usage: slackReviewCrossRepoUsage(reposSearched.length, hits.length),
  };
}
