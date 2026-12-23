import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  insertNewlineAndIndent,
  isolateHistory,
  redo,
} from "@codemirror/commands";
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  foldService,
  indentService,
  indentUnit,
} from "@codemirror/language";
import { highlightSelectionMatches, selectNextOccurrence } from "@codemirror/search";
import {
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type ChangeDesc,
  type Extension,
  type Range,
  type StateCommand,
} from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  drawSelection,
  EditorView,
  gutter,
  GutterMarker,
  keymap,
  lineNumbers,
  rectangularSelection,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import type { LineChangeMark } from "@locus/shared";
import type { WorkspaceBlameLine, WorkspaceDiagnostic } from "./api";
import { blockComment, lineCommentPrefix } from "./editorEdit";
import type { WorkspacePrCommentMark } from "./workspaceOpenPr";

/* ---------- marks: ranges and whole lines the app wants to color ---------- */

export type EditorMark = { from: number; to: number; className: string };
export type EditorLineMark = { line: number; className: string };

export const setMarksEffect = StateEffect.define<{
  ranges: EditorMark[];
  lines: EditorLineMark[];
}>();

export const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setMarksEffect)) continue;
      const doc = tr.state.doc;
      const rows: Range<Decoration>[] = [];
      for (const mark of effect.value.ranges) {
        const from = Math.max(0, Math.min(mark.from, doc.length));
        const to = Math.max(from, Math.min(mark.to, doc.length));
        if (to > from) rows.push(Decoration.mark({ class: mark.className }).range(from, to));
      }
      for (const mark of effect.value.lines) {
        if (mark.line < 1 || mark.line > doc.lines) continue;
        rows.push(Decoration.line({ class: mark.className }).range(doc.line(mark.line).from));
      }
      next = Decoration.set(rows, true);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/* ---------- gutter ---------- */

export type EditorGutter = {
  changes: LineChangeMark[];
  breakpoints: number[];
  diagnostics: WorkspaceDiagnostic[];
  /** Empty when blame is off. */
  blame: WorkspaceBlameLine[];
  comments: WorkspacePrCommentMark[];
};

export const EMPTY_GUTTER: EditorGutter = {
  changes: [],
  breakpoints: [],
  diagnostics: [],
  blame: [],
  comments: [],
};

type GutterRows = {
  change: Map<number, GutterMarker>;
  left: Map<number, GutterMarker>;
  blame: Map<number, GutterMarker>;
  comment: Map<number, GutterMarker>;
};

export const setGutterEffect = StateEffect.define<{
  gutter: EditorGutter;
  onComment: (row: WorkspacePrCommentMark) => void;
}>();

class TagMarker extends GutterMarker {
  constructor(
    readonly className: string,
    readonly title = "",
    readonly text = "",
    readonly data?: [string, string],
  ) {
    super();
  }
  eq(other: TagMarker): boolean {
    return (
      other.className === this.className && other.title === this.title && other.text === this.text
    );
  }
  toDOM(): Node {
    const el = document.createElement("span");
    el.className = this.className;
    if (this.title) el.title = this.title;
    if (this.text) el.textContent = this.text;
    if (this.data) el.setAttribute(this.data[0], this.data[1]);
    return el;
  }
}

class CommentMarker extends GutterMarker {
  constructor(
    readonly row: WorkspacePrCommentMark,
    readonly open: (row: WorkspacePrCommentMark) => void,
  ) {
    super();
  }
  eq(other: CommentMarker): boolean {
    return other.row === this.row;
  }
  toDOM(): Node {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "workspace-gutter-comment";
    el.title = this.row.author ? `${this.row.author}: ${this.row.body}` : this.row.body;
    el.setAttribute("aria-label", `Review comment on line ${this.row.line}`);
    el.textContent = "●";
    el.addEventListener("click", () => this.open(this.row));
    return el;
  }
}

function gutterRows(
  data: EditorGutter,
  onComment: (row: WorkspacePrCommentMark) => void,
): GutterRows {
  const rows: GutterRows = {
    change: new Map(),
    left: new Map(),
    blame: new Map(),
    comment: new Map(),
  };
  for (const mark of data.changes) {
    const marker = new TagMarker(`workspace-gutter-mark ${mark.kind}`, "", "", [
      "data-gutter-mark",
      mark.kind,
    ]);
    const count = mark.kind === "del" ? 1 : mark.lineCount;
    for (let i = 0; i < count; i += 1) rows.change.set(Math.max(1, mark.startLine) + i, marker);
  }
  for (const diag of data.diagnostics) {
    const line = diag.startLine + 1;
    if (rows.left.has(line) && diag.severity !== "error") continue;
    rows.left.set(line, new TagMarker(`workspace-gutter-diag ${diag.severity}`, diag.message));
  }
  for (const line of data.breakpoints) {
    rows.left.set(line, new TagMarker("workspace-gutter-bp", `Breakpoint on line ${line}`));
  }
  for (const row of data.blame) {
    const name = (row.author.split(" ")[0] ?? row.author).slice(0, 6);
    rows.blame.set(
      row.line,
      new TagMarker("workspace-gutter-blame", `${row.author} ${row.sha}`, name),
    );
  }
  for (const row of data.comments) rows.comment.set(row.line, new CommentMarker(row, onComment));
  return rows;
}

