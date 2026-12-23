import { forwardRef, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { lineChangeMarksFromText, type LineChangeMark } from "@locus/shared";
import {
  api,
  type WorkspaceBlameLine,
  type WorkspaceDebugState,
  type WorkspaceDiagnostic,
} from "@/lib/api";
import { agentLines, type AgentEdit } from "@/lib/editorAgentEdits";
import { detectIndent } from "@/lib/editorEdit";
import type { EditorBlock, EditorGutter, EditorLineMark, EditorMark } from "@/lib/editorExtensions";
import type { OpenDoc } from "@/lib/editorOpenDoc";
import { languageFromPath } from "@/lib/highlight";
import { languageForFile, type ProjectKind } from "@/lib/projectKind";
import type { WorkspacePrCommentMark } from "@/lib/workspaceOpenPr";
import {
  CodeEditor,
  type CodeEditorHandle,
  type CodeEditorProps,
  type EditorMemory,
} from "./CodeEditor";
import { EditorMinimap } from "./EditorMinimap";

type Handlers = Pick<
  CodeEditorProps,
  | "onChange"
  | "onSelect"
  | "onFocus"
  | "onScroll"
  | "onKeyDown"
  | "onClick"
  | "onContextMenu"
  | "onMouseMove"
  | "onMouseLeave"
  | "onGutterLine"
  | "onComment"
>;

/** One side of the editor: a file, its gutter, and whatever floats over it. */
export const EditorPane = forwardRef<
  CodeEditorHandle,
  Handlers & {
    sessionId: string;
    path: string;
    doc?: OpenDoc;
    projectKind: ProjectKind;
    /** Indent from the project's config. Without one it is read from the file. */
    indent: string | null;
    tabSize: number;
    wrap: boolean;
    minimap: boolean;
    showBlame: boolean;
    /** Changes when git state does, to fetch blame again. */
    blameKey: string;
    debug: WorkspaceDebugState | null;
    diagnostics: WorkspaceDiagnostic[];
    prComments: WorkspacePrCommentMark[];
    /** Change marks when the caller has them already. */
    changes?: LineChangeMark[];
    agentEdit?: AgentEdit;
    ranges?: EditorMark[];
    blocks?: EditorBlock[];
    memory: EditorMemory;
    children?: ReactNode;
  }
>(function EditorPane(props, ref) {
  const { sessionId, path, doc, showBlame, blameKey, debug, agentEdit } = props;
  const content = doc?.content ?? "";
  const baseline = doc?.baseline;
  const scroller = useRef<HTMLDivElement>(null);
  const lang = languageForFile(path, content, props.projectKind, languageFromPath);
  const fileIndent = useMemo(() => detectIndent(content, lang), [content, lang]);
  const lineCount = useMemo(() => content.split("\n").length, [content]);
  const [blame, setBlame] = useState<{ path: string; items: WorkspaceBlameLine[] } | null>(null);

  useEffect(() => {
    if (!showBlame || !path) return;
    let cancelled = false;
    void api
      .workspaceBlameFile(sessionId, path)
      .then((res) => {
        if (!cancelled) setBlame({ path, items: res.items ?? [] });
      })
      .catch(() => {
        if (!cancelled) setBlame(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, path, showBlame, blameKey]);

  const changes = useMemo(
    () =>
      props.changes ?? (baseline === undefined ? [] : lineChangeMarksFromText(baseline, content)),
    [props.changes, baseline, content],
  );
  const breakpoints = debug?.breakpoints;
  const gutter = useMemo<EditorGutter>(
    () => ({
      changes,
      breakpoints: (breakpoints ?? []).filter((bp) => bp.path === path).map((bp) => bp.line),
      diagnostics: props.diagnostics,
      blame: showBlame && blame?.path === path ? blame.items : [],
      comments: props.prComments.filter((row) => row.path === path),
    }),
    [changes, breakpoints, path, props.diagnostics, showBlame, blame, props.prComments],
  );
  const frame = debug?.status === "paused" ? debug.stack[0] : undefined;
  const stoppedAt = frame?.path === path ? frame.line : 0;
  const lines = useMemo<EditorLineMark[]>(() => {
    const marks = (agentEdit ? agentLines(agentEdit, content) : []).map((line) => ({
      line,
      className: "workspace-agent-line",
    }));
    if (stoppedAt) marks.push({ line: stoppedAt, className: "workspace-debug-line" });
    return marks;
  }, [agentEdit, content, stoppedAt]);

  return (
    <div className="workspace-editor-window">
      <div className="workspace-code-main">
        <CodeEditor
          ref={ref}
          path={path}
          value={content}
          lang={lang}
          indent={props.indent ?? fileIndent}
          tabSize={props.tabSize}
          wrap={props.wrap}
          loading={doc?.cold}
          label={path ? `Editor, ${path}` : "Editor"}
          placeholder={path ? undefined : "Open a file, or press Ctrl/Cmd+P"}
          gutter={gutter}
          showBlame={showBlame}
          ranges={props.ranges}
          lines={lines}
          blocks={props.blocks}
          memory={props.memory}
          scroller={scroller}
          onChange={props.onChange}
          onSelect={props.onSelect}
          onFocus={props.onFocus}
          onScroll={props.onScroll}
          onKeyDown={props.onKeyDown}
          onClick={props.onClick}
          onContextMenu={props.onContextMenu}
          onMouseMove={props.onMouseMove}
          onMouseLeave={props.onMouseLeave}
          onGutterLine={props.onGutterLine}
          onComment={props.onComment}
        />
        {props.children}
      </div>
      <EditorMinimap
        hostRef={scroller}
        text={content}
        lineCount={lineCount}
        enabled={props.minimap}
      />
    </div>
  );
});
