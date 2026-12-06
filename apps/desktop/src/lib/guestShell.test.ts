import { describe, expect, it } from "vitest";
import { guestReadyForPreview, guestStartingShowsLogs } from "./guestShell";

describe("guest shell status helpers", () => {
  it("treats creating/booting/installing as starting", () => {
    expect(guestStartingShowsLogs("booting")).toBe(true);
    expect(guestStartingShowsLogs("installing")).toBe(true);
    expect(guestStartingShowsLogs("ready")).toBe(false);
    expect(guestStartingShowsLogs(undefined)).toBe(false);
  });

  it("treats running/ready/paused as preview-ready", () => {
    expect(guestReadyForPreview("running")).toBe(true);
    expect(guestReadyForPreview("paused")).toBe(true);
    expect(guestReadyForPreview("booting")).toBe(false);
  });
});