const gutterField = StateField.define<GutterRows>({
  create: () => gutterRows(EMPTY_GUTTER, () => undefined),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setGutterEffect)) {
        value = gutterRows(effect.value.gutter, effect.value.onComment);
      }
    }
    return value;
  },
});

function rowGutter(
  kind: keyof GutterRows,
  className: string,
  onLine?: (line: number) => void,
): Extension {
  return gutter({
    class: className,
    lineMarker: (view, block) =>
      view.state.field(gutterField)[kind].get(view.state.doc.lineAt(block.from).number) ?? null,
    lineMarkerChange: (update) =>
      update.docChanged || update.startState.field(gutterField) !== update.state.field(gutterField),
    domEventHandlers: onLine ? { mousedown: lineClick(onLine) } : {},
  });
}

function lineClick(onLine: (line: number) => void) {
  return (view: EditorView, block: { from: number }, event: Event) => {
    if ((event as MouseEvent).button !== 0) return false;
    onLine(view.state.doc.lineAt(block.from).number);
    return true;
  };
}

/* ---------- ghost text: one AI suggestion at the caret ---------- */

export const setGhostEffect = StateEffect.define<{ at: number; text: string } | null>();

class GhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: GhostWidget): boolean {
    return other.text === this.text;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "workspace-ghost";
    el.setAttribute("aria-hidden", "true");
    el.textContent = this.text;
    return el;
  }
}

export const ghostField = StateField.define<{ at: number; text: string } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setGhostEffect)) return effect.value;
    if (!value) return null;
    if (tr.docChanged) {
      // Typing the suggestion's next characters keeps the rest of it.
      const caret = tr.state.selection.main;
      const typed = tr.state.sliceDoc(value.at, caret.head);
      const grew = tr.state.doc.length - tr.startState.doc.length;
      if (caret.empty && typed && grew === typed.length && value.text.startsWith(typed)) {
        const text = value.text.slice(typed.length);
        return text ? { at: caret.head, text } : null;
      }
      return null;
    }
    return tr.selection ? null : value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (ghost) =>
      ghost
        ? Decoration.set(
            Decoration.widget({ widget: new GhostWidget(ghost.text), side: 1 }).range(ghost.at),
          )
        : Decoration.none,
    ),
});

const acceptGhost: StateCommand = ({ state, dispatch }) => {
  const ghost = state.field(ghostField);
  if (!ghost) return false;
  dispatch(
    state.update({
      changes: { from: ghost.at, insert: ghost.text },
      selection: { anchor: ghost.at + ghost.text.length },
      annotations: isolateHistory.of("full"),
      userEvent: "input.complete",
      scrollIntoView: true,
    }),
  );
  return true;
};

const dismissGhost: StateCommand = ({ state, dispatch }) => {
  if (!state.field(ghostField)) return false;
  dispatch(state.update({ effects: setGhostEffect.of(null) }));
  return true;
};

/* ---------- blocks: React content between two lines ---------- */

/** `key` names the block, so a new position moves the same DOM node. */
export type EditorBlock = { key: string; at: number; dom: HTMLElement };

export const setBlocksEffect = StateEffect.define<EditorBlock[]>();

class BlockWidget extends WidgetType {
  constructor(readonly block: EditorBlock) {
    super();
  }
  eq(other: BlockWidget): boolean {
    return other.block.dom === this.block.dom;
  }
  toDOM(): HTMLElement {
    return this.block.dom;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

const blocksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setBlocksEffect)) continue;
      const doc = tr.state.doc;
      next = Decoration.set(
        effect.value.map((block) =>
          Decoration.widget({ widget: new BlockWidget(block), block: true, side: 1 }).range(
            doc.lineAt(Math.max(0, Math.min(block.at, doc.length))).to,
          ),
        ),
        true,
      );
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/* ---------- a range the app follows through edits ---------- */

export type TrackedRange = { from: number; to: number; className: string };

export const setTrackedEffect = StateEffect.define<TrackedRange | null>();

/** Where an open AI edit applies. Edits elsewhere in the file move it. */
export const trackedField = StateField.define<TrackedRange | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setTrackedEffect)) return effect.value;
    return value && tr.docChanged ? { ...value, ...mapRange(value, tr.changes) } : value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (range) =>
      range && range.to > range.from
        ? Decoration.set(Decoration.mark({ class: range.className }).range(range.from, range.to))
        : Decoration.none,
    ),
});

