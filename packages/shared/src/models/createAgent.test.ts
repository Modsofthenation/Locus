import { describe, expect, it } from "vitest";
import {
  CREATE_AGENT_TOOL,
  createAgentDepth,
  createAgentTitle,
  parseCreateAgentArgs,
  parseCreateAgentKind,
} from "./createAgent.js";
import { RUNTIME_TOOLS, isRuntimeToolName } from "./workingState.js";

describe("create_agent args", () => {
  it("accepts each kind and common aliases", () => {
    expect(parseCreateAgentKind("design")).toBe("design");
    expect(parseCreateAgentKind("Designer")).toBe("design");
    expect(parseCreateAgentKind("asset")).toBe("assets");
    expect(parseCreateAgentKind("coding")).toBe("agent");
    expect(parseCreateAgentKind("game")).toBe("game");
    expect(parseCreateAgentKind("review")).toBe("review");
    expect(parseCreateAgentKind("board")).toBeUndefined();
    expect(parseCreateAgentKind("project")).toBeUndefined();
  });

  it("requires kind and task, defaults notify on", () => {
    expect(parseCreateAgentArgs({ task: "x" }).ok).toBe(false);
    expect(parseCreateAgentArgs({ kind: "design", task: "  " }).ok).toBe(false);
    const parsed = parseCreateAgentArgs({ kind: "design", task: " Settings page ", model: "" });
    expect(parsed).toEqual({
      ok: true,
      value: {
        kind: "design",
        task: "Settings page",
        title: undefined,
        provider: undefined,
        model: undefined,
        notify: true,
      },
    });
    const quiet = parseCreateAgentArgs({ kind: "game", task: "Snake", notify: false });
    expect(quiet.ok && quiet.value.notify).toBe(false);
  });

  it("titles by kind", () => {
    expect(createAgentTitle("design", "Settings page")).toBe("Design: Settings page");
    expect(createAgentTitle("agent", "Fix the cart")).toBe("Fix the cart");
    expect(createAgentTitle("game", "anything", "Snake")).toBe("Snake");
  });

  it("counts parent links, tolerating cycles", () => {
    const rows = [
      { id: "a" },
      { id: "b", parentSessionId: "a" },
      { id: "c", parentSessionId: "b" },
      { id: "x", parentSessionId: "y" },
      { id: "y", parentSessionId: "x" },
    ];
    expect(createAgentDepth("a", rows)).toBe(0);
    expect(createAgentDepth("b", rows)).toBe(1);
    expect(createAgentDepth("c", rows)).toBe(2);
    expect(createAgentDepth("x", rows)).toBeLessThanOrEqual(2);
  });

  it("is a runtime tool offered beside spawn_agent", () => {
    expect(isRuntimeToolName("create_agent")).toBe(true);
    expect(RUNTIME_TOOLS.map((tool) => tool.name)).toContain(CREATE_AGENT_TOOL.name);
  });
});
