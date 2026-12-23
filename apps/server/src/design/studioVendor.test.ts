import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  readGameVendorFiles,
  readStudioHelpers,
  readThreeVendor,
  THREE_ADDONS,
} from "./studioVendor.js";

describe("studio vendor files", () => {
  it("lands a complete module graph a page can load without an import map", async () => {
    const files: Record<string, string> = {
      ...(await readThreeVendor()),
      ...(await readStudioHelpers()),
      "vendor/asset-build.js": "",
    };
    for (const [name, source] of Object.entries(files)) {
      expect(Buffer.byteLength(source)).toBeLessThan(1_500_000);
      const imports = [
        ...source.matchAll(/^(?:import|export|\})[^;'"]*?from\s*['"]([^'"]+)['"]/gm),
      ];
      for (const [, target] of imports) {
        expect(target).toMatch(/^\.\.?\//);
        expect(files).toHaveProperty([posix.join(posix.dirname(name), target!)]);
      }
    }
    expect(files["vendor/three.core.js"]).toContain("@license");
  });

  it("gives the Games Three.js kit the same files", async () => {
    const files = await readGameVendorFiles("three");
    expect(files).toHaveProperty(["vendor/three.core.js"]);
    expect(files).toHaveProperty(["vendor/jsm/loaders/GLTFLoader.js"]);
  });

  it("bundles the same addons for the desktop app", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
    const script = readFileSync(join(root, "apps/desktop/scripts/bundle-server.mjs"), "utf8");
    const list = script.match(/STUDIO_ADDONS = \[([\s\S]*?)\]/)?.[1] ?? "";
    expect([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual(THREE_ADDONS);
  });
});
