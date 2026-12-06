/**
 * `git_log` and `git_blame` over a review clone. The clone is shallow (depth 1), so the first call
 * deepens it once by `historyDepth` commits with the same token-in-env fetch the clone used (the
 * token never goes on argv or into `.git/config`). A fetch that fails or times out makes every
 * history call return a clear tool error; the review carries on without history.
 */
import {
  formatGitBlame,
  SLACK_REVIEW_GIT_BLAME_MAX_LINES,
  SLACK_REVIEW_GIT_LOG_DEFAULT,
  SLACK_REVIEW_GIT_LOG_MAX,
  SLACK_REVIEW_HISTORY_TOOLS,
} from "@locus/shared";
import { stat } from "node:fs/promises";
import { git, REVIEW_TOOL_OUTPUT_MAX, resolveCheckoutPath } from "./reviewCheckout.js";

export const REVIEW_HISTORY_TOOL_NAMES: ReadonlySet<string> = new Set(
  SLACK_REVIEW_HISTORY_TOOLS.map((tool) => tool.name),
);
/** How long the one deepening fetch may take. */
export const HISTORY_FETCH_TIMEOUT_MS = 60_000;
/** Lines of a `-L` range `git_log` follows at most. */
const LOG_RANGE_MAX = 400;

export interface ReviewHistoryOptions {
  /** The clone. */
  root: string;
  /** Git env with the token as an `http.extraHeader` (see `reviewCheckoutAuthEnv`). */
  env: NodeJS.ProcessEnv;
  /** The refspec the clone was fetched with; the deepening fetch uses the same one. */
  spec?: string;
  /** Commits of history wanted behind the PR head. */
  depth: number;
  timeoutMs?: number;
}

type ToolResult = { ok: boolean; output: string; note?: string };
type Deepened = { ok: true; shallow: boolean; note: string } | { ok: false; error: string };

function lastLine(text: string): string {
  return (
    text
      .trim()
      .split("\n")
      .filter((line) => line.trim())
      .at(-1) ?? ""
  ).slice(0, 200);
}

