/**
 * Linked tickets (`ticketContext`): Jira and Linear keys a PR names in its title, head branch or
 * description, and the fenced "Linked tickets" section built from what the trackers return. Pure;
 * the server reads the tickets with the accounts in Settings → Integrations.
 */
import { wrapUntrusted } from "../untrusted.js";

/** Tickets read per review. */
export const SLACK_REVIEW_TICKETS_MAX = 2;
/** Characters of each ticket's text (description, acceptance criteria first). */
export const SLACK_REVIEW_TICKET_TEXT_MAX = 1_500;

/**
 * Prefixes that look like ticket keys but name standards, hashes and encodings
 * (`CVE-2024-1234`, `UTF-8`, `ISO-8601`, `SHA-256`, `RFC-7231`).
 */
const NOT_TICKET_PREFIXES = new Set([
  "AES",
  "ARM",
  "BASE",
  "BIP",
  "CP",
  "CRC",
  "CSS",
  "CVE",
  "CWE",
  "ECMA",
  "EIP",
  "ES",
  "GHSA",
  "GPT",
  "H",
  "HTML",
  "HTTP",
  "IEC",
  "IEEE",
  "IPV",
  "ISO",
  "JSR",
  "MD",
  "OWASP",
  "PEP",
  "PR",
  "RFC",
  "RSA",
  "SHA",
  "SSL",
  "TLS",
  "TS",
  "UCS",
  "UTF",
  "V",
  "WCAG",
  "WIN",
  "X",
]);

const KEY_UPPER = /(?<![A-Za-z0-9_/.-])([A-Z][A-Z0-9]{1,9})-(\d{1,6})(?![A-Za-z0-9])/g;
const KEY_ANY_CASE = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,6})(?![0-9])/g;

function keysIn(text: string | undefined, re: RegExp): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const match of text.matchAll(re)) {
    const prefix = match[1]!.toUpperCase();
    if (NOT_TICKET_PREFIXES.has(prefix) || /^\d/.test(prefix)) continue;
    // `abc123-4` reads as a hash or version, not a project key.
    if (/\d/.test(prefix) && !/^[A-Z]+\d*$/.test(prefix)) continue;
    out.push(`${prefix}-${Number(match[2])}`);
  }
  return out;
}

/**
 * Ticket keys (`ABC-123`) a PR names, title first, then the head branch (any case:
 * `feature/abc-123-login`), then the description, deduplicated, at most `max`. Keys whose prefix
 * is a standard or an encoding (`CVE-`, `UTF-8`, `ISO-8601`) are left out. With `prefixes`, only
 * keys whose project prefix is in it count.
 */
export function slackReviewTicketKeys(
  pull: { title?: string; headRef?: string; body?: string },
  opts: { max?: number; prefixes?: readonly string[] } = {},
): string[] {
  const max = opts.max ?? SLACK_REVIEW_TICKETS_MAX;
  const allowed = opts.prefixes?.length
    ? new Set(opts.prefixes.map((row) => row.toUpperCase()))
    : undefined;
  const branch = (pull.headRef ?? "").split("/").join(" ");
  const all = [
    ...keysIn(pull.title, KEY_UPPER),
    ...keysIn(branch, KEY_ANY_CASE),
    ...keysIn(pull.body, KEY_UPPER),
  ];
  const out: string[] = [];
  for (const key of all) {
    if (allowed && !allowed.has(key.split("-")[0]!)) continue;
    if (!out.includes(key)) out.push(key);
    if (out.length >= max) break;
  }
  return out;
}

export type SlackReviewTicketSource = "jira" | "linear";

export interface SlackReviewTicket {
  key: string;
  source: SlackReviewTicketSource;
  title: string;
  status?: string;
  type?: string;
  /** Description as plain text. */
  text: string;
}

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Atlassian Document Format to plain text, one line per block. */
export function adfToPlainText(node: unknown): string {
  if (typeof node === "string") return node;
  const value = rec(node);
  if (value.type === "text") return text(value.text) ? String(value.text) : "";
  if (value.type === "hardBreak") return "\n";
  const content = Array.isArray(value.content) ? value.content : [];
  const parts = content.map((child) => adfToPlainText(child));
  const block = [
    "paragraph",
    "heading",
    "listItem",
    "codeBlock",
    "blockquote",
    "rule",
    "tableRow",
  ].includes(String(value.type));
  // Inline content joins as is; blocks inside a container go on their own lines.
  const joined = parts.join(block ? "" : "\n");
  if (value.type === "listItem") return `- ${joined.trim()}`;
  return joined;
}

/**
 * A ticket from `jira_get` / `linear_get` output (the JSON the integrations client returns), or
 * undefined when it isn't one.
 */
export function parseSlackReviewTicket(
  source: SlackReviewTicketSource,
  key: string,
  output: string,
): SlackReviewTicket | undefined {
  let json: Record<string, unknown>;
  try {
    json = rec(JSON.parse(output));
  } catch {
    return undefined;
  }
  if (source === "jira") {
    const fields = rec(json.fields);
    const title = text(fields.summary);
    if (!title) return undefined;
    const description =
      typeof fields.description === "string"
        ? fields.description
        : adfToPlainText(fields.description);
    const status = text(rec(fields.status).name);
    const type = text(rec(fields.issuetype).name);
    return {
      key: text(json.key) || key,
      source,
      title,
      ...(status ? { status } : {}),
      ...(type ? { type } : {}),
      text: description.replace(/\n{3,}/g, "\n\n").trim(),
    };
  }
  const title = text(json.title);
  if (!title) return undefined;
  // The integrations client slims Linear's state to its name.
  const status = text(json.state) || text(rec(json.state).name);
  return {
    key: text(json.identifier) || key,
    source,
    title,
    ...(status ? { status } : {}),
    text: text(json.description),
  };
}

/**
 * The ticket's text for the prompt, cut to `max`: an "Acceptance criteria" section (any heading
 * level or bold label) comes first, since that is what the change is checked against.
 */
export function slackReviewTicketText(body: string, max = SLACK_REVIEW_TICKET_TEXT_MAX): string {
  const trimmed = body.trim();
  const at = trimmed.search(/(^|\n)\W{0,6}acceptance criteria\b/i);
  const ordered =
    at > 0 ? `${trimmed.slice(at).trim()}\n\n${trimmed.slice(0, at).trim()}` : trimmed;
  return ordered.length > max ? `${ordered.slice(0, max).trimEnd()}…` : ordered;
}

/** The "Linked tickets" section, each ticket fenced as untrusted data. Empty with none. */
export function buildSlackReviewTickets(tickets: SlackReviewTicket[]): string {
  if (!tickets.length) return "";
  return [
    "Linked tickets (Jira / Linear) this PR names. Check the change does what they ask, acceptance criteria first; if it clearly misses part of it, raise that as a finding on the closest changed line or in the body. Don't raise work the ticket leaves for later.",
    ...tickets.map((ticket) =>
      wrapUntrusted({
        kind: "issue-text",
        source: `${ticket.source}:${ticket.key}`,
        text: [
          `${ticket.key}: ${ticket.title}`,
          [ticket.type, ticket.status ? `status ${ticket.status}` : ""].filter(Boolean).join(", "),
          slackReviewTicketText(ticket.text),
        ]
          .filter(Boolean)
          .join("\n"),
        maxBytes: SLACK_REVIEW_TICKET_TEXT_MAX + 400,
      }),
    ),
  ].join("\n\n");
}
