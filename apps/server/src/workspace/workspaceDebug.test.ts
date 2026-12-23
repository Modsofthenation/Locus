import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  debugCommand,
  debugEvaluate,
  debugVariables,
  debugState,
  setDebugBreakpoints,
  startWorkspaceDebug,
  toggleDebugBreakpoint,
  stopWorkspaceDebug,
} from "./workspaceDebug.js";

describe("workspace debug", () => {
  it("toggles breakpoints without launching a process", async () => {
    const id = "dbg-1";
    await stopWorkspaceDebug(id);
    expect(debugState(id).breakpoints).toEqual([]);
    expect(toggleDebugBreakpoint(id, "src/app.ts", 12).breakpoints).toEqual([
      { path: "src/app.ts", line: 12 },
    ]);
    expect(toggleDebugBreakpoint(id, "src/app.ts", 12).breakpoints).toEqual([]);
    expect(
      setDebugBreakpoints(id, [
        { path: "src/app.ts", line: 3 },
        { path: "src/app.ts", line: 3 },
        { path: "../secret", line: 1 },
      ]).breakpoints,
    ).toEqual([{ path: "src/app.ts", line: 3 }]);
    await stopWorkspaceDebug(id);
  });

  it("attempts Python DAP launch and reports missing debugpy clearly", async () => {
    const id = "dbg-py";
    await stopWorkspaceDebug(id);
    const state = await startWorkspaceDebug({
      sessionId: id,
      root: "/tmp",
      program: "app.py",
    });
    expect(state.status).toBe("error");
    expect(state.error).toMatch(/debugpy|Python|DAP|exited|ENOENT|not found/i);
    expect(state.error).not.toMatch(/only available for Node/);
    await stopWorkspaceDebug(id);
  });

  it("pauses Node, expands values, evaluates, takes a new breakpoint, and ends", async () => {
    const id = "dbg-node";
    const root = await mkdtemp(join(tmpdir(), "locus-dbg-"));
    try {
      await writeFile(
        join(root, "app.mjs"),
        "const user = { name: 'Ada', tags: ['a'] };\nlet n = 1;\nn += 1;\nn += 2;\nn += 3;\n",
      );
      setDebugBreakpoints(id, [{ path: "app.mjs", line: 3 }]);
      await startWorkspaceDebug({ sessionId: id, root, program: "app.mjs" });
      const pausedAt = (line: number) =>
        vi.waitFor(
          () => {
            const now = debugState(id);
            expect(now.status).toBe("paused");
            expect(now.stack[0]?.line).toBe(line);
            expect(now.stack[0]?.path).toBe("app.mjs");
            return now;
          },
          { timeout: 8_000 },
        );
      // Node stops on entry, sometimes just after the launch returns.
      await vi.waitFor(() => expect(debugState(id).status).toBe("paused"), { timeout: 8_000 });
      if (debugState(id).stack[0]?.line !== 3) await debugCommand(id, "continue");
      const state = await pausedAt(3);
      const user = state.variables.find((row) => row.name === "user");
      expect(user?.ref).toBeTruthy();
      expect(await debugVariables(id, user!.ref!)).toContainEqual({ name: "name", value: '"Ada"' });
      expect(await debugEvaluate(id, "n + 1")).toEqual({ value: "2" });
      expect((await debugEvaluate(id, "nope")).error).toMatch(/nope is not defined/);

      toggleDebugBreakpoint(id, "app.mjs", 5);
      await debugCommand(id, "continue");
      await pausedAt(5);
      await debugCommand(id, "continue");
      await vi.waitFor(() => expect(debugState(id).status).toBe("stopped"), { timeout: 8_000 });
    } finally {
      await stopWorkspaceDebug(id);
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("reports why a program failed", async () => {
    const id = "dbg-fail";
    const root = await mkdtemp(join(tmpdir(), "locus-dbg-"));
    try {
      await writeFile(join(root, "app.mjs"), "throw new Error('no config');\n");
      await startWorkspaceDebug({ sessionId: id, root, program: "app.mjs" });
      // Node stops on entry, sometimes just after the launch returns.
      await vi.waitFor(() => expect(debugState(id).status).toBe("paused"), { timeout: 8_000 });
      await debugCommand(id, "continue");
      await vi.waitFor(() => expect(debugState(id).status).toBe("error"), { timeout: 8_000 });
      expect(debugState(id).error).toMatch(/exited with code 1[\s\S]*no config/);
    } finally {
      await stopWorkspaceDebug(id);
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
