import { expect, it } from "vitest";
import {
  sessionOffersBrain,
  sessionOffersRemember,
  type AgentSession,
  type ChatMessage,
} from "@locus/shared";
import {
  suggestions,
  latestCommands,
  notesFor,
  classifyPaste,
  plainText,
  groupsFor,
} from "./chatTools";
import { segments } from "./chatDesk";
import { assignByRole, validateAssignment, type Board, type Work } from "./chatPlan";
import { deliverChat, retryFor } from "./chatDelivery";
const agents = ["Developer", "Review"].map(
  (title, i) =>
    ({
      title,
      id: String(i),
      runtime: "host",
      status: "idle",
      messages: [],
    }) as unknown as AgentSession,
);
it("checks prerequisites, concurrent assignments, shared paths and spend before dispatch", () => {
  const first: Work = {
    id: "a",
    state: "Assigned",
    owner: "0",
    paths: "src/auth",
    title: "Implement",
    limit: 3,
    report: "",
    depends: [],
  };
  const next: Work = {
    ...first,
    id: "b",
    state: "Ready",
    owner: assignByRole("Review changes", agents),
    paths: "./src/auth/test.ts",
    depends: ["a"],
  };
  const board: Board = { tasks: [first, next], budget: 5, parallel: 1 };
  expect(next.owner).toBe("1");
  expect(validateAssignment(next, board, agents)).toMatch(/prerequisite/);
  next.depends = [];
  expect(validateAssignment(next, board, agents)).toMatch(/Concurrency/);
  board.parallel = 2;
  expect(validateAssignment(next, board, agents)).toMatch(/allocation/);
  next.limit = 2;
  expect(validateAssignment(next, board, agents)).toMatch(/Overlapping/);
  first.state = "Verified";
  next.depends = ["a"];
  expect(validateAssignment(next, board, agents)).toBe("");
});
it("disables memory tools and note suggestions in temporary chats", () => {
  const session = { ...agents[0]!, chatLibrary: { temporary: true } };
  expect(sessionOffersBrain(session)).toBe(false);
  expect(sessionOffersRemember(session)).toBe(false);
  expect(notesFor(session)).toEqual([]);
});
it("classifies pasted text and exports plain text", () => {
  expect(classifyPaste('[{"a":2}]')).toBe("JSON");
  expect(classifyPaste("Error: broken")).toBe("Error");
  expect(plainText("# **Title**\n[Link](https://example.org)")).toBe("Title\nLink");
});
it("indexes 10,000 messages and omits hidden prompts from suggestions", () => {
  const messages = Array.from(
    { length: 10000 },
    (_, i) =>
      ({
        id: String(i),
        role: i % 2 ? "user" : "assistant",
        content: "Test " + i,
        createdAt: "2026-01-01",
        hidden: i === 9999,
      }) as ChatMessage,
  );
  const session = { ...agents[0]!, messages };
  const start = performance.now();
  expect(segments(messages, [])).toHaveLength(4999);
  expect(suggestions(session, "test")).toEqual(["Test 9997", "Test 9995", "Test 9993"]);
  expect(latestCommands(messages)).toBe("");
  expect(groupsFor(session, ["0"])).toEqual(["Unread"]);
  console.info("10k chat navigation and suggestions (ms)", performance.now() - start);
});
it("only reuses a failed delivery key for the same restored request", async () => {
  const error = new Error("lost response");
  let sent = "";
  await expect(
    deliverChat("one", "hello", async (key) => {
      sent = key;
      throw error;
    }),
  ).rejects.toBe(error);
  const retry = retryFor(error);
  const echo = async (key: string) => key;
  expect(await deliverChat("one", "hello", echo, retry)).toBe(sent);
  expect(await deliverChat("two", "hello", echo, retry)).not.toBe(sent);
  expect(await deliverChat("one", "edited", echo, retry)).not.toBe(sent);
  expect(await deliverChat("one", "hello", echo)).not.toBe(sent);
});
