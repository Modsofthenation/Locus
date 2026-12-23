import { describe, expect, it } from "vitest";
import {
  applyOpenBuffer,
  defaultsToPreview,
  dirtyTextDocs,
  fromDiskText,
  markDocSaved,
  previewHtmlView,
  stubOpenDoc,
  syncDocWithDisk,
  toDiskText,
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
      applyOpenBuffer({
        file,
        draft: { content: "dirty" },
        reload: false,
        currentHtmlView: "source",
      }).content,
    ).toBe("dirty");
    expect(applyOpenBuffer({ file, draft: { content: "dirty" }, reload: true }).content).toBe(
      "new",
    );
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
      draft: { content: "dirty" },
      reload: false,
    });
    const docs = upsertOpenDoc(first, hot, "a.ts");
    expect(dirtyTextDocs(docs).map((doc) => doc.path)).toEqual(["a.ts"]);
    expect(dirtyTextDocs(docs.map((doc) => markDocSaved(doc, "dirty")))).toEqual([]);
  });
});

describe("buffers and the file on disk", () => {
  const open = (content: string) =>
    applyOpenBuffer({ file: { path: "a.ts", content }, reload: true });

  it("edits with LF and writes back the line endings the file came with", () => {
    const doc = open("a\r\nb\r\n");
    expect(doc.content).toBe("a\nb\n");
    expect(toDiskText(doc, "a\nc\n")).toBe("a\r\nc\r\n");
    expect(toDiskText(open("a\nb\n"), "a\nc\n")).toBe("a\nc\n");
  });

  it("keeps text typed after a save started as unsaved", () => {
    const doc = { ...open("a"), content: "abc" };
    const saved = markDocSaved(doc, "ab");
    expect(saved.content).toBe("abc");
    expect(dirtyTextDocs([saved])).toHaveLength(1);
    expect(saved.diskTag).toBe(fromDiskText("ab").diskTag);
  });

  it("reloads a clean buffer and flags one with unsaved edits", () => {
    const doc = open("one");
    expect(syncDocWithDisk(doc, "two")).toMatchObject({ content: "two", original: "two" });
    const dirty = { ...doc, content: "mine" };
    expect(syncDocWithDisk(dirty, "two")).toMatchObject({
      content: "mine",
      conflict: { disk: "two" },
    });
    expect(syncDocWithDisk(dirty, null).conflict).toEqual({ disk: null });
    expect(syncDocWithDisk(dirty, "one").conflict).toBeUndefined();
    expect(syncDocWithDisk(dirty, "mine")).toMatchObject({ original: "mine", conflict: undefined });
  });

  it("flags a restored draft whose file changed since", () => {
    const base = fromDiskText("old").diskTag;
    const doc = applyOpenBuffer({
      file: { path: "a.ts", content: "new" },
      draft: { content: "mine", base },
      reload: false,
    });
    expect(doc).toMatchObject({ content: "mine", conflict: { disk: "new" } });
  });
});
