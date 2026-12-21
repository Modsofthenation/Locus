/**
 * `locus review [--reviewer <id>] [--base <ref>] [--staged|--uncommitted] [--fail-on <severity>]`
 * and `locus review dismiss <n…|all> [reason]`: review the current branch with a Slack reviewer
 * before its PR exists. Nothing is posted. See docs/cli.md and
 * docs/slack-pr-reviewer/when-it-reviews.md#review-before-the-pr.
 */
import { execFile } from "node:child_process";
import {
  formatSlackLocalFindings,
  parseSlackLocalFailOn,
  selectSlackReviewers,
  slackLocalReviewFails,
  slackRepoFromRemote,
  slackReviewerRepoAllowed,
  slackLocalReviewPull,
  type LocusConfig,
  type SlackLocalFailOn,
  type SlackReviewComment,
  type SlackReviewer,
} from "@locus/shared";
import { UsageError, flagBool, flagStr } from "./args.js";
import type { Ctx } from "./commands.js";
import { CliExitError } from "./exit.js";
import { printJson } from "./format.js";

/** Runs git with `args` in the current directory and resolves with its stdout. */
export type GitRunner = (args: string[]) => Promise<string>;

export const defaultGit: GitRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile("git", args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(stdout);
    });
  });

export interface LocalReviewOptions {
  reviewer?: string;
  base?: string;
  /** `head`: the committed branch; `staged` / `uncommitted`: a diff of the index / work tree. */
  mode: "head" | "staged" | "uncommitted";
  failOn: SlackLocalFailOn;
}

/** Read and check `locus review`'s flags. */
export function parseLocalReviewFlags(flags: Ctx["flags"]): LocalReviewOptions {
  const staged = flagBool(flags, "staged");
  const uncommitted = flagBool(flags, "uncommitted");
  if (staged && uncommitted) throw new UsageError("Pick one of --staged and --uncommitted");
  const failOn = parseSlackLocalFailOn(flagStr(flags, "fail-on"));
  if (!failOn) throw new UsageError("--fail-on must be blocker, major, minor, nit or none");
  const reviewer = flagStr(flags, "reviewer");
  const base = flagStr(flags, "base");
  return {
    ...(reviewer ? { reviewer } : {}),
    ...(base ? { base } : {}),
    mode: staged ? "staged" : uncommitted ? "uncommitted" : "head",
    failOn,
  };
}

const line = async (git: GitRunner, args: string[]) => (await git(args)).trim();
const maybe = (git: GitRunner, args: string[]) => line(git, args).catch(() => "");

/** The repo (`host/owner/repo`), branch, and remote the current checkout tracks. */
export async function readLocalRepo(
  git: GitRunner,
): Promise<{ repo: string; branch: string; remote: string }> {
  const branch = await maybe(git, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!branch) throw new UsageError("Not in a git repository");
  const tracked = branch === "HEAD" ? "" : await maybe(git, ["config", `branch.${branch}.remote`]);
  const remotes = (await maybe(git, ["remote"])).split("\n").filter(Boolean);
  const remote = tracked || (remotes.includes("origin") ? "origin" : remotes[0]) || "";
  if (!remote) throw new UsageError("This repository has no remote to map to a forge repo");
  const url = await maybe(git, ["remote", "get-url", remote]);
  const repo = slackRepoFromRemote(url);
  if (!repo) throw new UsageError(`Can't read host/owner/repo from remote ${remote} (${url})`);
  return { repo, branch: branch === "HEAD" ? "" : branch, remote };
}

