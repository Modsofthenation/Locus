import {
  BOARD_TABLE_COLUMN_KINDS,
  addBoardTableColumn,
  addBoardTableRow,
  setBoardTableCell,
  type BoardObject,
  type BoardTable,
  type BoardTableColumn,
  type BoardTableColumnKind,
} from "@locus/shared";
import { useState, type KeyboardEvent } from "react";
import { MenuItem, MenuLabel, MenuSep, OverflowMenu } from "@/components/layout/OverflowMenu";
import { BoardWidgetTitle } from "./BoardWidgetTitle";

const KIND_NAME: Record<BoardTableColumnKind, string> = {
  text: "Text",
  status: "Status",
  person: "Person",
  date: "Date",
  number: "Number",
  select: "Select",
};

const STATUSES = ["To do", "In progress", "Blocked", "Done"];

type Cell = { row: number; col: number };

/** Values already used in a column, offered while typing. */
function suggestions(table: BoardTable, col: BoardTableColumn): string[] {
  const used = table.rows.map((row) => row.cells[col.id] ?? "").filter(Boolean);
  if (col.kind === "status") return Array.from(new Set([...STATUSES, ...used]));
  if (col.kind === "select" || col.kind === "person") return Array.from(new Set(used));
  return [];
}

export function BoardTableObject(props: {
  obj: BoardObject;
  onChange: (next: BoardObject, record?: boolean) => void;
  onSelect: () => void;
}) {
  const table = props.obj.table;
  const [edit, setEdit] = useState<Cell | null>(null);
  const [header, setHeader] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  if (!table) return <span className="board-obj-text">{props.obj.text || "Table"}</span>;
  const data = table;
  const listId = `board-cells-${props.obj.id}`;

  function patch(next: BoardTable) {
    props.onChange({ ...props.obj, table: next });
  }

  function saved(from: BoardTable = data): BoardTable {
    const row = edit && from.rows[edit.row];
    const col = edit && from.columns[edit.col];
    if (!row || !col || (row.cells[col.id] ?? "") === draft) return from;
    return setBoardTableCell(from, row.id, col.id, draft);
  }

  function open(cell: Cell, from: BoardTable = data) {
    const row = from.rows[cell.row];
    const col = from.columns[cell.col];
    if (!row || !col) {
      setEdit(null);
      return;
    }
    setEdit(cell);
    setDraft(row.cells[col.id] ?? "");
  }

  /** Save this cell and go to another one. Walking off the last row adds a row. */
  function step(cell: Cell) {
    let next = saved();
    if (cell.row >= next.rows.length) next = addBoardTableRow(next);
    if (next !== data) patch(next);
    open(cell, next);
  }

  function onCellKey(event: KeyboardEvent, at: Cell) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Tab") {
      event.preventDefault();
      const last = data.columns.length - 1;
      if (event.shiftKey) {
        if (at.col > 0) step({ ...at, col: at.col - 1 });
        else if (at.row > 0) step({ row: at.row - 1, col: last });
      } else if (at.col < last) step({ ...at, col: at.col + 1 });
      else step({ row: at.row + 1, col: 0 });
    } else if (event.key === "Enter") {
      event.preventDefault();
      step({ ...at, row: at.row + (event.shiftKey ? -1 : 1) });
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setEdit(null);
    }
  }

  function removeColumn(id: string) {
    patch({
      columns: data.columns.filter((row) => row.id !== id),
      rows: data.rows.map((row) => ({
        ...row,
        cells: Object.fromEntries(Object.entries(row.cells).filter(([key]) => key !== id)),
      })),
    });
  }

  function patchColumn(id: string, change: Partial<BoardTableColumn>) {
    patch({
      ...data,
      columns: data.columns.map((row) => (row.id === id ? { ...row, ...change } : row)),
    });
  }

  const editCol = edit ? data.columns[edit.col] : undefined;

  return (
    <div className="board-table">
      <BoardWidgetTitle
        icon="table"
        value={props.obj.text || "Table"}
        label="Table title"
        onSelect={props.onSelect}
        onChange={(text) => props.onChange({ ...props.obj, text })}
      />
      <div
        className="board-table-scroll board-widget-ui"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <table>
          <thead>
            <tr>
              <th className="board-table-index">#</th>
              {data.columns.map((col, i) => (
                <th key={col.id}>
                  {header === col.id ? (
                    <input
                      value={draft}
                      autoFocus
                      aria-label={`Column ${i + 1} name`}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.currentTarget.blur();
                      }}
                      onBlur={() => {
                        const name = draft.trim();
                        if (name && name !== col.name) patchColumn(col.id, { name });
                        setHeader(null);
                      }}
                    />
                  ) : (
                    <OverflowMenu
                      align="left"
                      className="board-column-menu"
                      toggleClassName="board-column-toggle"
                      ariaLabel={`${col.name} column`}
                      label={col.name}
                      onOpen={props.onSelect}
                    >
                      <MenuItem
                        onClick={() => {
                          setHeader(col.id);
                          setDraft(col.name);
                        }}
                      >
                        Rename
                      </MenuItem>
                      <MenuSep />
                      <MenuLabel>Kind</MenuLabel>
                      {BOARD_TABLE_COLUMN_KINDS.map((kind) => (
                        <MenuItem
                          key={kind}
                          active={col.kind === kind}
                          onClick={() => patchColumn(col.id, { kind })}
                        >
                          {KIND_NAME[kind]}
                        </MenuItem>
                      ))}
                      <MenuSep />
                      <MenuItem
                        danger
                        disabled={data.columns.length < 2}
                        onClick={() => removeColumn(col.id)}
                      >
                        Delete column
                      </MenuItem>
                    </OverflowMenu>
                  )}
                </th>
              ))}
              <th className="board-table-add">
                <button
                  type="button"
                  aria-label="Add column"
                  onClick={() => {
                    props.onSelect();
                    patch(addBoardTableColumn(data));
                  }}
                >
                  +
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, r) => (
              <tr key={row.id}>
                <td className="board-table-index">{r + 1}</td>
                {data.columns.map((col, c) => {
                  const value = row.cells[col.id] ?? "";
                  return (
                    <td key={col.id}>
                      {edit?.row === r && edit.col === c ? (
                        <input
                          // A new cell is a new field, so it takes focus.
                          key={`${r}:${c}`}
                          value={draft}
                          autoFocus
                          // An odd value in a date column stays visible as text.
                          type={
                            col.kind === "date" && (!draft || /^\d{4}-\d\d-\d\d$/.test(draft))
                              ? "date"
                              : "text"
                          }
                          inputMode={col.kind === "number" ? "decimal" : undefined}
                          list={editCol && suggestions(data, editCol).length ? listId : undefined}
                          aria-label={`${col.name} row ${r + 1}`}
                          onChange={(event) => setDraft(event.target.value)}
                          onKeyDown={(event) => onCellKey(event, { row: r, col: c })}
                          onBlur={() => {
                            const next = saved();
                            if (next !== data) patch(next);
                            setEdit((cur) => (cur?.row === r && cur.col === c ? null : cur));
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className={`board-table-cell kind-${col.kind}`}
                          data-status={
                            col.kind === "status" && value
                              ? value.toLowerCase().replace(/\s+/g, "-")
                              : undefined
                          }
                          aria-label={`${col.name} row ${r + 1}: ${value || "empty"}`}
                          onClick={() => {
                            props.onSelect();
                            open({ row: r, col: c });
                          }}
                        >
                          {value ? <span>{value}</span> : null}
                        </button>
                      )}
                    </td>
                  );
                })}
                <td className="board-table-add">
                  <button
                    type="button"
                    className="board-row-delete"
                    aria-label={`Delete row ${r + 1}`}
                    onClick={() => {
                      props.onSelect();
                      setEdit(null);
                      patch({ ...data, rows: data.rows.filter((other) => other.id !== row.id) });
                    }}
                  >
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {editCol ? (
          <datalist id={listId}>
            {suggestions(data, editCol).map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
        ) : null}
        <button
          type="button"
          className="board-table-add-row"
          aria-label="Add row"
          onClick={() => {
            props.onSelect();
            patch(addBoardTableRow(data));
          }}
        >
          + Row
        </button>
      </div>
    </div>
  );
}