function argInt(args: Record<string, unknown>, key: string): number | undefined {
  const n = Number(args[key]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

function cap(text: string): string {
  return text.length > REVIEW_TOOL_OUTPUT_MAX
    ? `${text.slice(0, REVIEW_TOOL_OUTPUT_MAX)}\n… (output cut at ${REVIEW_TOOL_OUTPUT_MAX} characters)`
    : text;
}

export class ReviewHistory {
  private deepening: Promise<Deepened> | undefined;
  /** The trace note of the deepening, handed out with the first result after it. */
  private pendingNote: string | undefined;

  constructor(private readonly opts: ReviewHistoryOptions) {}

  /** Deepen the clone once; later calls share the outcome. */
  private deepen(): Promise<Deepened> {
    this.deepening ??= this.fetchHistory().then((result) => {
      this.pendingNote = result.ok
        ? result.note
        : `Couldn't fetch history for git_log / git_blame: ${result.error}`;
      return result;
    });
    return this.deepening;
  }

  private async fetchHistory(): Promise<Deepened> {
    const { root } = this.opts;
    const shallow = await git(["rev-parse", "--is-shallow-repository"], { cwd: root }).catch(
      () => undefined,
    );
    if (shallow?.stdout.trim() === "false") {
      return { ok: true, shallow: false, note: "The clone already has full history" };
    }
    const before = await this.count();
    const want = Math.max(1, this.opts.depth - before);
    const started = Date.now();
    let res: Awaited<ReturnType<typeof git>>;
    try {
      res = await git(
        [
          "fetch",
          "-q",
          `--deepen=${want}`,
          "--no-tags",
          "--no-recurse-submodules",
          "origin",
          ...(this.opts.spec ? [this.opts.spec] : []),
        ],
        {
          cwd: root,
          env: this.opts.env,
          timeoutMs: this.opts.timeoutMs ?? HISTORY_FETCH_TIMEOUT_MS,
        },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message || "the fetch timed out" };
    }
    if (res.code !== 0) {
      return { ok: false, error: lastLine(res.stderr || res.stdout) || `git exited ${res.code}` };
    }
    const after = await this.count();
    // A fetch that reached the first commit leaves a full clone: nothing is cut off any more.
    const still = await git(["rev-parse", "--is-shallow-repository"], { cwd: root }).catch(
      () => undefined,
    );
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    return {
      ok: true,
      shallow: still?.stdout.trim() !== "false",
      note: `Fetched ${Math.max(0, after - before)} more commit(s) of history for git_log / git_blame (${after} in all, up to ${this.opts.depth}; ${seconds}s)`,
    };
  }

  private async count(): Promise<number> {
    const res = await git(["rev-list", "--count", "HEAD"], { cwd: this.opts.root }).catch(
      () => undefined,
    );
    return Number(res?.stdout.trim()) || 1;
  }

  async run(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const deepened = await this.deepen();
    const note = this.pendingNote;
    this.pendingNote = undefined;
    const withNote = (result: ToolResult): ToolResult => (note ? { ...result, note } : result);
    if (!deepened.ok) {
      return withNote({
        ok: false,
        output: `History isn't available in this review (${deepened.error}). Judge the change from the code at the PR head.`,
      });
    }
    try {
      if (name === "git_log") return withNote(await this.log(args, deepened.shallow));
      if (name === "git_blame") return withNote(await this.blame(args, deepened.shallow));
      return withNote({ ok: false, output: `Unknown tool ${name}.` });
    } catch (err) {
      return withNote({ ok: false, output: err instanceof Error ? err.message : String(err) });
    }
  }

  private edge(shallow: boolean): string {
    return shallow
      ? `\n(History in this clone goes back about ${this.opts.depth} commits from the PR head; older changes aren't shown.)`
      : "";
  }

  private async log(args: Record<string, unknown>, shallow: boolean): Promise<ToolResult> {
    const raw = typeof args.path === "string" ? args.path.trim() : "";
    if (!raw) return { ok: false, output: "path is required" };
    const target = await resolveCheckoutPath(this.opts.root, raw);
    if ("error" in target) return { ok: false, output: target.error };
    const count = Math.min(
      SLACK_REVIEW_GIT_LOG_MAX,
      argInt(args, "max_count") ?? SLACK_REVIEW_GIT_LOG_DEFAULT,
    );
    const start = argInt(args, "start_line");
    const end = argInt(args, "end_line");
    const gitArgs = [
      "log",
      `-n${count}`,
      "--no-color",
      "--no-decorate",
      "--date=short",
      "--format=%h %ad %an: %s",
    ];
    let header = `${target.rel}: newest first`;
    if (start) {
      const info = await stat(target.abs);
      if (info.isDirectory())
        return { ok: false, output: "a line range needs a file, not a folder" };
      const last = Math.min(Math.max(start, end ?? start), start + LOG_RANGE_MAX - 1);
      // `-L` takes a file name, not a pathspec; it's joined to the flag so it can't be an option.
      gitArgs.push(`-L${start},${last}:${target.rel}`);
      header = `${target.rel} lines ${start}-${last}: commits that changed them, newest first, each with its change`;
    } else {
      const info = await stat(target.abs);
      if (!info.isDirectory()) gitArgs.push("--follow");
      gitArgs.push("--", `:(literal)${target.rel || "."}`);
    }
    const res = await git(gitArgs, { cwd: this.opts.root });
    if (res.code !== 0) {
      return { ok: false, output: lastLine(res.stderr || res.stdout) || "git log failed" };
    }
    const body = res.stdout.trim();
    if (!body) return { ok: true, output: `No commits touch ${target.rel}.${this.edge(shallow)}` };
    return { ok: true, output: cap(`${header}\n${body}${this.edge(shallow)}`) };
  }

  private async blame(args: Record<string, unknown>, shallow: boolean): Promise<ToolResult> {
    const raw = typeof args.path === "string" ? args.path.trim() : "";
    if (!raw) return { ok: false, output: "path is required" };
    const target = await resolveCheckoutPath(this.opts.root, raw);
    if ("error" in target) return { ok: false, output: target.error };
    const info = await stat(target.abs);
    if (info.isDirectory()) return { ok: false, output: `${target.rel} is a folder` };
    const start = argInt(args, "start_line") ?? 1;
    const end = Math.min(
      Math.max(start, argInt(args, "end_line") ?? start),
      start + SLACK_REVIEW_GIT_BLAME_MAX_LINES - 1,
    );
    const res = await git(["blame", "--porcelain", `-L${start},${end}`, "--", target.rel], {
      cwd: this.opts.root,
    });
    if (res.code !== 0) {
      return { ok: false, output: lastLine(res.stderr || res.stdout) || "git blame failed" };
    }
    return {
      ok: true,
      output: cap(`${formatGitBlame(target.rel, res.stdout)}${shallow ? this.edge(true) : ""}`),
    };
  }
}
