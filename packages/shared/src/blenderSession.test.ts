import { describe, expect, it } from "vitest";
import { assetMentionItems, blenderPackDir, resolveAssetMention } from "./models/assetPack.js";
import { isBlenderProjectSession, isAssetSession } from "./models/session.js";
import { TOOL_SCHEMAS, toolNeedsApproval, toolsForRuntime } from "./models/tools.js";

describe("Native Blender Asset Builder integration", () => {
  it("routes local Host Blender coding sessions to Assets", () => {
    const session = {
      kind: undefined,
      runtime: "host",
      playbook: "LOCUS_BLENDER_WORKFLOW",
    } as const;
    expect(isBlenderProjectSession(session)).toBe(true);
    expect(isAssetSession(session)).toBe(false);
    expect(isBlenderProjectSession({ ...session, runtime: "docker" })).toBe(false);
    expect(isBlenderProjectSession({ ...session, playbook: "ordinary agent" })).toBe(false);
  });
  it("exposes Blender tools only on the Host runtime", () => {
    const host = toolsForRuntime("ubuntu", "host").map((tool) => tool.name);
    const docker = toolsForRuntime("ubuntu", "docker").map((tool) => tool.name);
    expect(host).toContain("blender_editor");
    expect(host).toContain("blender_result");
    expect(docker).not.toContain("blender_editor");
    expect(docker).not.toContain("blender_result");
  });
  it("lets agents request a script but always asks the operator", () => {
    expect(TOOL_SCHEMAS.blender_editor.required).toEqual(["action", "file"]);
    const action = TOOL_SCHEMAS.blender_editor.properties.action;
    expect(action).toBeDefined();
    expect(action!.enum).toContain("render");
    expect(action!.enum).toContain("script");
    const script = { action: "script", file: "a.blend", script: "edit.py" };
    expect(toolNeedsApproval("blender_editor", undefined, script)).toBe(true);
    // Nothing the operator allowed earlier covers a new script.
    expect(
      toolNeedsApproval("blender_editor", { autoAllow: ["blender_editor", "install"] }, script),
    ).toBe(true);
    expect(toolNeedsApproval("blender_editor", undefined, { action: "render" })).toBe(false);
    expect(TOOL_SCHEMAS.blender_result.properties).toHaveProperty("waitMs");
  });
  it("links a Blender session once it has a GLB pack", () => {
    const blender = {
      id: "b1",
      title: "Lantern",
      runtime: "host" as const,
      playbook: "LOCUS_BLENDER_WORKFLOW",
    };
    const game = { id: "g1", kind: "game" as const };
    expect(assetMentionItems({ session: game, sessions: [blender] })).toEqual([]);
    const assetPack = {
      slug: "lantern",
      kind: "mesh" as const,
      title: "Lantern",
      updatedAt: "2026-11-15T00:00:00Z",
      files: ["model.glb", "preview.png"],
      source: "blender" as const,
    };
    const [item] = assetMentionItems({ session: game, sessions: [{ ...blender, assetPack }] });
    expect(item).toMatchObject({ label: "@asset:lantern", kind: "mesh" });
    expect(item?.previewUrl).toMatch(/\/api\/sessions\/b1\/blender\/preview\?t=/);
    expect(resolveAssetMention("lantern", [{ ...blender, assetPack }])?.id).toBe("b1");
    expect(blenderPackDir("../b1")).toBe(".locus-blender/packs/b1");
  });
});
