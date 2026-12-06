/**
 * Linked tickets (`ticketContext`): read the Jira or Linear tickets a PR names with the accounts in
 * Settings → Integrations. Never fails a review: a missing account, a timeout or an unknown key
 * leaves the ticket out with a trace note.
 */
import {
  buildSlackReviewTickets,
  integrationHasToken,
  parseSlackReviewTicket,
  slackReviewTicketKeys,
  type IntegrationAccount,
  type SlackReviewTicket,
  type SlackReviewTicketSource,
} from "@locus/shared";
import { IntegrationsClient } from "../integrations/integrations.js";

/** Per ticket read. */
export const REVIEW_TICKET_TIMEOUT_MS = 8_000;

type TicketClient = {
  call: (
    name: "jira_get" | "linear_get",
    args: Record<string, unknown>,
    rows: IntegrationAccount[] | undefined,
  ) => Promise<{ ok: boolean; output: string }>;
};

export interface ReviewTicketsRead {
  /** The fenced "Linked tickets" section, empty with none. */
  section: string;
  tickets: SlackReviewTicket[];
  /** For the trace, empty when the PR names no ticket. */
  note: string;
}

/** A fetch that gives up after `ms`. */
function fetchWithTimeout(fetchFn: typeof fetch, ms: number): typeof fetch {
  return (input, init) =>
    fetchFn(input, {
      ...init,
      signal: init?.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(ms)])
        : AbortSignal.timeout(ms),
    });
}

export async function readLinkedTickets(input: {
  pull: { title?: string; headRef?: string; body?: string };
  integrations: IntegrationAccount[] | undefined;
  fetchFn?: typeof fetch;
  client?: TicketClient;
  timeoutMs?: number;
}): Promise<ReviewTicketsRead> {
  const keys = slackReviewTicketKeys(input.pull);
  if (!keys.length) return { section: "", tickets: [], note: "" };
  const rows = input.integrations ?? [];
  const sources: SlackReviewTicketSource[] = (["jira", "linear"] as const).filter((kind) =>
    rows.some((row) => row.kind === kind && integrationHasToken(row)),
  );
  if (!sources.length) {
    return {
      section: "",
      tickets: [],
      note: `Linked tickets: ${keys.join(", ")} named, but no Jira or Linear account in Settings → Integrations`,
    };
  }
  const client =
    input.client ??
    new IntegrationsClient(
      fetchWithTimeout(input.fetchFn ?? fetch, input.timeoutMs ?? REVIEW_TICKET_TIMEOUT_MS),
    );
  const tickets: SlackReviewTicket[] = [];
  const missed: string[] = [];
  for (const key of keys) {
    let found: SlackReviewTicket | undefined;
    for (const source of sources) {
      const got = await client
        .call(source === "jira" ? "jira_get" : "linear_get", { issue: key, id: key }, rows)
        .catch(() => ({ ok: false, output: "" }));
      found = got.ok ? parseSlackReviewTicket(source, key, got.output) : undefined;
      if (found) break;
    }
    if (found) tickets.push(found);
    else missed.push(key);
  }
  const read = tickets.map((row) => `${row.key} (${row.source})`).join(", ");
  const note = [
    read ? `Linked tickets: read ${read}` : "",
    missed.length ? `Linked tickets: couldn't read ${missed.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
  return { section: buildSlackReviewTickets(tickets), tickets, note };
}
