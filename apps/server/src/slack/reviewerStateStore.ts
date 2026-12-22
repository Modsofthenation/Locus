/**
 * Where the Slack reviewer's state lives on disk: `<dataDir>/slack-reviewers/state.sqlite`.
 *
 * The service keeps the whole `StateFile` in memory and asks for a save after each change. A save
 * used to rewrite one pretty-printed JSON file holding every reviewer's 500 reviewed PRs, runs and
 * ledger. Here the state is cut into rows, and a save writes only the rows whose JSON changed since
 * the last save, in one transaction:
 *
 * - `reviewer:<id>`: one reviewer's state without its reviewed PRs
 * - `reviewed:<id>\u001f<pr key>`: one reviewed PR of one reviewer
 * - `queue`, `answers`, `runs`: the saved review queue, the saved thread questions, and the recent runs
 *
 * A `state.json` from an earlier version is imported on first load and renamed to
 * `state.json.migrated`, so downgrading still finds it. A database that can't be opened falls back
 * to the JSON file, so a broken SQLite never stops reviews.
 */
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type ReviewedEntry,
  type ReviewerState,
  type StateFile,
  readReviewerStateFile,
  writeReviewerStateFile,
} from "./reviewerState.js";

const REVIEWER = "reviewer:";
const REVIEWED = "reviewed:";
const SEP = "\u001f";

/** Cut the state into the rows it is stored as. */
export function reviewerStateRows(state: StateFile): Map<string, string> {
  const rows = new Map<string, string>();
  for (const [id, rs] of Object.entries(state.reviewers ?? {})) {
    const { reviewed, ...rest } = rs;
    rows.set(`${REVIEWER}${id}`, JSON.stringify(rest));
    for (const [key, entry] of Object.entries(reviewed ?? {})) {
      rows.set(`${REVIEWED}${id}${SEP}${key}`, JSON.stringify(entry));
    }
  }
  if (state.queue) rows.set("queue", JSON.stringify(state.queue));
  if (state.answers) rows.set("answers", JSON.stringify(state.answers));
  if (state.runs) rows.set("runs", JSON.stringify(state.runs));
  return rows;
}

/**
 * Put rows back together. `reviewed` keeps the order rows were first inserted in (SQLite `rowid`),
 * which is the order the service trims the oldest from.
 */
export function reviewerStateFromRows(rows: Iterable<[string, string]>): StateFile {
  const state: StateFile = { reviewers: {} };
  const reviewed: Array<[string, string, ReviewedEntry]> = [];
  for (const [key, value] of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      continue;
    }
    if (key.startsWith(REVIEWER)) {
      const id = key.slice(REVIEWER.length);
      const rest = parsed as Omit<ReviewerState, "reviewed">;
      state.reviewers[id] = { ...rest, reviewed: state.reviewers[id]?.reviewed ?? {} };
    } else if (key.startsWith(REVIEWED)) {
      const body = key.slice(REVIEWED.length);
      const at = body.indexOf(SEP);
      if (at < 0) continue;
      reviewed.push([body.slice(0, at), body.slice(at + 1), parsed as ReviewedEntry]);
    } else if (key === "queue" && Array.isArray(parsed)) {
      state.queue = parsed as StateFile["queue"];
    } else if (key === "answers" && Array.isArray(parsed)) {
      state.answers = parsed as StateFile["answers"];
    } else if (key === "runs" && Array.isArray(parsed)) {
      state.runs = parsed as StateFile["runs"];
    }
  }
  for (const [id, key, entry] of reviewed) {
    const rs = state.reviewers[id];
    // A reviewed row whose reviewer row is gone belongs to nothing.
    if (rs) rs.reviewed[key] = entry;
  }
  return state;
}

export class ReviewerStateStore {
  private db: DatabaseSync | undefined;
  /** Rows as last written, so a save sends only what changed. */
  private written = new Map<string, string>();
  /** The SQLite file couldn't be used: read and write the JSON file as before. */
  private jsonOnly = false;

  constructor(private readonly dir: string) {}

  get sqlitePath(): string {
    return join(this.dir, "state.sqlite");
  }

  get jsonPath(): string {
    return join(this.dir, "state.json");
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    mkdirSync(this.dir, { recursive: true });
    const db = new DatabaseSync(this.sqlitePath);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    this.db = db;
    return db;
  }

  async load(): Promise<StateFile> {
    if (this.jsonOnly) return readReviewerStateFile(this.jsonPath);
    let db: DatabaseSync;
    try {
      db = this.open();
    } catch {
      this.jsonOnly = true;
      return readReviewerStateFile(this.jsonPath);
    }
    const rows = db.prepare("SELECT key, value FROM state ORDER BY rowid").all() as Array<{
      key: string;
      value: string;
    }>;
    if (!rows.length && existsSync(this.jsonPath)) {
      // First start after the upgrade: bring the JSON file in, then keep it aside.
      const legacy = await readReviewerStateFile(this.jsonPath);
      await this.save(legacy);
      try {
        renameSync(this.jsonPath, `${this.jsonPath}.migrated`);
      } catch {
        // Left in place it is only read again if the database is emptied.
      }
      return legacy;
    }
    this.written = new Map(rows.map((row) => [row.key, row.value]));
    return reviewerStateFromRows(rows.map((row) => [row.key, row.value]));
  }

  /** Write the rows that changed since the last save. Returns how many rows were written or removed. */
  async save(state: StateFile): Promise<number> {
    if (this.jsonOnly) {
      await writeReviewerStateFile(this.jsonPath, state);
      return 0;
    }
    const db = this.open();
    const next = reviewerStateRows(state);
    const upsert = db.prepare(
      "INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    const remove = db.prepare("DELETE FROM state WHERE key = ?");
    let changed = 0;
    db.exec("BEGIN");
    try {
      for (const [key, value] of next) {
        if (this.written.get(key) === value) continue;
        upsert.run(key, value);
        changed++;
      }
      for (const key of this.written.keys()) {
        if (next.has(key)) continue;
        remove.run(key);
        changed++;
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    this.written = next;
    return changed;
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }
}
