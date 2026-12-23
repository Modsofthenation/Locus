import { EditorView } from "@codemirror/view";
import { minimalChange } from "@/lib/editorEdit";

/**
 * Lets a test drive the code editor the way it would drive a textarea: read and type `value`,
 * move the selection, and send DOM events to the element that has focus while typing.
 */
export function testEditor(host: ParentNode, side = 0) {
  const pane = host.querySelector(`[data-editor-side="${side}"]`) ?? host;
  const dom = pane.querySelector<HTMLElement>(".cm-editor");
  const view = dom && EditorView.findFromDOM(dom);
  if (!view) throw new Error("No code editor on screen");
  const range = () => view.state.selection.main;
  return {
    view,
    get value() {
      return view.state.doc.toString();
    },
    set value(next: string) {
      const change = minimalChange(view.state.doc.toString(), next);
      if (!change) return;
      view.dispatch({
        changes: change,
        selection: { anchor: change.from + change.insert.length },
        userEvent: "input.type",
      });
    },
    get selectionStart() {
      return range().from;
    },
    set selectionStart(at: number) {
      view.dispatch({ selection: { anchor: at, head: Math.max(at, range().to) } });
    },
    get selectionEnd() {
      return range().to;
    },
    set selectionEnd(at: number) {
      view.dispatch({ selection: { anchor: Math.min(at, range().from), head: at } });
    },
    get readOnly() {
      return view.state.readOnly || view.contentDOM.contentEditable === "false";
    },
    dispatchEvent(event: Event) {
      return view.contentDOM.dispatchEvent(event);
    },
  };
}

export type TestEditor = ReturnType<typeof testEditor>;
