import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CodeEditor, type EditorMemory } from "./CodeEditor";
import { testEditor } from "./editorTestKit";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function mount(text: string, lang = "ts") {
  const memory: EditorMemory = new Map();
  function Harness() {
    const [value, setValue] = useState(text);
    return (
      <CodeEditor
        path="a"
        value={value}
        lang={lang}
        indent="  "
        tabSize={2}
        wrap={false}
        label="Editor"
        memory={memory}
        onChange={setValue}
      />
    );
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
  return testEditor(host);
}

function press(key: string, mods: KeyboardEventInit = {}) {
  act(() => {
    testEditor(host).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }),
    );
  });
}

function select(...ranges: Array<[number, number]>) {
  const { view } = testEditor(host);
  act(() => {
    view.dispatch({ selection: { anchor: ranges[0]![0], head: ranges[0]![1] } });
  });
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("CodeEditor", () => {
  it("replaces the selected text when Enter is pressed", () => {
    const ed = mount("one two three");
    select([4, 7]);
    press("Enter");
    expect(ed.value).toBe("one \nthree");
  });

  it("indents after an opener and keeps the indent on the next line", () => {
    const ed = mount("  if (x) {");
    select([10, 10]);
    press("Enter");
    expect(ed.value).toBe("  if (x) {\n    ");
  });

  it("indents and outdents a selected block with Tab", () => {
    const ed = mount("a\nb\n");
    select([0, 3]);
    press("Tab");
    expect(ed.value).toBe("  a\n  b\n");
    press("Tab", { shiftKey: true });
    expect(ed.value).toBe("a\nb\n");
  });

  it("adds a caret at the next match with Ctrl+D and types in both", () => {
    const ed = mount("foo bar foo");
    select([0, 3]);
    press("d", { ctrlKey: true });
    expect(ed.view.state.selection.ranges).toHaveLength(2);
    act(() => ed.view.dispatch(ed.view.state.replaceSelection("x")));
    expect(ed.value).toBe("x bar x");
  });

  it("moves and copies the current line", () => {
    const ed = mount("a\nb\nc");
    select([2, 2]);
    press("ArrowUp", { altKey: true });
    expect(ed.value).toBe("b\na\nc");
    press("ArrowDown", { altKey: true, shiftKey: true });
    expect(ed.value).toBe("b\nb\na\nc");
  });

  it.each([
    ["ts", "x;", "// x;"],
    ["python", "x", "# x"],
    ["lua", "x", "-- x"],
    ["html", "<b>", "<!-- <b> -->"],
    ["css", "a {}", "/* a {} */"],
    ["django", "{{ t }}", "{# {{ t }} #}"],
  ])("toggles a comment in %s", (lang, before, after) => {
    const ed = mount(before, lang);
    press("/", { ctrlKey: true });
    expect(ed.value).toBe(after);
    press("/", { ctrlKey: true });
    expect(ed.value).toBe(before);
  });
});
