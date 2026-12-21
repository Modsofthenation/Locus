import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { swarmEvents, type AgentSession, type SwarmEvent } from "@locus/shared";

// Short transactions and no persistent handle, so a workspace wipe can remove the file.
export class SwarmJournal {
  private file: string;
  private enabled?: boolean;
  private last = new Map<string, string>();
  constructor(dir: string) {
    this.file = join(dir, "swarm.sqlite");
  }
  private access<T>(fn: (db: DatabaseSync, days: number) => T) {
    const db = new DatabaseSync(this.file);
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS settings(days INTEGER);
 CREATE TABLE IF NOT EXISTS events(session TEXT,id TEXT,at INTEGER,kind TEXT,state TEXT,peer TEXT,PRIMARY KEY(session,id,kind,state));
 CREATE INDEX IF NOT EXISTS event_time ON events(at); BEGIN IMMEDIATE`);
      const days = Number(db.prepare("SELECT days FROM settings").get()?.days ?? 0);
      this.enabled = days > 0;
      const value = fn(db, days);
      db.exec("COMMIT");
      return value;
    } finally {
      db.close();
    }
  }
  configure(days: number) {
    if (!Number.isInteger(days) || days < 0 || days > 30) throw Error("Choose 0–30 days");
    this.last.clear();
    this.access((db) => {
      db.exec("DELETE FROM settings");
      db.prepare("INSERT INTO settings VALUES (?)").run(days);
      if (!days) db.exec("DELETE FROM events");
      else this.prune(db, days);
    });
    this.enabled = days > 0;
  }
  private prune(db: DatabaseSync, days: number) {
    db.prepare("DELETE FROM events WHERE at < ?").run(Date.now() - days * 86400000);
    db.exec(
      "DELETE FROM events WHERE rowid IN (SELECT rowid FROM events ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 50000)",
    );
  }
  record(s: AgentSession) {
    if (this.enabled === false || !existsSync(this.file)) return;
    const events = swarmEvents(s, true);
    const signature = JSON.stringify(events);
    if (this.last.get(s.id) === signature) return;
    this.access((db, days) => {
      if (!days) return;
      const put = db.prepare("INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?)");
      for (const e of events) put.run(e.session, e.id, e.at, e.kind, e.state, e.peer ?? null);
      this.prune(db, days);
    });
    this.last.set(s.id, signature);
  }
  forget(id: string) {
    this.last.delete(id);
    if (existsSync(this.file))
      this.access((db) => db.prepare("DELETE FROM events WHERE session=? OR peer=?").run(id, id));
  }
  read() {
    if (!existsSync(this.file)) return { days: 0, events: [] };
    return this.access((db, days) => {
      this.prune(db, days);
      const events = db
        .prepare("SELECT * FROM events ORDER BY at DESC,rowid DESC LIMIT 5000")
        .all() as unknown as SwarmEvent[];
      return { days, events };
    });
  }
}