function mapRange(range: { from: number; to: number }, changes: ChangeDesc) {
  const from = changes.mapPos(range.from, range.from === range.to ? 1 : -1);
  return { from, to: Math.max(from, changes.mapPos(range.to, 1)) };
}

/* ---------- language behavior without a parser ---------- */

const FOLD_SCAN_LINES = 10_000;

/** Fold a line over the deeper-indented lines below it. Works for every language we open. */
const indentFold = foldService.of((state, from) => {
  const head = state.doc.lineAt(from);
  if (!head.text.trim()) return null;
  const depth = indentColumns(head.text, state.tabSize);
  let end = head;
  const last = Math.min(state.doc.lines, head.number + FOLD_SCAN_LINES);
  for (let n = head.number + 1; n <= last; n += 1) {
    const line = state.doc.line(n);
    if (!line.text.trim()) continue;
    if (indentColumns(line.text, state.tabSize) <= depth) break;
    end = line;
  }
  return end === head ? null : { from: head.to, to: end.to };
});

function indentColumns(text: string, tabSize: number): number {
  let columns = 0;
  for (const ch of text) {
    if (ch === "\t") columns += tabSize - (columns % tabSize);
    else if (ch === " ") columns += 1;
    else break;
  }
  return columns;
}

/** New lines keep the current indent, plus one level after an opening bracket or colon. */
const newlineIndent = indentService.of((cx, pos) => {
  if (cx.simulatedBreak === null) return undefined;
  const line = cx.state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const lead = indentColumns(before, cx.state.tabSize);
  return /[:{([]$/.test(before.trimEnd()) ? lead + cx.unit : lead;
});

const insertIndent: StateCommand = (target) => {
  const { state, dispatch } = target;
  if (state.selection.ranges.some((range) => !range.empty)) return indentMore(target);
  dispatch(
    state.update(state.replaceSelection(state.facet(indentUnit)), {
      scrollIntoView: true,
      userEvent: "input",
    }),
  );
  return true;
};

const PROSE = new Set(["markdown", ""]);

export function languageExtension(lang: string): Extension {
  const line = lineCommentPrefix(lang)?.trim();
  const block = blockComment(lang);
  const data = {
    commentTokens: {
      ...(line ? { line } : {}),
      ...(block ? { block: { open: block[0].trim(), close: block[1].trim() } } : {}),
    },
    closeBrackets: {
      brackets: PROSE.has(lang) ? ["(", "[", "{"] : ["(", "[", "{", "'", '"', "`"],
    },
  };
  return EditorState.languageData.of(() => [data]);
}

export function gutterExtension(blame: boolean, onLine: (line: number) => void): Extension {
  return [
    rowGutter("left", "workspace-gutter-left", onLine),
    blame ? rowGutter("blame", "workspace-gutter-blames", onLine) : [],
    lineNumbers({ domEventHandlers: { mousedown: lineClick(onLine) } }),
    rowGutter("comment", "workspace-gutter-comments"),
    foldGutter({ openText: "▾", closedText: "▸" }),
    rowGutter("change", "workspace-gutter-marks"),
  ];
}

export function baseExtensions(): Extension {
  return [
    // Files are normalized to LF before they get here. See `toDiskText`.
    EditorState.lineSeparator.of("\n"),
    EditorState.allowMultipleSelections.of(true),
    // Ctrl/Cmd+click goes to the definition, so Alt adds a caret.
    EditorView.clickAddsSelectionRange.of((event) => event.altKey && !event.shiftKey),
    rectangularSelection({
      eventFilter: (event) => event.altKey && event.shiftKey && event.button === 0,
    }),
    crosshairCursor({ key: "Alt" }),
    drawSelection(),
    history(),
    closeBrackets(),
    bracketMatching(),
    codeFolding(),
    highlightSelectionMatches({ minSelectionLength: 2 }),
    indentFold,
    newlineIndent,
    gutterField,
    marksField,
    ghostField,
    blocksField,
    trackedField,
    Prec.high(
      keymap.of([
        { key: "Tab", run: acceptGhost },
        { key: "Escape", run: dismissGhost },
      ]),
    ),
    keymap.of([
      ...closeBracketsKeymap,
      { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
      { key: "Mod-Shift-z", run: redo, preventDefault: true },
      { key: "Mod-y", run: redo, preventDefault: true },
      ...historyKeymap,
      ...foldKeymap,
      { key: "Enter", run: insertNewlineAndIndent },
      { key: "Tab", run: insertIndent, shift: indentLess },
      ...defaultKeymap,
    ]),
  ];
}
