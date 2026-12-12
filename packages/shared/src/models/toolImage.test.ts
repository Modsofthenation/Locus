import { describe, expect, it } from "vitest";
import { extractToolResultImages, sniffImageBase64 } from "./toolImage.js";

const PNG = `iVBORw0KGgoAAAANSUhEUgAABXgAAAL5CAIAAACFItuTAAAAAElEQVR4nOy9Z3td${"A".repeat(200)}`;

describe("extractToolResultImages", () => {
  it("pulls a Claude Code image block out of a stringified tool result", () => {
    const text = JSON.stringify([
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
    ]);
    const out = extractToolResultImages(text);
    expect(out.images).toEqual([{ base64: PNG, mime: "image/png" }]);
    expect(out.text).not.toContain(PNG);
    expect(out.text).toContain("image/png");
    expect(out.text).toContain("shown in chat");
  });

  it("handles a text header followed by a flat image object", () => {
    const text = `Image: /tmp/db.png\nFormat: png\nMediaType: image/png\n{"type":"image","data":"${PNG}"}`;
    const out = extractToolResultImages(text);
    expect(out.images).toHaveLength(1);
    expect(out.text.startsWith("Image: /tmp/db.png")).toBe(true);
  });

  it("unescapes JSON-escaped slashes", () => {
    const jpeg = `/9j/${"Ab/c".repeat(30)}`;
    const out = extractToolResultImages(`{"type":"image","data":"${jpeg.replace(/\//g, "\\/")}"}`);
    expect(out.images).toEqual([{ base64: jpeg, mime: "image/jpeg" }]);
  });

  it("leaves non-image text and base64 alone", () => {
    const text = `{"type":"image","data":"${"QUFB".repeat(40)}"}`;
    expect(extractToolResultImages(text)).toEqual({ text, images: [] });
    expect(extractToolResultImages("plain output").images).toEqual([]);
  });

  it("sniffs common formats", () => {
    expect(sniffImageBase64("R0lGODlh")).toBe("image/gif");
    expect(sniffImageBase64("UklGRiQ")).toBe("image/webp");
    expect(sniffImageBase64("SGVsbG8")).toBeUndefined();
  });
});
