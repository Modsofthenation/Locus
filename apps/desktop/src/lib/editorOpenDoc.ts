import {
  contentTag,
  isWorkspaceBinaryPreviewPath,
  isWorkspaceImagePath,
  isWorkspaceMarkdownPath,
  isWorkspaceSvgPath,
} from "@locus/shared";
import type { EditorDraft } from "./editorDrafts";
import { pruneHotWorkspaceDocs } from "./workspaceTree";

export type OpenDoc = {
  path: string;
  content: string;
  original: string;
  baseline?: string;
  kind?: "text" | "image" | "pdf";
  htmlView?: "source" | "browser";
  cold?: boolean;
  /** Line ending to write back. `content` and `original` always use LF. */
  eol?: "\r\n";
  /** `contentTag` of the exact text this buffer started from. The server checks it on save. */
  diskTag?: string;
  /** The file changed under unsaved edits. `disk` is its text now, or null if it was deleted. */
  conflict?: { disk: string | null };
};

export function toLf(text: string): string {
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
}

/** Text as it should be written, with the line endings the file came with. */
export function toDiskText(doc: Pick<OpenDoc, "eol">, text: string): string {
  return doc.eol ? text.replace(/\n/g, doc.eol) : text;
}

/** Buffer fields for text just read from disk. */
export function fromDiskText(raw: string): Pick<OpenDoc, "original" | "eol" | "diskTag"> {
  const crlf = raw.split("\r\n").length - 1;
  const lines = raw.split("\n").length - 1;
  return {
    original: toLf(raw),
    eol: crlf > 0 && crlf * 2 >= lines ? "\r\n" : undefined,
    diskTag: contentTag(raw),
  };
}

/**
 * Bring an open buffer up to date with the file. A clean buffer takes the new text; one with
 * unsaved edits keeps them and is flagged, unless both sides ended up the same.
 */
export function syncDocWithDisk(doc: OpenDoc, raw: string | null): OpenDoc {
  const dirty = doc.content !== doc.original;
  if (raw === null) return dirty ? { ...doc, conflict: { disk: null } } : doc;
  const disk = fromDiskText(raw);
  if (disk.diskTag === doc.diskTag) return doc.conflict ? { ...doc, conflict: undefined } : doc;
  if (!dirty || disk.original === doc.content) {
    return { ...doc, ...disk, content: disk.original, conflict: undefined };
  }
  return { ...doc, conflict: { disk: disk.original } };
}

export function defaultsToPreview(path: string): boolean {
  return isWorkspaceMarkdownPath(path) || isWorkspaceSvgPath(path);
}

export function stubOpenDoc(path: string): OpenDoc {
  if (isWorkspaceBinaryPreviewPath(path)) {
    return {
      path,
      content: "",
      original: "",
      kind: isWorkspaceImagePath(path) ? "image" : "pdf",
    };
  }
  return {
    path,
    content: "",
    original: "",
    kind: "text",
    cold: true,
    htmlView: defaultsToPreview(path) ? "browser" : undefined,
  };
}

export function previewHtmlView(
  path: string,
  line?: number,
  current?: OpenDoc["htmlView"],
): OpenDoc["htmlView"] {
  if (!defaultsToPreview(path)) return current;
  if (line != null && line >= 1) return "source";
  return current ?? "browser";
}

export function upsertOpenDoc(
  current: OpenDoc[],
  next: OpenDoc,
  activePath: string,
  keepPath?: string,
): OpenDoc[] {
  const idx = current.findIndex((doc) => doc.path === next.path);
  const docs =
    idx < 0
      ? [...current, next]
      : current.map((doc, i) =>
          i === idx ? { ...next, htmlView: next.htmlView ?? doc.htmlView } : doc,
        );
  return pruneHotWorkspaceDocs(docs, activePath, keepPath);
}

/** Cold → hot text buffer: draft overlay, baseline from a clean add, preview vs source. */
export function applyOpenBuffer(input: {
  file: { path: string; content: string; baseline?: string };
  draft?: EditorDraft;
  reload: boolean;
  line?: number;
  change?: { deletions: number } | null;
  currentHtmlView?: OpenDoc["htmlView"];
}): OpenDoc {
  const baseline =
    input.file.baseline !== undefined
      ? input.file.baseline
      : input.change && input.change.deletions === 0
        ? ""
        : undefined;
  const disk = fromDiskText(input.file.content);
  const draft =
    !input.reload && input.draft && toLf(input.draft.content) !== disk.original
      ? input.draft
      : undefined;
  const stale = Boolean(draft?.base && draft.base !== disk.diskTag);
  return {
    path: input.file.path,
    ...disk,
    content: draft ? toLf(draft.content) : disk.original,
    diskTag: stale ? draft?.base : disk.diskTag,
    conflict: stale ? { disk: disk.original } : undefined,
    baseline,
    kind: "text",
    htmlView: previewHtmlView(input.file.path, input.line, input.currentHtmlView),
  };
}

export function dirtyTextDocs(docs: OpenDoc[]): OpenDoc[] {
  return docs.filter(
    (doc) => doc.kind !== "image" && doc.kind !== "pdf" && doc.content !== doc.original,
  );
}

/** `text` reached the disk. Anything typed since then stays unsaved. */
export function markDocSaved(doc: OpenDoc, text: string): OpenDoc {
  return {
    ...doc,
    original: text,
    diskTag: contentTag(toDiskText(doc, text)),
    conflict: undefined,
  };
}