/** What `locus review` sends, read from git. */
export async function collectLocalReview(
  git: GitRunner,
  opts: Pick<LocalReviewOptions, "base" | "mode">,
): Promise<Record<string, string>> {
  const { repo, branch, remote } = await readLocalRepo(git);
  // The default branch's remote ref (origin/HEAD), else main or master on the remote.
  const originHead = (
    await maybe(git, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`])
  ).replace(/^refs\/remotes\//, "");
  let defaultRef = originHead;
  if (!defaultRef) {
    for (const name of ["main", "master"]) {
      if (await maybe(git, ["rev-parse", "--verify", "--quiet", `${remote}/${name}`])) {
        defaultRef = `${remote}/${name}`;
        break;
      }
    }
  }
  const baseRef = opts.base ?? defaultRef;
  if (!baseRef) throw new UsageError(`Can't find ${remote}'s default branch. Pass --base <ref>`);
  const base = opts.base
    ? await line(git, ["rev-parse", "--verify", `${opts.base}^{commit}`])
    : await line(git, ["merge-base", "HEAD", baseRef]);
  const head = await line(git, ["rev-parse", "HEAD"]);
  const baseBranch = (opts.base ?? defaultRef).replace(new RegExp(`^${remote}/`), "");
  const title = await maybe(git, ["log", "-1", "--format=%s"]);
  const out: Record<string, string> = {
    repo,
    base,
    ...(branch ? { branch } : {}),
    ...(baseBranch && !/^[0-9a-f]{7,40}$/.test(baseBranch) ? { baseBranch } : {}),
    ...(title && opts.mode === "head" ? { title } : {}),
  };
  if (opts.mode === "staged") return { ...out, diff: await git(["diff", "--cached", base]) };
  if (opts.mode === "uncommitted") return { ...out, diff: await git(["diff", base]) };
  // A head the remote has is read from the forge; otherwise send the committed diff with it.
  const pushed = await maybe(git, ["branch", "-r", "--contains", head]);
  return pushed ? { ...out, head } : { ...out, head, diff: await git(["diff", base, head]) };
}

/** `--reviewer`, else the only reviewer, else the only one whose repo list allows `repo`. */
export function pickLocalReviewer(
  all: SlackReviewer[],
  repo: string,
  wanted: string | undefined,
): SlackReviewer {
  if (!all.length) throw new UsageError("No Slack reviewers. Add one in Settings → Slack.");
  if (wanted) {
    try {
      return selectSlackReviewers(all, [wanted])[0]!;
    } catch (err) {
      throw new UsageError(err instanceof Error ? err.message : String(err));
    }
  }
  if (all.length === 1) return all[0]!;
  const pr = slackLocalReviewPull(repo);
  const fits = all.filter((row) => row.enabled && slackReviewerRepoAllowed(row, pr));
  if (fits.length === 1) return fits[0]!;
  throw new UsageError(
    `More than one reviewer could review ${repo}. Pick one with --reviewer (${all.map((row) => row.name || row.id).join(", ")})`,
  );
}

interface LocalReviewAnswer {
  outcome: string;
  reason?: string;
  findings: SlackReviewComment[];
  summary?: string;
  risk?: { level: string; reason?: string };
  model?: string;
  usd?: number;
  traceId?: string;
  dismissed?: number;
  branch?: string;
}

async function reviewers(ctx: Ctx): Promise<SlackReviewer[]> {
  return (await ctx.client.get<LocusConfig>("/api/config")).slackReviewers ?? [];
}

/** `locus review`: exit 1 with findings at `--fail-on` or worse, 2 when the review failed. */
export async function cmdLocalReview(ctx: Ctx, git: GitRunner = defaultGit): Promise<void> {
  const opts = parseLocalReviewFlags(ctx.flags);
  const body = await collectLocalReview(git, opts);
  if (body.diff !== undefined && !body.diff.trim()) {
    throw new UsageError(
      opts.mode === "head" ? "No changes against the base" : `No ${opts.mode} changes to review`,
    );
  }
  const reviewer = pickLocalReviewer(await reviewers(ctx), body.repo!, opts.reviewer);
  if (!ctx.json)
    ctx.err(`Reviewing ${body.branch ?? "HEAD"} with ${reviewer.name || reviewer.id}…`);
  const result = await ctx.client.post<LocalReviewAnswer>(
    `/api/slack/reviewers/${encodeURIComponent(reviewer.id)}/local-review`,
    body,
  );
  if (ctx.json) printJson(ctx.writeln, result);
  else {
    if (result.summary) ctx.writeln(result.summary);
    if (result.risk) {
      ctx.writeln(
        `Risk: ${result.risk.level}${result.risk.reason ? ` (${result.risk.reason})` : ""}`,
      );
    }
    if (result.outcome !== "failed" && result.outcome !== "skipped") {
      for (const row of formatSlackLocalFindings(result.findings)) ctx.writeln(row);
    }
    const bits = [
      result.model,
      result.usd !== undefined ? `$${result.usd.toFixed(4)}` : "",
      result.dismissed ? `${result.dismissed} dismissed before` : "",
      result.traceId ? `trace ${result.traceId}` : "",
    ].filter(Boolean);
    if (bits.length) ctx.writeln(bits.join(" · "));
    if (result.findings.length && body.branch) {
      ctx.writeln("Dismiss one with `locus review dismiss <n> [reason]`.");
    }
  }
  if (result.outcome === "failed" || result.outcome === "skipped") {
    throw new CliExitError(2, `Review ${result.outcome}: ${result.reason ?? "no reason given"}`);
  }
  if (slackLocalReviewFails(result.findings, opts.failOn)) throw new CliExitError(1, "");
}

/** `locus review dismiss <n…|all> [reason]`: dismiss findings of the branch's last local review. */
export async function cmdLocalReviewDismiss(ctx: Ctx, git: GitRunner = defaultGit): Promise<void> {
  const ids: number[] = [];
  let all = false;
  let rest = 0;
  for (const token of ctx.args) {
    if (token === "all") all = true;
    else if (/^#?\d+$/.test(token)) ids.push(Number(token.replace("#", "")));
    else break;
    rest += 1;
  }
  if (!all && !ids.length)
    throw new UsageError("Missing finding number (locus review dismiss <n>)");
  const reason = ctx.args.slice(rest).join(" ");
  const { repo, branch } = await readLocalRepo(git);
  if (!branch) throw new UsageError("Check out a branch: dismissals are kept per branch");
  const reviewer = pickLocalReviewer(await reviewers(ctx), repo, flagStr(ctx.flags, "reviewer"));
  const result = await ctx.client.post<{
    dismissed: Array<{ id: number; path: string; line: number; body: string }>;
    total: number;
  }>(`/api/slack/reviewers/${encodeURIComponent(reviewer.id)}/local-review/dismiss`, {
    repo,
    branch,
    ids: all ? "all" : ids,
    ...(reason ? { reason } : {}),
  });
  if (ctx.json) return printJson(ctx.writeln, result);
  if (!result.dismissed.length) ctx.writeln("Already dismissed.");
  for (const row of result.dismissed) {
    ctx.writeln(`Dismissed #${row.id} ${row.path}${row.line ? `:${row.line}` : ""}`);
  }
  ctx.writeln(`The PR for ${branch} treats ${result.total} finding(s) as dismissed.`);
}
