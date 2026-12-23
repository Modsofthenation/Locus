import { useMemo, useRef, useState } from "react";
import { CANVAS_PREVIEW_SANDBOX, isWorkspaceHtmlPath, isWorkspaceSvgPath } from "@locus/shared";
import { api } from "@/lib/api";
import { canvasFrameSrc, useCanvasFrameHtml } from "@/lib/canvasFrame";
import { handleCodeBlock } from "@/lib/codeBlockActions";
import type { OpenDoc } from "@/lib/editorOpenDoc";
import { formatMarkdown } from "@/lib/markdown";

function svgPreviewSrc(markup: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

const MD_IMG_RE = /<img class="md-img" src="([^"]*)" alt="([^"]*)">/g;

/**
 * Markdown preview without remote images: each `![alt](https://…)` becomes its alt text, so
 * README badges read as words instead of broken image boxes until the reader opts in.
 */
export function blockMarkdownImages(html: string): { html: string; blocked: number } {
  let blocked = 0;
  const next = html.replace(MD_IMG_RE, (_m, src: string, alt: string) => {
    blocked += 1;
    return `<span class="md-img-alt" title="${src}">${alt || "image"}</span>`;
  });
  return { html: next, blocked };
}

/** Images, PDFs, and the rendered view of HTML, Markdown and SVG files. */
export function WorkspacePreview({ sessionId, doc }: { sessionId: string; doc: OpenDoc }) {
  const name = doc.path.split("/").pop() ?? doc.path;
  if (doc.kind === "image") {
    return (
      <div className="workspace-image">
        <img alt={name} src={api.workspaceRawUrl(sessionId, doc.path)} />
      </div>
    );
  }
  if (doc.kind === "pdf") {
    return (
      <iframe
        className="workspace-pdf"
        title={name}
        src={api.workspaceRawUrl(sessionId, doc.path)}
      />
    );
  }
  if (isWorkspaceHtmlPath(doc.path)) return <HtmlPreview name={name} content={doc.content} />;
  if (isWorkspaceSvgPath(doc.path)) {
    return (
      <div className="workspace-svg workspace-image">
        <img alt={name} src={svgPreviewSrc(doc.content)} />
      </div>
    );
  }
  return <MarkdownPreview key={doc.path} content={doc.content} />;
}

function HtmlPreview({ name, content }: { name: string; content: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useCanvasFrameHtml(content, frame);
  return (
    <iframe
      ref={frame}
      className="workspace-browser"
      title={name}
      sandbox={CANVAS_PREVIEW_SANDBOX}
      src={canvasFrameSrc()}
      data-srcdoc={content}
    />
  );
}

function MarkdownPreview({ content }: { content: string }) {
  const [images, setImages] = useState(false);
  const preview = useMemo(() => {
    const html = formatMarkdown(content) || " ";
    return images ? { html, blocked: 0 } : blockMarkdownImages(html);
  }, [content, images]);
  return (
    <div className="workspace-markdown-wrap">
      {preview.blocked ? (
        <div className="workspace-md-images" role="status">
          <span>External images blocked ({preview.blocked}) — showing their alt text.</span>
          <button type="button" className="btn small ghost" onClick={() => setImages(true)}>
            Load
          </button>
        </div>
      ) : null}
      <div
        className="workspace-markdown pr-md"
        dangerouslySetInnerHTML={{ __html: preview.html }}
        onClick={(event) => handleCodeBlock(event.target)}
      />
    </div>
  );
}
