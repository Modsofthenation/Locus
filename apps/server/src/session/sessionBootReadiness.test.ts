import { describe, expect, it } from "vitest";
import { sessionBootReadiness } from "./machineLifecycle.js";

describe("sessionBootReadiness", () => {
  it("hides clone / env / setup Sets behind session ids", () => {
    const bootSetupPending = new Set<string>();
    const ports = sessionBootReadiness({
      cloned: new Set(["ready"]),
      cloneInflight: new Map([["cloning", 1]]),
      envApplied: new Set(["env"]),
      bootSetupPending,
    });
    expect(ports.repoClonePending("ready", true)).toBe(false);
    expect(ports.repoClonePending("missing", true)).toBe(true);
    expect(ports.repoClonePending("missing", false)).toBe(false);
    expect(ports.cloneInflight("cloning")).toBe(true);
    expect(ports.cloneInflight("ready")).toBe(false);
    expect(ports.envOrSetupPending("env")).toBe(true);
    ports.markSetupPending("setup");
    expect(bootSetupPending.has("setup")).toBe(true);
    expect(ports.envOrSetupPending("setup")).toBe(true);
    ports.clearSetupPending("setup");
    expect(ports.envOrSetupPending("setup")).toBe(false);
  });
});
