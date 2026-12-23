import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import { historyField, isolateHistory, redo, undo } from "@codemirror/commands";
import { foldState, indentUnit } from "@codemirror/language";
import {
  Annotation,
  Compartment,
  EditorState,
  Prec,
  type StateEffect,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, placeholder as placeholderText } from "@codemirror/view";
import { minimalChange } from "@/lib/editorEdit";
import { remapWorkspacePath } from "@/lib/editorHistory";
import {
  baseExtensions,
  EMPTY_GUTTER,
  ghostField,
  gutterExtension,
  languageExtension,
  setBlocksEffect,
  setGhostEffect,
  setGutterEffect,
  setMarksEffect,
  setTrackedEffect,
  trackedField,
  type EditorBlock,
  type EditorGutter,
  type EditorLineMark,
  type EditorMark,
  type TrackedRange,
} from "@/lib/editorExtensions";
import { editorHighlight } from "@/lib/editorHighlight";
import { EDITOR_PREFS_EVENT } from "@/lib/theme";
import type { WorkspacePrCommentMark } from "@/lib/workspaceOpenPr";

/** Undo history, folds, caret and scroll for one file, kept while its tab is in the background. */
export type EditorMemory = Map<string, { state: unknown; scroll: StateEffect<unknown> }>;

export type EditorPoint = { left: number; top: number; bottom: number };

/** The parts of the editor the workspace drives. Offsets are plain string offsets. */
export type CodeEditorHandle = {
  readonly view: EditorView;
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  setSelectionRange(start: number, end: number): void;
  focus(): void;
  select(): void;
  /** Replace the text as one undo step. */
  applyEdit(next: { text: string; start: number; end: number }): void;
  undo(): void;
  redo(): void;
  /** Select a range and bring it to the middle of the view. Does not take focus. */
  reveal(start: number, end?: number): void;
  scrollToLine(line: number): void;
  /** Keep undo, caret and folds when the open file (or a folder above it) is renamed. */
  rename(from: string, dest: string): void;
  /** Where an offset is drawn, relative to the editor's box. Null when it is not on screen. */
  pointAt(offset: number): EditorPoint | null;
  offsetAt(clientX: number, clientY: number): number | null;
  setGhost(ghost: { at: number; text: string } | null): void;
  readonly ghost: { at: number; text: string } | null;
  track(range: TrackedRange | null): void;
  readonly tracked: TrackedRange | null;
};

export type CodeEditorProps = {
  path: string;
  value: string;
  lang: string;
  indent: string;
  tabSize: number;
  wrap: boolean;
  /** The file has not loaded yet, so its empty text is not real. */
  loading?: boolean;
  label: string;
  placeholder?: string;
  gutter?: EditorGutter;
  showBlame?: boolean;
  ranges?: EditorMark[];
  lines?: EditorLineMark[];
  blocks?: EditorBlock[];
  memory: EditorMemory;
  /** Receives CodeMirror's scroll box, for the minimap. */
  scroller?: RefObject<HTMLDivElement | null>;
  onChange: (value: string, editor: CodeEditorHandle, typed: boolean) => void;
  onSelect?: (editor: CodeEditorHandle) => void;
  onFocus?: () => void;
  onScroll?: () => void;
  /** Runs before the editor's own keys. Call preventDefault to take the key. */
  onKeyDown?: (event: KeyboardEvent, editor: CodeEditorHandle) => void;
  onClick?: (event: MouseEvent, editor: CodeEditorHandle) => void;
  onContextMenu?: (event: MouseEvent, editor: CodeEditorHandle) => void;
  onMouseMove?: (event: MouseEvent, editor: CodeEditorHandle) => void;
  onMouseLeave?: () => void;
  onGutterLine?: (line: number) => void;
  onComment?: (row: WorkspacePrCommentMark) => void;
};

/** Marks text that came in through `value`, so it is not reported back as an edit. */
const fromProps = Annotation.define<boolean>();
const FIELDS = { history: historyField, fold: foldState };
const NO_MARKS: never[] = [];
const MAX_REMEMBERED_FILES = 60;

