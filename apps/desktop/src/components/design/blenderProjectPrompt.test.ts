import { ASSET_BUILD_DEFAULTS } from "@locus/shared";
import { describe, expect, it } from "vitest";
import { blenderProjectPrompt } from "./blenderProjectPrompt";

describe("Blender project instructions", () => {
  it("uses Blender rather than a browser canvas", () => {
    const text = blenderProjectPrompt({
      action: "create",
      request: "Make a chair",
      projectPath: "/tmp/assets",
    });
    expect(text).toContain("LOCUS_BLENDER_WORKFLOW");
    expect(text).toContain("Make a chair");
    expect(text).toContain("action=create");
    expect(text).toContain("/tmp/assets");
  });
  it("passes the saved look and the build settings Blender can honor", () => {
    const text = blenderProjectPrompt({
      action: "create",
      request: "Lantern",
      style: { name: "Woodcut", summary: "Chunky", guidelines: "Bevel every edge" },
      build: { ...ASSET_BUILD_DEFAULTS, polyBudget: "2k", resolution: "2x", printable: true },
    });
    expect(text).toContain("Bevel every edge");
    expect(text).toContain("About 2,000 triangles");
    expect(text).toContain("2048px");
    expect(text).toContain("watertight");
    expect(text).toContain("action=script");
    expect(blenderProjectPrompt({ action: "create", request: "Lantern" })).not.toContain(
      "Operator build settings",
    );
  });
  it("preserves existing scene data on edit", () => {
    expect(blenderProjectPrompt({ action: "edit", request: "Fix UVs" })).toContain(
      "Preserve existing objects",
    );
  });
});
