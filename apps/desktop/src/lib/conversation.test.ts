import { describe, it, expect } from "vitest";
import type { AgentSession, ChatMessage } from "@locus/shared";
import { combineAnswers, followups, handover, quoteReply } from "./conversation";

const message = (role: ChatMessage["role"], content: string): ChatMessage => ({
  id: content,
  role,
  content,
  createdAt: "2026-01-01",
});
const agent = (title: string, messages: ChatMessage[]) =>
  ({ title, model: "local", status: "idle", messages }) as AgentSession;

describe("conversation drafts", () => {
  it("quotes every line", () => {
    expect(quoteReply("Dev", "first\n\nlast")).toBe("> Dev wrote\n> first\n> \n> last\n\n");
  });
  it("keeps the goal, recent request and answer without hidden messages or raw logs", () => {
    const draft = handover(
      agent("Project", [
        message("user", "Fix auth"),
        message("tool", "raw log"),
        message("user", "Add tests"),
        message("assistant", "Done"),
        { ...message("assistant", "private"), hidden: true },
      ]),
    );
    expect(draft).toContain("Fix auth");
    expect(draft).toContain("Add tests");
    expect(draft).toContain("Done");
    expect(draft).not.toMatch(/private|raw log/);
  });
  it("attributes completed answers and rejects stale or streaming ones", () => {
    const a = agent("A", [message("assistant", "one")]);
    const b = agent("B", [message("assistant", "two")]);
    expect(combineAnswers([a, b])).toContain("A · local\none\n\nB · local\ntwo");
    expect(() => combineAnswers([a, { ...b, status: "running" }])).toThrow("Wait");
    expect(() =>
      combineAnswers([a, { ...b, messages: [...b.messages, message("user", "next")] }]),
    ).toThrow("Wait");
  });
  it("prioritises failed checks", () => {
    const items = followups({
      assistantId: "a",
      files: [],
      patches: [],
      commands: 1,
      tests: [{ command: "npm test", passed: false }],
    });
    expect(items[0]?.[1]).toContain("npm test");
  });
});