export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(
  function CodeEditor(props, ref) {
    const host = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const live = useRef(props);
    live.current = props;
    /** Text we reported but have not seen come back through `value` yet. */
    const pending = useRef<string[]>([]);
    const shown = useRef({ path: props.path, value: props.value, loading: props.loading });
    const compartments = useRef({
      lang: new Compartment(),
      indent: new Compartment(),
      wrap: new Compartment(),
      gutter: new Compartment(),
      label: new Compartment(),
    });
    const handle = useRef<CodeEditorHandle | null>(null);

    const part = {
      lang: () => [editorHighlight(props.lang), languageExtension(props.lang)],
      indent: () => [indentUnit.of(props.indent), EditorState.tabSize.of(props.tabSize)],
      wrap: () => (props.wrap ? EditorView.lineWrapping : []),
      gutter: () =>
        gutterExtension(Boolean(props.showBlame), (line) => live.current.onGutterLine?.(line)),
      label: () => [
        EditorView.contentAttributes.of({ "aria-label": props.label, spellcheck: "false" }),
        // An empty path means no file is open, so there is nothing to type into.
        EditorState.readOnly.of(!props.path || Boolean(props.loading)),
        EditorView.editable.of(Boolean(props.path)),
        props.placeholder ? placeholderText(props.placeholder) : [],
      ],
    };

    function extensions() {
      const c = compartments.current;
      return [
        Prec.highest(
          EditorView.domEventHandlers({
            keydown: (event) => {
              if (handle.current) live.current.onKeyDown?.(event, handle.current);
              return event.defaultPrevented;
            },
          }),
        ),
        EditorView.domEventHandlers({
          click: (event) => {
            if (handle.current) live.current.onClick?.(event, handle.current);
          },
          contextmenu: (event) => {
            if (handle.current) live.current.onContextMenu?.(event, handle.current);
            return event.defaultPrevented;
          },
          mousemove: (event) => {
            if (handle.current) live.current.onMouseMove?.(event, handle.current);
          },
          mouseleave: () => live.current.onMouseLeave?.(),
          focus: () => live.current.onFocus?.(),
          scroll: () => live.current.onScroll?.(),
        }),
        EditorView.updateListener.of((update) => {
          const editor = handle.current;
          if (!editor) return;
          if (
            update.docChanged &&
            !update.transactions.every((tr) => tr.annotation(fromProps) || !tr.docChanged)
          ) {
            const text = update.state.doc.toString();
            pending.current.push(text);
            shown.current.value = text;
            const typed = update.transactions.some((tr) => tr.isUserEvent("input.type"));
            live.current.onChange(text, editor, typed);
          }
          if (update.selectionSet || update.docChanged) live.current.onSelect?.(editor);
        }),
        baseExtensions(),
        c.lang.of(part.lang()),
        c.indent.of(part.indent()),
        c.wrap.of(part.wrap()),
        c.gutter.of(part.gutter()),
        c.label.of(part.label()),
      ];
    }

    function openState(): EditorState {
      const saved = props.loading ? undefined : props.memory.get(props.path);
      const config = { extensions: extensions() };
      if (saved) return EditorState.fromJSON(saved.state, config, FIELDS);
      return EditorState.create({ ...config, doc: props.value });
    }

    function remember(view: EditorView) {
      const { path, loading } = shown.current;
      if (!path || loading) return;
      const { memory } = live.current;
      memory.delete(path);
      memory.set(path, { state: view.state.toJSON(FIELDS), scroll: view.scrollSnapshot() });
      const oldest = memory.keys().next().value;
      if (memory.size > MAX_REMEMBERED_FILES && oldest !== undefined) memory.delete(oldest);
    }

    /** Take text that changed outside the editor: a reload, a format, the other split pane. */
    function takeValue(view: EditorView, value: string) {
      const before = view.state.doc.toString();
      if (before === value) return;
      view.dispatch({
        changes: minimalChange(before, value),
        annotations: [fromProps.of(true), isolateHistory.of("full")],
      });
    }

    const dress = {
      marks: () =>
        setMarksEffect.of({ ranges: props.ranges ?? NO_MARKS, lines: props.lines ?? NO_MARKS }),
      blocks: () => setBlocksEffect.of(props.blocks ?? NO_MARKS),
      gutter: () =>
        setGutterEffect.of({
          gutter: props.gutter ?? EMPTY_GUTTER,
          onComment: (row) => live.current.onComment?.(row),
        }),
    };
    const dressing = (): StateEffect<unknown>[] => [dress.marks(), dress.blocks(), dress.gutter()];

    useLayoutEffect(() => {
      const saved = props.loading ? undefined : props.memory.get(props.path);
      const view = new EditorView({
        state: openState(),
        parent: host.current!,
        scrollTo: saved?.scroll as StateEffect<never> | undefined,
      });
      viewRef.current = view;
      handle.current = editorHandle(view, host.current!, shown.current);
      if (props.scroller) props.scroller.current = view.scrollDOM as HTMLDivElement;
      takeValue(view, props.value);
      view.dispatch({ effects: dressing() });
      const remeasure = () => view.requestMeasure();
      window.addEventListener(EDITOR_PREFS_EVENT, remeasure);
      return () => {
        window.removeEventListener(EDITOR_PREFS_EVENT, remeasure);
        remember(view);
        handle.current = null;
        viewRef.current = null;
        view.destroy();
      };
      // One view per mount. The effects below keep it in step with the props.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useImperativeHandle(ref, () => handle.current!, []);

    // Runs before the option effects, because a new state starts from the current props.
    useLayoutEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const was = shown.current;
      const loaded = Boolean(was.loading) && !props.loading;
      if (was.path !== props.path || loaded) {
        if (was.path !== props.path) remember(view);
        Object.assign(was, { path: props.path, value: props.value, loading: props.loading });
        pending.current = [];
        const saved = props.loading ? undefined : props.memory.get(props.path);
        view.setState(openState());
        takeValue(view, props.value);
        view.dispatch({
          effects: [...dressing(), ...(saved ? [saved.scroll] : [])],
          ...(saved ? {} : { scrollIntoView: true }),
        } as TransactionSpec);
        return;
      }
      was.loading = props.loading;
      const echo = pending.current.indexOf(props.value);
      if (echo >= 0) {
        pending.current.splice(0, echo + 1);
        return;
      }
      if (props.value === was.value) return;
      was.value = props.value;
      pending.current = [];
      takeValue(view, props.value);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.path, props.value, props.loading]);

    const reconfigure = (name: keyof typeof part) => {
      viewRef.current?.dispatch({
        effects: compartments.current[name].reconfigure(part[name]()),
      });
    };
    /* eslint-disable react-hooks/exhaustive-deps */
    useLayoutEffect(() => reconfigure("lang"), [props.lang]);
    useLayoutEffect(() => reconfigure("indent"), [props.indent, props.tabSize]);
    useLayoutEffect(() => reconfigure("wrap"), [props.wrap]);
    useLayoutEffect(() => reconfigure("gutter"), [props.showBlame]);
    useLayoutEffect(
      () => reconfigure("label"),
      [props.label, props.placeholder, props.path, props.loading],
    );
    // Apart, so a new gutter does not move a block back to where it was first put.
    const paint = (name: keyof typeof dress) =>
      viewRef.current?.dispatch({ effects: dress[name]() });
    useLayoutEffect(() => paint("marks"), [props.ranges, props.lines]);
    useLayoutEffect(() => paint("gutter"), [props.gutter]);
    useLayoutEffect(() => paint("blocks"), [props.blocks]);
    /* eslint-enable react-hooks/exhaustive-deps */

    // Fonts can finish loading after the first measure, which would leave carets off by a little.
    useEffect(() => {
      void document.fonts?.ready.then(() => viewRef.current?.requestMeasure());
    }, []);

    return <div ref={host} className="workspace-code-editor" data-testid="code-editor" />;
  },
);

