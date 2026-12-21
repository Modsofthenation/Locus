import { describe, it, expect } from "vitest";
import type { AgentSession, ChatMessage } from "@locus/shared";
import { artifacts, csvRows, revision, segments, transcript } from "./chatDesk";
const messages: ChatMessage[] = [
  { id: "one", createdAt: "", role: "user", content: "<script>alert(1)</script>" },
  {
    id: "hide",
    createdAt: "",
    role: "assistant",
    content: "private\n```csv\n0\n```",
    hidden: true,
  },
  {
    id: "two",
    createdAt: "",
    role: "assistant",
    content: "`src/test.ts`\n```ts\nconst x = 1;\n```\n```json\n{}\n```",
    thinking: "private",
  },
  { id: "three", createdAt: "", role: "user", content: "next" },
  { id: "four", createdAt: "", role: "assistant", content: "done" },
];
describe("chat workspace", () => {
  it("links each answer to the prompt that should be forked before", () => {
    expect(revision(messages, "two")?.prompt.id).toBe("one");
    expect(revision(messages, "three")?.before).toBe("two");
    expect(revision(messages, "four")?.prompt.id).toBe("three");
    expect(revision(messages, "hide")).toBeUndefined();
  });
  it("extracts complete visible blocks with stable ids and filenames", () => {
    const items = artifacts([
      ...messages,
      { ...messages[3]!, role: "assistant", content: "```ts\npartial" },
    ]);
    expect(items.map((a) => a.id)).toEqual(["two-0", "two-1"]);
    expect(items[0]?.name).toBe("src/test.ts");
    expect(items[1]?.source).toBe("{}\n");
  });
  it("handles quoted commas, escapes and multiline CSV records", () => {
    expect(csvRows('x,y\r\n"one,two","line\n""three"""\n')).toEqual([
      ["x", "y"],
      ["one,two", 'line\n"three"'],
    ]);
  });
  it("keeps hidden messages and model metadata out of downloads", () => {
    const s = { title: "<img>", messages } as AgentSession;
    for (const format of ["md", "html", "json"])
      expect(transcript(s, format)).not.toContain("private");
    expect(transcript(s, "html")).not.toMatch(/<script>|<img>/);
    expect(JSON.parse(transcript(s, "json")).messages).toHaveLength(4);
  });
  it("only includes visible landmarks", () => {
    expect(segments(messages, ["hide", "two"]).map((e) => e.type)).toEqual([
      "Prompt",
      "Bookmark",
      "Prompt",
    ]);
  });
});
