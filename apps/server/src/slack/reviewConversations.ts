/**
 * Every finished review and answer, for Reviews → Chats: `<dataDir>/slack-reviewers/history.sqlite`.
 * Recent reviews keeps the last 50 runs in the reviewer state, which is rewritten on each save; this
 * keeps the last `SLACK_REVIEW_CHAT_MAX_RUNS` in a table of their own, one row per run, grouped into
 * conversations: one reviewer on one PR in one Slack thread.
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  parsePullUrl,
  slackReviewPullKey,
  slackReviewRunPreview,
  SLACK_REVIEW_CHAT_MAX_RUNS,
  type SlackReviewActive,
  type SlackReviewConversation,
  type SlackReviewConversationList,
  type SlackReviewConversationSummary,
  type SlackReviewRun,
} from "@locus/shared";

type ConversationKey = Pick<SlackReviewRun, "reviewerId" | "pr" | "url" | "channelId" | "threadTs">;

/** Stable id of the conversation a run belongs to. Runs with no thread group by PR. */
export function reviewConversationId(run: ConversationKey): string {
  const pr = parsePullUrl(run.url);
  const thread = run.channelId && run.threadTs ? `${run.channelId}:${run.threadTs}` : "";
  return createHash("sha256")
    .update(JSON.stringify([run.reviewerId, pr ? slackReviewPullKey(pr) : run.pr, thread]))
    .digest("hex")
    .slice(0, 32);
}

const isAnswer = (run: SlackReviewRun) => run.outcome === "answered" || run.question !== undefined;

type GroupRow = { conversation: string; runs: number; answers: number; last: number };

export class ReviewConversationStore {
  private db: DatabaseSync | undefined;

  constructor(
    private readonly dir: string,
    private readonly maxRuns: number = SLACK_REVIEW_CHAT_MAX_RUNS,
  ) {}

  private open(): DatabaseSync {
    if (this.db) return this.db;
    let db: DatabaseSync;
    try {
      mkdirSync(this.dir, { recursive: true });
      db = this.prepare(new DatabaseSync(join(this.dir, "history.sqlite")));
    } catch {
      // A broken file never stops reviews: keep this process's runs in memory.
      db = this.prepare(new DatabaseSync(":memory:"));
    }
    this.db = db;
    return db;
  }

  private prepare(db: DatabaseSync): DatabaseSync {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec(
      `CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation TEXT NOT NULL,
        reviewer TEXT NOT NULL,
        pr TEXT NOT NULL,
        answer INTEGER NOT NULL,
        value TEXT NOT NULL
      )`,
    );
    db.exec("CREATE INDEX IF NOT EXISTS runs_conversation ON runs (conversation, id)");
    return db;
  }

  /** Copy in the runs an earlier version kept (newest first), when nothing is stored yet. */
  seed(runs: readonly SlackReviewRun[]): void {
    const { n } = this.open().prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number };
    if (n) return;
    for (const run of [...runs].reverse()) this.add(run);
  }

  add(run: SlackReviewRun): void {
    const db = this.open();
    db.prepare(
      "INSERT INTO runs (conversation, reviewer, pr, answer, value) VALUES (?, ?, ?, ?, ?)",
    ).run(
      reviewConversationId(run),
      run.reviewerId,
      run.pr,
      isAnswer(run) ? 1 : 0,
      JSON.stringify(run),
    );
    db.prepare(
      "DELETE FROM runs WHERE id <= (SELECT id FROM runs ORDER BY id DESC LIMIT 1 OFFSET ?)",
    ).run(this.maxRuns);
  }

  /** Conversations newest first, the ones with a run queued or going on top. */
  list(
    active: readonly SlackReviewActive[],
    opts: { limit: number; reviewerId?: string; query?: string },
  ): SlackReviewConversationList {
    const query = opts.query?.trim().toLowerCase() ?? "";
    const wanted = (reviewerId: string, pr: string) =>
      (!opts.reviewerId || reviewerId === opts.reviewerId) && pr.toLowerCase().includes(query);
    const live = new Map<string, SlackReviewActive[]>();
    for (const row of active) {
      if (!row.conversationId || !wanted(row.reviewerId, row.pr)) continue;
      const rows = live.get(row.conversationId);
      if (rows) rows.push(row);
      else live.set(row.conversationId, [row]);
    }
    const groups = this.open()
      .prepare(
        `SELECT conversation, COUNT(*) AS runs, SUM(answer) AS answers, MAX(id) AS last
         FROM runs
         WHERE (? = '' OR reviewer = ?) AND instr(lower(pr), ?) > 0
         GROUP BY conversation ORDER BY last DESC`,
      )
      .all(opts.reviewerId ?? "", opts.reviewerId ?? "", query) as unknown as GroupRow[];
    const byId = new Map(groups.map((row) => [row.conversation, row]));
    const ids = [
      ...[...live.keys()].reverse(),
      ...groups.map((row) => row.conversation).filter((id) => !live.has(id)),
    ];
    return {
      total: ids.length,
      conversations: ids
        .slice(0, opts.limit)
        .flatMap((id) => this.summary(id, byId.get(id), live.get(id)) ?? []),
    };
  }

  private summary(
    id: string,
    group: GroupRow | undefined,
    active: SlackReviewActive[] = [],
  ): SlackReviewConversationSummary | undefined {
    const newest = group
      ? (this.open().prepare("SELECT value FROM runs WHERE id = ?").get(group.last) as
          { value: string } | undefined)
      : undefined;
    const run = newest ? (JSON.parse(newest.value) as SlackReviewRun) : undefined;
    return summarize(id, run, active, group?.runs ?? 0, group?.answers ?? 0);
  }

  /** One conversation with its runs oldest first, or undefined when nothing is known of it. */
  get(id: string, active: readonly SlackReviewActive[]): SlackReviewConversation | undefined {
    const rows = this.open()
      .prepare("SELECT value FROM runs WHERE conversation = ? ORDER BY id")
      .all(id) as Array<{ value: string }>;
    const runs = rows.map((row) => JSON.parse(row.value) as SlackReviewRun);
    const live = active.filter((row) => row.conversationId === id);
    const head = summarize(id, runs.at(-1), live, runs.length, runs.filter(isAnswer).length);
    return head ? { ...head, runs, active: live } : undefined;
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }
}

function summarize(
  id: string,
  run: SlackReviewRun | undefined,
  active: SlackReviewActive[],
  total: number,
  answers: number,
): SlackReviewConversationSummary | undefined {
  const source = active[0] ?? run;
  if (!source) return undefined;
  const preview = run ? slackReviewRunPreview(run) : "";
  return {
    id,
    reviewerId: source.reviewerId,
    pr: source.pr,
    url: source.url,
    ...(source.channelId && source.threadTs
      ? { channelId: source.channelId, threadTs: source.threadTs }
      : {}),
    updatedAt: active[0]?.since ?? run!.at,
    reviews: total - answers,
    answers,
    ...(run ? { outcome: run.outcome } : {}),
    ...(preview ? { preview } : {}),
    ...(source.dryRun ? { dryRun: true } : {}),
    ...(active.length
      ? { live: active.some((row) => row.status === "running") ? "running" : "queued" }
      : {}),
  };
}