function editorHandle(
  view: EditorView,
  host: HTMLElement,
  shown: { path: string },
): CodeEditorHandle {
  const clamp = (at: number) => Math.max(0, Math.min(at, view.state.doc.length));
  return {
    view,
    get value() {
      return view.state.doc.toString();
    },
    get selectionStart() {
      return view.state.selection.main.from;
    },
    get selectionEnd() {
      return view.state.selection.main.to;
    },
    setSelectionRange(start, end) {
      view.dispatch({ selection: { anchor: clamp(start), head: clamp(end) } });
    },
    focus() {
      view.focus();
    },
    select() {
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    },
    applyEdit(next) {
      const before = view.state.doc.toString();
      const clampNext = (at: number) => Math.max(0, Math.min(at, next.text.length));
      view.dispatch({
        ...(before === next.text ? {} : { changes: minimalChange(before, next.text) }),
        selection: { anchor: clampNext(next.start), head: clampNext(next.end) },
        annotations: isolateHistory.of("full"),
        userEvent: "input",
        scrollIntoView: true,
      });
      view.focus();
    },
    undo() {
      undo(view);
    },
    redo() {
      redo(view);
    },
    reveal(start, end = start) {
      const range = { anchor: clamp(start), head: clamp(end) };
      view.dispatch({
        selection: range,
        effects: EditorView.scrollIntoView(range.anchor, { y: "center" }),
      });
    },
    scrollToLine(line) {
      const { doc } = view.state;
      this.reveal(doc.line(Math.max(1, Math.min(line, doc.lines))).from);
    },
    rename(from, dest) {
      shown.path = remapWorkspacePath(shown.path, from, dest);
    },
    pointAt(offset) {
      const at = view.coordsAtPos(clamp(offset));
      if (!at) return null;
      const box = host.getBoundingClientRect();
      return { left: at.left - box.left, top: at.top - box.top, bottom: at.bottom - box.top };
    },
    offsetAt(clientX, clientY) {
      return view.posAtCoords({ x: clientX, y: clientY });
    },
    setGhost(ghost) {
      view.dispatch({ effects: setGhostEffect.of(ghost) });
    },
    get ghost() {
      return view.state.field(ghostField);
    },
    track(range) {
      view.dispatch({ effects: setTrackedEffect.of(range) });
    },
    get tracked() {
      return view.state.field(trackedField);
    },
  };
}
