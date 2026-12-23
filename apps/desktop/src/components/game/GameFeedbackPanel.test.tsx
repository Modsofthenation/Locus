import type { GameBoothNote } from "@locus/shared";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GameFeedbackPanel } from "./GameFeedbackPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("lists open notes newest first and hands one over to replay, fix or finish", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const base = { at, seed: 0, tape: [] };
  const notes: GameBoothNote[] = [
    {
      id: "1",
      ...base,
      note: "stuck on the ledge",
      handle: "Ada",
      tape: ["Space@0+4"],
      build: "old",
    },
    { id: "2", ...base, note: "already fixed", done: true },
    { id: "3", ...base, note: "", score: 12, build: "now" },
  ];
  const calls = { replay: vi.fn(), fix: vi.fn(), done: vi.fn() };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      <GameFeedbackPanel
        notes={notes}
        build="now"
        onReplay={calls.replay}
        onFix={calls.fix}
        onDone={calls.done}
        onClose={() => undefined}
      />,
    ),
  );
  const rows = () => [...host.querySelectorAll("li")];
  const press = (row: Element, name: string) =>
    act(() => [...row.querySelectorAll("button")].find((b) => b.textContent === name)!.click());
  expect(rows()).toHaveLength(2);
  expect(rows()[0]!.textContent).toContain("Posted a score");
  expect(rows()[0]!.textContent).not.toContain("earlier version");
  expect(rows()[0]!.querySelector("button")!.disabled).toBe(true);
  expect(rows()[1]!.textContent).toContain("played an earlier version");
  press(rows()[1]!, "Replay");
  press(rows()[1]!, "Fix this");
  press(rows()[1]!, "Done");
  expect(calls.replay).toHaveBeenCalledWith(notes[0]);
  expect(calls.fix).toHaveBeenCalledWith(notes[0]);
  expect(calls.done).toHaveBeenCalledWith(notes[0], true);
  press(host, "Show done (1)");
  expect(rows()).toHaveLength(3);
  act(() => root.unmount());
  host.remove();
});
