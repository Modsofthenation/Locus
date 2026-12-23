import { Decoration, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Facet, RangeSetBuilder, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { highlightVisible, type HighlightDoc } from "./highlight";

export type TokenSpan = { from: number; to: number; className: string };

const HTML_PART = /<span class="([^"]*)"[^>]*>|<\/span>|&(amp|lt|gt|quot|#39);|&|[^<&]+/g;

/** Turn one line of highlighter HTML into column ranges, plus the plain text it stands for. */
export function tokenSpans(html: string): { spans: TokenSpan[]; length: number } {
  const spans: TokenSpan[] = [];
  const open: Array<{ from: number; className: string }> = [];
  let at = 0;
  for (const part of html.matchAll(HTML_PART)) {
    const raw = part[0];
    if (part[1] !== undefined) {
      open.push({ from: at, className: part[1] });
    } else if (raw === "</span>") {
      const span = open.pop();
      if (span && span.className && at > span.from) spans.push({ ...span, to: at });
    } else {
      at += part[2] ? 1 : raw.length;
    }
  }
  spans.sort((a, b) => a.from - b.from || b.to - a.to);
  return { spans, length: at };
}

const language = Facet.define<string, string>({ combine: (values) => values[0] ?? "" });
const marks = new Map<string, Decoration>();

function markFor(className: string): Decoration {
  let mark = marks.get(className);
  if (!mark) marks.set(className, (mark = Decoration.mark({ class: className })));
  return mark;
}

class Highlighter {
  decorations: DecorationSet;
  private doc: HighlightDoc | null = null;

  constructor(view: EditorView) {
    this.decorations = this.paint(view, true);
  }

  update(update: ViewUpdate): void {
    const changed =
      update.docChanged || update.startState.facet(language) !== update.state.facet(language);
    if (changed || update.viewportChanged) this.decorations = this.paint(update.view, changed);
  }

  private paint(view: EditorView, changed: boolean): DecorationSet {
    const text = view.state.doc;
    const lang = view.state.facet(language);
    const first = text.lineAt(view.viewport.from).number;
    const last = text.lineAt(view.viewport.to).number;
    let html = this.doc?.html ?? [];
    let offset = 0;
    if (changed || !html.length) {
      const painted = highlightVisible(text.toString(), lang, first, last, this.doc);
      this.doc = painted.doc;
      html = painted.doc.html;
      if (!html.length) {
        // Large files keep no whole-file cache, so this is just the visible window.
        html = painted.html.split("\n");
        offset = painted.padLines;
      }
    }
    const ranges = new RangeSetBuilder<Decoration>();
    for (let n = first; n <= last; n += 1) {
      const line = text.line(n);
      const { spans, length } = tokenSpans(html[n - 1 - offset] ?? "");
      // A token rule that drops or adds a character would color the wrong text.
      if (length !== line.length) continue;
      for (const span of spans) {
        ranges.add(line.from + span.from, line.from + span.to, markFor(span.className));
      }
    }
    return ranges.finish();
  }
}

/** Colors from the app's own highlighter, so chat, diffs and the editor always match. */
export function editorHighlight(lang: string): Extension {
  return [language.of(lang), highlighter];
}

const highlighter = ViewPlugin.fromClass(Highlighter, {
  decorations: (plugin) => plugin.decorations,
});
