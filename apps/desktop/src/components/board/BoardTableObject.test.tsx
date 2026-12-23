import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BoardObject } from "@locus/shared";
import { BoardTableObject } from "./BoardTableObject";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const start: BoardObject = {
  id: "t",
  type: "table",
  x: 0,
  y: 0,
  w: 400,
  h: 200,
  text: "Tasks",
  table: {
    columns: [
      { id: "title", name: "Title", kind: "text" },
      { id: "status", name: "Status", kind: "status" },
    ],
    rows: [{ id: "r1", cells: { title: "First" } }],
  },
};

describe("BoardTableObject", () => {
  let host: HTMLDivElement;
  let root: Root;
  let latest: BoardObject;

  function Harness() {
    const [obj, setObj] = useState(start);
    latest = obj;
    return <BoardTableObject obj={obj} onChange={setObj} onSelect={() => undefined} />;
  }

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<Harness />));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function field() {
    return host.querySelector("td input") as HTMLInputElement;
  }

  function type(value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field(),
        value,
      );
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function key(name: string) {
    act(() => {
      field().dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
      );
    });
  }

  it("moves between cells with Tab and adds a row past the end", () => {
    act(() => (host.querySelector(".board-table-cell") as HTMLButtonElement).click());
    type("Renamed");
    key("Tab");
    expect(field().getAttribute("aria-label")).toBe("Status row 1");
    type("Done");
    key("Tab");
    expect(field().getAttribute("aria-label")).toBe("Title row 2");
    type("Second");
    key("Enter");
    expect(latest.table?.rows.map((row) => row.cells)).toMatchObject([
      { title: "Renamed", status: "Done" },
      { title: "Second" },
      {},
    ]);
  });

  it("drops an edit on Escape and deletes a row", () => {
    act(() => (host.querySelector(".board-table-cell") as HTMLButtonElement).click());
    type("Nope");
    key("Escape");
    expect(latest.table?.rows[0]?.cells.title).toBe("First");
    act(() => (host.querySelector('[aria-label="Delete row 1"]') as HTMLButtonElement).click());
    expect(latest.table?.rows).toEqual([]);
  });
});
