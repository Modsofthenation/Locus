import { describe, expect, it } from "vitest";
import { SubagentSlots } from "./subagentSlots.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("SubagentSlots", () => {
  it("lets shared helpers run together up to the limit", async () => {
    const slots = new SubagentSlots();
    const a = await slots.acquire("s", { limit: 2 });
    const b = await slots.acquire("s", { limit: 2 });
    expect(slots.count("s")).toBe(2);
    expect(slots.wouldWait("s", { limit: 2 })).toBe(true);
    let third: (() => void) | undefined;
    const pending = slots.acquire("s", { limit: 2 }).then((release) => (third = release));
    await tick();
    expect(third).toBeUndefined();
    a!();
    await pending;
    expect(third).toBeTypeOf("function");
    expect(slots.count("s")).toBe(2);
    b!();
    third!();
    expect(slots.has("s")).toBe(false);
  });

  it("keeps sessions independent", async () => {
    const slots = new SubagentSlots();
    const a = await slots.acquire("one", { limit: 1 });
    expect(slots.wouldWait("two", { limit: 1 })).toBe(false);
    const b = await slots.acquire("two", { limit: 1 });
    expect(slots.has("one") && slots.has("two")).toBe(true);
    a!();
    b!();
  });

  it("runs an exclusive helper alone", async () => {
    const slots = new SubagentSlots();
    const shared = await slots.acquire("s", { limit: 4 });
    let exclusive: (() => void) | undefined;
    const waiting = slots
      .acquire("s", { limit: 4, exclusive: true })
      .then((release) => (exclusive = release));
    await tick();
    expect(exclusive).toBeUndefined();
    shared!();
    await waiting;
    expect(exclusive).toBeTypeOf("function");
    expect(slots.wouldWait("s", { limit: 4 })).toBe(true);
    let after: (() => void) | undefined;
    const next = slots.acquire("s", { limit: 4 }).then((release) => (after = release));
    await tick();
    expect(after).toBeUndefined();
    exclusive!();
    await next;
    expect(after).toBeTypeOf("function");
    after!();
    expect(slots.has("s")).toBe(false);
  });

  it("gives up when the signal aborts while waiting", async () => {
    const slots = new SubagentSlots();
    const held = await slots.acquire("s", { limit: 1 });
    const abort = new AbortController();
    const waiting = slots.acquire("s", { limit: 1, signal: abort.signal });
    abort.abort();
    await expect(waiting).resolves.toBeUndefined();
    expect(slots.count("s")).toBe(1);
    held!();
    expect(slots.has("s")).toBe(false);
  });

  it("ignores a second release", async () => {
    const slots = new SubagentSlots();
    const a = await slots.acquire("s", { limit: 2 });
    const b = await slots.acquire("s", { limit: 2 });
    a!();
    a!();
    expect(slots.count("s")).toBe(1);
    b!();
  });
});
