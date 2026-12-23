import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { HttpError } from "@/lib/net";
import { useGameStudio } from "./useGameStudio";

vi.mock("@/lib/api", () => ({
  api: { workspaceFile: vi.fn(), saveWorkspaceFile: vi.fn() },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("useGameStudio", () => {
  let root: Root;
  let hook: ReturnType<typeof useGameStudio>;

  function Probe(props: { id: string }) {
    hook = useGameStudio(props.id, true);
    return null;
  }
  const show = (id: string) => act(async () => root.render(<Probe id={id} />));
  const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const written = () =>
    vi
      .mocked(api.saveWorkspaceFile)
      .mock.calls.map(([id, , body]) => [id, JSON.parse(body).extraFeel?.steer]);
  const steer = (value: number) =>
    act(() => hook.save({ ...hook.studio!, extraFeel: { steer: value } }));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(api.workspaceFile).mockReset().mockRejectedValue(new HttpError("missing", 404));
    vi.mocked(api.saveWorkspaceFile)
      .mockReset()
      .mockResolvedValue({} as never);
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it("writes a slider drag once, with its last value", async () => {
    await show("g1");
    for (const value of [10, 20, 30]) steer(value);
    expect(hook.studio?.extraFeel.steer).toBe(30);
    expect(written()).toEqual([]);
    await wait(500);
    expect(written()).toEqual([["g1", 30]]);
  });

  it("writes to the game it was changed in when another one is opened", async () => {
    await show("g1");
    steer(40);
    await show("g2");
    expect(written()).toEqual([["g1", 40]]);
  });

  it("says when a save failed and tries again", async () => {
    await show("g1");
    vi.mocked(api.saveWorkspaceFile).mockRejectedValueOnce(new Error("Disk is full"));
    steer(50);
    await wait(500);
    expect(hook.error).toContain("Disk is full");
    expect(hook.studio?.extraFeel.steer).toBe(50);
    await act(async () => hook.retry());
    expect(hook.error).toBeNull();
    expect(written().at(-1)).toEqual(["g1", 50]);
  });

  it("does not start empty when the record could not be read", async () => {
    vi.mocked(api.workspaceFile).mockRejectedValueOnce(new HttpError("Busy", 503));
    await show("g1");
    expect(hook.studio).toBeNull();
    expect(hook.error).toContain("Busy");
    await act(async () => hook.retry());
    expect(hook.studio).not.toBeNull();
    expect(hook.error).toBeNull();
  });
});
