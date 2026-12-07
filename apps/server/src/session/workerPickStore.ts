import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  addWorkerPick,
  parseWorkerPicks,
  type AgentSession,
  type RepoCheckout,
  type WorkerPickRecord,
} from "@locus/shared";
import { replaceFile } from "../core/atomic.js";

/**
 * The key a race is filed under. A linked repository's id survives re-clones; otherwise the
 * host checkout root (the source of every worktree), then the clone URL for Docker agents.
 */
export function pickRepoKey(
  session: Pick<AgentSession, "repoId" | "worktree" | "hostDir" | "repo">,
  checkoutRoot?: (session: AgentSession, checkout?: RepoCheckout) => string | undefined,
): string | undefined {
  if (session.repoId) return `repo:${session.repoId}`;
  const root =
    session.worktree?.source ??
    checkoutRoot?.(session as AgentSession, session.repo) ??
    session.hostDir;
  if (root) return `dir:${root}`;
  return session.repo?.url ? `url:${session.repo.url}` : undefined;
}

/** `<dataDir>/worker-picks.json`: one row per merged race. Writes are serialized. */
export class WorkerPickStore {
  private readonly path: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.path = join(dataDir, "worker-picks.json");
  }

  async load(): Promise<WorkerPickRecord[]> {
    try {
      return parseWorkerPicks(JSON.parse(await readFile(this.path, "utf8")) as unknown);
    } catch {
      return [];
    }
  }

  record(pick: WorkerPickRecord): Promise<void> {
    const next = this.queue
      .catch(() => undefined)
      .then(async () => {
        const rows = addWorkerPick(await this.load(), pick);
        await replaceFile(this.path, `${JSON.stringify(rows, null, 2)}\n`);
      });
    this.queue = next;
    return next;
  }
}
