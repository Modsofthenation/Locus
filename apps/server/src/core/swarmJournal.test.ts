import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import type { AgentSession } from "@locus/shared";
import { SwarmJournal } from "./swarmJournal.js";

it("archives only event metadata, honours retention and forgets deleted sessions", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-test-"));
  try {
    const journal = new SwarmJournal(dir);
    const now = new Date().toISOString();
    const s = {
      id: "a",
      status: "running",
      messages: [
        {
          id: "old",
          role: "user",
          content: "secret text",
          createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
        },
        {
          id: "new",
          role: "assistant",
          createdAt: now,
          content: "secret",
          toolCalls: [
            {
              name: "exec",
              id: "c",
              arguments: { command: "npm test secret" },
              startedAt: now,
              finishedAt: now,
              result: "secret exit code: 1",
            },
          ],
        },
      ],
    } as AgentSession;
    journal.record(s);
    expect(journal.read().events).toHaveLength(0);
    journal.configure(7);
    journal.record(s);
    journal.record(s);
    expect(new SwarmJournal(dir).read().events).toHaveLength(3);
    expect(readFileSync(join(dir, "swarm.sqlite")).includes("secret")).toBe(false);
    journal.configure(1);
    expect(journal.read().events.map((e) => e.state)).toEqual(["failed", "start"]);
    journal.forget("a");
    expect(journal.read().events).toHaveLength(0);
    journal.record(s);
    journal.configure(0);
    expect(journal.read().events).toHaveLength(0);
    expect(() => journal.configure(31)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
