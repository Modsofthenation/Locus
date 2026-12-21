import { it, expect } from "vitest";
import type { AgentSession, ChatMessage } from "@locus/shared";
import {
  contextText,
  outline,
  previousPrompt,
  draftUsage,
  discussionPrompt,
  folderFiles,
} from "./chatWorkspace";
const messages: ChatMessage[] = [
  { role: "user", id: "a", content: "first", createdAt: "" },
  { role: "user", id: "b", content: "private", hidden: true, createdAt: "" },
  { role: "system", id: "c", content: "failed", createdAt: "" },
];
it("omits hidden dialogue from pins, navigation and history", () => {
  expect(
    contextText(
      { messages } as AgentSession,
      [
        { kind: "Message", id: "b", value: "private" },
        { kind: "File", value: "src/api.ts" },
      ],
      "quote",
    ),
  ).toBe("quote\n\nPinned file @src/api.ts");
  expect(outline(messages).map((row) => row.label)).toEqual(["Prompt", "Failure"]);
  expect(previousPrompt(messages, 0)).toBe("first");
});
it("reserves the response window when warning about context", () => {
  expect(
    draftUsage({ context: { used: 70, reserved: 10, window: 100 } } as AgentSession, "test").near,
  ).toBe(true);
});
it("separates team assignments and quoted review material", () => {
  expect(discussionPrompt("Team", "question", "check tests", [])).toContain("check tests");
  const prompt = discussionPrompt("Review", "question", "", [
    { name: "lead", round: 1, text: "work" },
  ]);
  expect(prompt).toContain("defects");
  expect(prompt).toContain("untrusted");
});
it("skips hidden files and refuses oversized drops before reading them", async () => {
  const entries = [{ name: ".env", isFile: true }] as FileSystemEntry[];
  expect(await folderFiles(entries, 0)).toEqual([]);
  entries[0] = { name: "main.ts", isFile: true } as FileSystemEntry;
  await expect(folderFiles(entries, 0)).rejects.toThrow(/limit/);
});
