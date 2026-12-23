import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyBoardChanges, diffBoard, type BoardChanges, type BoardDocument } from "@locus/shared";
import { api } from "@/lib/api";
import { HttpError } from "@/lib/net";
import { boardSnapshot, editBoard, flushBoard, forgetBoard, receiveBoard } from "./boardSync";

vi.mock("@/lib/api", () => ({ api: { patchBoard: vi.fn() } }));

const base: BoardDocument = {
  id: "b1",
  title: "Plan",
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
  objects: [
    { id: "a", type: "sticky", x: 0, y: 0, w: 160, h: 140, text: "A" },
    { id: "b", type: "sticky", x: 200, y: 0, w: 160, h: 140, text: "B" },
  ],
  comments: [],
};

/** A server that applies changes to its own copy, as the real one does. */
let server: BoardDocument;
let tick = 0;

function serverWrite(edit: (doc: BoardDocument) => BoardDocument): BoardDocument {
  tick += 1;
  server = { ...edit(server), updatedAt: new Date(1_600_000_000_000 + tick).toISOString() };
  return server;
}

function move(id: string, x: number): BoardChanges {
  return { add: [], patch: [{ id, set: { x } }], remove: [], comments: [] };
}

function rename(id: string, text: string) {
  return (doc: BoardDocument): BoardDocument => ({
    ...doc,
    objects: doc.objects.map((row) => (row.id === id ? { ...row, text } : row)),
  });
}

function local(id: string) {
  return boardSnapshot("b1")!.board.objects.find((row) => row.id === id);
}

describe("boardSync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    server = base;
    vi.mocked(api.patchBoard)
      .mockReset()
      .mockImplementation(async (_id, input) =>
        serverWrite((doc) => applyBoardChanges(doc, input.changes!)),
      );
    receiveBoard(base);
  });

  afterEach(() => {
    forgetBoard("b1");
    vi.useRealTimers();
  });

  it("sends only what changed, once the edits stop", async () => {
    editBoard("b1", move("a", 20));
    editBoard("b1", move("a", 40));
    expect(boardSnapshot("b1")?.status).toBe("saving");
    expect(api.patchBoard).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(api.patchBoard).toHaveBeenCalledTimes(1);
    expect(api.patchBoard).toHaveBeenCalledWith("b1", { changes: move("a", 40) });
    expect(boardSnapshot("b1")?.status).toBe("saved");
  });

  it("keeps an agent's edit and an unsaved edit to the same object", async () => {
    editBoard("b1", move("a", 40));
    receiveBoard(serverWrite(rename("a", "Agent text")));
    expect(local("a")).toMatchObject({ x: 40, text: "Agent text" });
    await vi.advanceTimersByTimeAsync(500);
    expect(server.objects[0]).toMatchObject({ x: 40, text: "Agent text" });
  });

  it("keeps edits made while a save is in flight, and saves them next", async () => {
    let answer!: () => void;
    vi.mocked(api.patchBoard).mockImplementationOnce(
      (_id, input) =>
        new Promise((resolve) => {
          const saved = serverWrite((doc) => applyBoardChanges(doc, input.changes!));
          answer = () => resolve(saved);
        }),
    );
    editBoard("b1", move("a", 40));
    await vi.advanceTimersByTimeAsync(500);
    editBoard("b1", move("b", 300));
    receiveBoard(server);
    expect(local("a")?.x).toBe(40);
    expect(local("b")?.x).toBe(300);
    answer();
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.objects.map((row) => row.x)).toEqual([40, 300]);
    expect(boardSnapshot("b1")?.status).toBe("saved");
  });

  it("retries after a dropped connection but not after a refusal", async () => {
    vi.mocked(api.patchBoard).mockRejectedValueOnce(new Error("offline"));
    editBoard("b1", move("a", 40));
    await vi.advanceTimersByTimeAsync(500);
    expect(boardSnapshot("b1")).toMatchObject({ status: "error", error: "offline" });
    await vi.advanceTimersByTimeAsync(4100);
    expect(server.objects[0]?.x).toBe(40);

    vi.mocked(api.patchBoard).mockRejectedValueOnce(new HttpError("Too large", 413));
    editBoard("b1", move("a", 60));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api.patchBoard).toHaveBeenCalledTimes(3);
    expect(local("a")?.x).toBe(60);
    await flushBoard("b1");
    expect(server.objects[0]?.x).toBe(60);
  });

  it("ignores a stale broadcast and leaves untouched objects as they were", () => {
    const newer = serverWrite(rename("a", "New"));
    const before = local("b");
    receiveBoard(newer);
    expect(local("b")).toBe(before);
    receiveBoard(base);
    expect(local("a")?.text).toBe("New");
    expect(diffBoard(newer, boardSnapshot("b1")!.board).patch).toEqual([]);
  });
});
