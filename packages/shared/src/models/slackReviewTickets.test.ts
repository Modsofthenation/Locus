import { describe, expect, it } from "vitest";
import {
  adfToPlainText,
  buildSlackReviewTickets,
  parseSlackReviewTicket,
  slackReviewTicketKeys,
  slackReviewTicketText,
} from "./slackReviewTickets.js";
import { buildSlackReviewUserMessage } from "./slackReviewPrompt.js";

describe("slackReviewTicketKeys", () => {
  it("reads keys from the title, the branch and the description, in that order", () => {
    expect(
      slackReviewTicketKeys({
        title: "PAY-12: refund flow",
        headRef: "feature/web-88-login",
        body: "Also touches OPS-4",
      }),
    ).toEqual(["PAY-12", "WEB-88"]);
    expect(
      slackReviewTicketKeys({ title: "PAY-12", headRef: "web-88", body: "OPS-4" }, { max: 5 }),
    ).toEqual(["PAY-12", "WEB-88", "OPS-4"]);
  });

  it("leaves out standards, encodings and hashes", () => {
    expect(
      slackReviewTicketKeys({
        title: "Fix CVE-2024-1234 and UTF-8 parsing",
        body: "Dates in ISO-8601, SHA-256 digests, RFC-7231, GHSA-1234, X-1",
      }),
    ).toEqual([]);
  });

  it("needs an upper-case key outside the branch, and dedupes", () => {
    expect(
      slackReviewTicketKeys({ title: "abc-123 is lower case", body: "ABC-123 ABC-123" }),
    ).toEqual(["ABC-123"]);
  });

  it("keeps only allowed prefixes when given", () => {
    expect(slackReviewTicketKeys({ title: "PAY-1 FOO-2" }, { prefixes: ["foo"] })).toEqual([
      "FOO-2",
    ]);
  });

  it("ignores keys inside paths and versions", () => {
    expect(slackReviewTicketKeys({ body: "see docs/ABC-1.md and v1.ABC-2" })).toEqual([]);
  });
});

describe("parseSlackReviewTicket", () => {
  it("reads a Jira issue with an ADF description", () => {
    const output = JSON.stringify({
      key: "PAY-12",
      fields: {
        summary: "Refund partial orders",
        status: { name: "In Progress" },
        issuetype: { name: "Story" },
        description: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Customers want refunds." }] },
            {
              type: "heading",
              content: [{ type: "text", text: "Acceptance criteria" }],
            },
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [
                    { type: "paragraph", content: [{ type: "text", text: "Refund one line" }] },
                  ],
                },
              ],
            },
          ],
        },
      },
    });
    const ticket = parseSlackReviewTicket("jira", "PAY-12", output);
    expect(ticket).toMatchObject({
      key: "PAY-12",
      source: "jira",
      title: "Refund partial orders",
      status: "In Progress",
      type: "Story",
    });
    expect(ticket?.text).toContain("Customers want refunds.");
    expect(ticket?.text).toContain("- Refund one line");
  });

  it("reads a Linear issue as the integrations client slims it", () => {
    const output = JSON.stringify({
      identifier: "WEB-88",
      title: "Login page",
      state: "Todo",
      description: "Make login work",
    });
    expect(parseSlackReviewTicket("linear", "WEB-88", output)).toEqual({
      key: "WEB-88",
      source: "linear",
      title: "Login page",
      status: "Todo",
      text: "Make login work",
    });
  });

  it("is undefined for anything else", () => {
    expect(parseSlackReviewTicket("jira", "A-1", "not json")).toBeUndefined();
    expect(parseSlackReviewTicket("jira", "A-1", "{}")).toBeUndefined();
    expect(parseSlackReviewTicket("linear", "A-1", "{}")).toBeUndefined();
  });
});

describe("ticket text", () => {
  it("puts acceptance criteria first and cuts the rest", () => {
    const body = `${"Background. ".repeat(10)}\n## Acceptance criteria\n- one\n- two`;
    const text = slackReviewTicketText(body, 60);
    expect(text.startsWith("## Acceptance criteria")).toBe(true);
    expect(text.length).toBeLessThanOrEqual(61);
  });

  it("joins ADF text inline and blocks on lines", () => {
    expect(
      adfToPlainText({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "a " },
              { type: "text", text: "b" },
            ],
          },
          { type: "paragraph", content: [{ type: "text", text: "c" }] },
        ],
      }),
    ).toBe("a b\nc");
  });

  it("fences each ticket in the section, and the user message carries it", () => {
    const section = buildSlackReviewTickets([
      { key: "PAY-12", source: "jira", title: "Refunds", status: "Done", text: "Do refunds" },
    ]);
    expect(section).toContain("Linked tickets");
    expect(section).toContain('source="jira_PAY-12"');
    expect(section).toContain("PAY-12: Refunds");
    expect(buildSlackReviewTickets([])).toBe("");
    const user = buildSlackReviewUserMessage(
      { owner: "a", repo: "b", number: 1, title: "t", baseRef: "main", headRef: "x" },
      { text: "", reviewed: [], truncated: [], omitted: [], ignored: [], commentable: new Map() },
      { tickets: section },
    );
    expect(user).toContain("PAY-12: Refunds");
  });
});
