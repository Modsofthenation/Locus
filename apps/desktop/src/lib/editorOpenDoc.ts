import {
  isWorkspaceBinaryPreviewPath,
  isWorkspaceImagePath,
  isWorkspaceMarkdownPath,
  isWorkspaceSvgPath,
} from "@locus/shared";
import { pruneHotWorkspaceDocs } from "./workspaceTree";

export type OpenDoc = {
  path: string;
  content: string;
  original: string;
  baseline?: string;
  kind?: "text" | "image" | "pdf";
  htmlView?: "source" | "browser";
  cold?: boolean;
};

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
  draft?: string;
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
  const content =
    !input.reload && typeof input.draft === "string" && input.draft !== input.file.content
      ? input.draft
      : input.file.content;
  return {
    path: input.file.path,
    content,
    original: input.file.content,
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

export function markDocsSaved(docs: OpenDoc[], paths: Iterable<string>): OpenDoc[] {
  const set = new Set(paths);
  return docs.map((doc) => (set.has(doc.path) ? { ...doc, original: doc.content } : doc));
}
