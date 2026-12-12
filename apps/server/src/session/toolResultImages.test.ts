import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { storeToolResultImages } from "./cursorTurns.js";
import { screenshotDest } from "../media/screenshots.js";

const PNG = `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk${"A".repeat(80)}`;

describe("storeToolResultImages", () => {
  it("writes CLI tool result images as session screenshots and strips the base64", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-toolimg-"));
    const result = JSON.stringify([
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
    ]);
    const out = await storeToolResultImages(dir, "sess-1", "toolu_01/x", result);
    expect(out.images).toEqual([{ name: "tool-toolu_01_x-0.png", mime: "image/png" }]);
    expect(out.text).not.toContain(PNG);
    const bytes = await readFile(screenshotDest(dir, "sess-1", "tool-toolu_01_x-0.png"));
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  });

  it("passes text without images through", async () => {
    const out = await storeToolResultImages("/nonexistent", "sess-1", "t1", "ok");
    expect(out).toEqual({ text: "ok", images: [] });
  });
});
