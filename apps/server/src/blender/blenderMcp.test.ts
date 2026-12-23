import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionService } from "../session/sessions.js";
import {
  blenderMcpTools,
  executeBlenderMcp,
  formatBlenderJob,
  isBlenderMcpTool,
} from "./blenderMcp.js";
import { latestBlenderJob } from "./runner.js";

describe("Blender MCP", () => {
  let projectRoot = "";
  beforeAll(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), "locus-blender-mcp-"));
  });
  afterAll(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it("advertises scoped operations and bounded result polling", () => {
    const tools = blenderMcpTools();
    expect(tools.map((tool) => tool.name)).toEqual(["blender_editor", "blender_result"]);
    expect(tools[0]?.inputSchema.required).toEqual(["action", "file"]);
    expect(tools[1]?.inputSchema.properties).toHaveProperty("waitMs");
    expect((tools[0]?.inputSchema.properties.action as { enum: string[] }).enum).toContain(
      "script",
    );
    expect(isBlenderMcpTool("blender_editor")).toBe(true);
    expect(isBlenderMcpTool("blender_result")).toBe(true);
    expect(isBlenderMcpTool("shell")).toBe(false);
  });
  it("rejects sessions that are not local Host Blender work", async () => {
    const sessions = {
      blenderProjectRoot: vi.fn().mockRejectedValue(new Error("Not a Host Blender workflow")),
    } as unknown as SessionService;
    const result = await executeBlenderMcp(sessions, "unrelated", "blender_editor", {
      action: "inspect",
      file: "scene.blend",
    });
    expect(result.ok).toBe(false);
    expect(result.output).toContain("Host Blender workflow");
  });
  it("shows the operator the script and runs nothing when they deny it", async () => {
    await writeFile(join(projectRoot, "edit.py"), "print('hello')\n");
    await writeFile(join(projectRoot, "model.blend"), "blend");
    const finish = vi.fn(async () => undefined);
    const approveBlenderScript = vi.fn(async () => ({
      approved: false,
      reason: "Script denied: too risky",
      finish,
    }));
    const sessions = {
      blenderProjectRoot: async () => projectRoot,
      approveBlenderScript,
    } as unknown as SessionService;
    const result = await executeBlenderMcp(sessions, "test", "blender_editor", {
      action: "script",
      file: "model.blend",
      script: "edit.py",
    });
    expect(approveBlenderScript).toHaveBeenCalledWith(
      "test",
      { file: "model.blend", script: "edit.py", source: "print('hello')\n" },
      undefined,
    );
    expect(result).toEqual({ ok: false, output: "Script denied: too risky" });
    expect(finish).toHaveBeenCalledWith({ ok: false, output: "Script denied: too risky" });
    expect(latestBlenderJob("test")).toBeUndefined();
  });
  it("refuses script paths outside the project before asking", async () => {
    const approveBlenderScript = vi.fn();
    const sessions = {
      blenderProjectRoot: async () => projectRoot,
      approveBlenderScript,
    } as unknown as SessionService;
    for (const script of ["../evil.py", "/tmp/evil.py", "edit.sh", undefined]) {
      const result = await executeBlenderMcp(sessions, "test", "blender_editor", {
        action: "script",
        file: "model.blend",
        script,
      });
      expect(result.ok).toBe(false);
    }
    expect(approveBlenderScript).not.toHaveBeenCalled();
  });
  it("lists fewer objects for a huge scene and stays valid JSON", () => {
    const objects = Array.from({ length: 2000 }, (_, i) => ({ name: `Object ${i}`, type: "MESH" }));
    const text = formatBlenderJob({
      id: "a",
      sessionId: "s",
      action: "inspect",
      status: "succeeded",
      startedAt: "2026-11-15T00:00:00Z",
      data: { objects, triangles: 12 },
    });
    expect(text.length).toBeLessThanOrEqual(40_000);
    const parsed = JSON.parse(text) as { data: { objectsShown: string; triangles: number } };
    expect(parsed.data.objectsShown).toMatch(/ of 2000$/);
    expect(parsed.data.triangles).toBe(12);
  });
  it("rejects unsupported operations before launching", async () => {
    const sessions = {
      blenderProjectRoot: async () => projectRoot,
    } as unknown as SessionService;
    expect(
      (
        await executeBlenderMcp(sessions, "test", "blender_editor", {
          action: "shell",
          file: "scene.blend",
        })
      ).ok,
    ).toBe(false);
  });
});
