import { describe, expect, it } from "vitest";
import { agentChangeStops, agentLines, nextAgentChange, noteAgentEdit } from "./editorAgentEdits";

describe("agent edits", () => {
  it("marks the agent's lines but not ones the user changed afterwards", () => {
    const edit = { before: "a\nb\n", after: "a\nx\ny\nb\n" };
    expect(agentLines(edit, edit.after)).toEqual([2, 3]);
    expect(agentLines(edit, "a\nx\nmine\nb\n")).toEqual([2]);
  });

  it("walks every change across files and wraps", () => {
    const edits = {
      "b.ts": { before: "1\n", after: "2\n" },
      "a.ts": { before: "1\n2\n3\n", after: "0\n2\n4\n" },
    };
    const stops = agentChangeStops(edits, () => undefined);
    expect(stops).toEqual([
      { path: "a.ts", line: 1 },
      { path: "a.ts", line: 3 },
      { path: "b.ts", line: 1 },
    ]);
    expect(nextAgentChange(stops, { path: "a.ts", line: 1 }, 1)).toEqual(stops[1]);
    expect(nextAgentChange(stops, { path: "a.ts", line: 3 }, 1)).toEqual(stops[2]);
    expect(nextAgentChange(stops, { path: "b.ts", line: 1 }, 1)).toEqual(stops[0]);
    expect(nextAgentChange(stops, { path: "a.ts", line: 1 }, -1)).toEqual(stops[2]);
  });

  it("keeps the first before text, and forgets a file the agent put back", () => {
    const first = noteAgentEdit({}, "a.ts", { before: "1", after: "2" });
    const second = noteAgentEdit(first, "a.ts", { before: "2", after: "3" });
    expect(second["a.ts"]).toEqual({ before: "1", after: "3" });
    expect(noteAgentEdit(second, "a.ts", { before: "3", after: "1" })).toEqual({});
  });
});
