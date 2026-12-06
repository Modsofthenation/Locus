import { describe, expect, it } from "vitest";
import {
  applyOpenBuffer,
  defaultsToPreview,
  dirtyTextDocs,
  markDocsSaved,
  previewHtmlView,
  stubOpenDoc,
  upsertOpenDoc,
} from "./editorOpenDoc";

describe("stubOpenDoc", () => {
  it("opens markdown in the preview and binaries as image/pdf stubs", () => {
    expect(defaultsToPreview("README.md")).toBe(true);
    expect(stubOpenDoc("README.md")).toMatchObject({
      kind: "text",
      cold: true,
      htmlView: "browser",
    });
    expect(stubOpenDoc("shot.png")).toMatchObject({ kind: "image", content: "" });
    expect(stubOpenDoc("src/app.ts")).toMatchObject({ kind: "text", htmlView: undefined });
  });
});

describe("applyOpenBuffer", () => {
  it("keeps a dirty draft unless this is a reload", () => {
    const file = { path: "src/app.ts", content: "new" };
    expect(
      applyOpenBuffer({ file, draft: "dirty", reload: false, currentHtmlView: "source" }).content,
    ).toBe("dirty");
    expect(applyOpenBuffer({ file, draft: "dirty", reload: true }).content).toBe("new");
  });

  it("switches a markdown preview to source when jumping to a line", () => {
    expect(previewHtmlView("notes.md", 4, "browser")).toBe("source");
    expect(previewHtmlView("notes.md", undefined, undefined)).toBe("browser");
  });

  it("uses an empty baseline for a clean add", () => {
    expect(
      applyOpenBuffer({
        file: { path: "src/new.ts", content: "ok" },
        reload: true,
        change: { deletions: 0 },
      }).baseline,
    ).toBe("");
  });
});

describe("open doc list", () => {
  it("upserts, reports dirty text, and marks saved paths clean", () => {
    const first = upsertOpenDoc([], stubOpenDoc("a.ts"), "a.ts");
    const hot = applyOpenBuffer({
      file: { path: "a.ts", content: "saved" },
      draft: "dirty",
      reload: false,
    });
    const docs = upsertOpenDoc(first, hot, "a.ts");
    expect(dirtyTextDocs(docs).map((doc) => doc.path)).toEqual(["a.ts"]);
    expect(dirtyTextDocs(markDocsSaved(docs, ["a.ts"]))).toEqual([]);
  });
});
