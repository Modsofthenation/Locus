import { describe, expect, it } from "vitest";
import type { IntegrationAccount } from "@locus/shared";
import { readLinkedTickets } from "./reviewerTickets.js";

const jira = {
  id: "j",
  kind: "jira",
  baseUrl: "https://x.atlassian.net",
  token: "a@b:t",
} as IntegrationAccount;
const linear = {
  id: "l",
  kind: "linear",
  baseUrl: "https://api.linear.app",
  token: "k",
} as IntegrationAccount;

function client(answers: Record<string, { ok: boolean; output: string }>) {
  const calls: string[] = [];
  return {
    calls,
    call: async (name: "jira_get" | "linear_get", args: Record<string, unknown>) => {
      calls.push(`${name}:${String(args.issue)}`);
      return answers[`${name}:${String(args.issue)}`] ?? { ok: false, output: "nope" };
    },
  };
}

describe("readLinkedTickets", () => {
  it("does nothing when the PR names no ticket", async () => {
    const c = client({});
    const out = await readLinkedTickets({
      pull: { title: "Fix it" },
      integrations: [jira],
      client: c,
    });
    expect(out).toEqual({ section: "", tickets: [], note: "" });
    expect(c.calls).toEqual([]);
  });

  it("says so when no tracker account is set up", async () => {
    const out = await readLinkedTickets({ pull: { title: "PAY-1 fix" }, integrations: [] });
    expect(out.section).toBe("");
    expect(out.note).toContain("no Jira or Linear account");
  });

  it("tries Jira, then Linear, and notes what it couldn't read", async () => {
    const c = client({
      "jira_get:PAY-1": {
        ok: true,
        output: JSON.stringify({ key: "PAY-1", fields: { summary: "Refunds", description: "AC" } }),
      },
      "linear_get:WEB-2": {
        ok: true,
        output: JSON.stringify({ identifier: "WEB-2", title: "Login", state: "Todo" }),
      },
    });
    const out = await readLinkedTickets({
      pull: { title: "PAY-1 and WEB-2", body: "" },
      integrations: [jira, linear],
      client: c,
    });
    expect(c.calls).toEqual(["jira_get:PAY-1", "jira_get:WEB-2", "linear_get:WEB-2"]);
    expect(out.tickets.map((row) => `${row.key}:${row.source}`)).toEqual([
      "PAY-1:jira",
      "WEB-2:linear",
    ]);
    expect(out.section).toContain("PAY-1: Refunds");
    expect(out.note).toBe("Linked tickets: read PAY-1 (jira), WEB-2 (linear)");
  });

  it("never throws: a failing client leaves the ticket out", async () => {
    const out = await readLinkedTickets({
      pull: { title: "PAY-1" },
      integrations: [jira],
      client: {
        call: async () => {
          throw new Error("timeout");
        },
      },
    });
    expect(out.section).toBe("");
    expect(out.note).toBe("Linked tickets: couldn't read PAY-1");
  });

  it("gives up on a slow tracker", async () => {
    const slow: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const out = await readLinkedTickets({
      pull: { title: "PAY-1" },
      integrations: [jira],
      fetchFn: slow,
      timeoutMs: 20,
    });
    expect(out.note).toBe("Linked tickets: couldn't read PAY-1");
  });
});
