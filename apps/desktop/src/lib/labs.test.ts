import { describe, expect, it } from "vitest";
import { filterLabsFromMore, isLabsSection, LABS_SECTIONS, labsEnabled } from "./labs";
import { MORE_RAIL_SECTIONS, PRIMARY_RAIL_SECTIONS } from "./railNav";

const base = {
  saved: undefined,
  mode: "developer" as const,
  railDefaults: "current" as const,
  pinned: undefined,
  usedSections: [],
};

describe("labs", () => {
  it("keeps the core loop out of Labs", () => {
    for (const id of PRIMARY_RAIL_SECTIONS) expect(isLabsSection(id)).toBe(false);
    for (const id of ["automations", "project", "brain", "slack"]) {
      expect(isLabsSection(id)).toBe(false);
    }
    for (const id of LABS_SECTIONS) expect(MORE_RAIL_SECTIONS as readonly string[]).toContain(id);
  });

  it("starts a new install with Labs off", () => {
    expect(labsEnabled(base)).toBe(false);
  });

  it("keeps Labs on for installs already using it", () => {
    expect(labsEnabled({ ...base, railDefaults: "legacy" })).toBe(true);
    expect(labsEnabled({ ...base, mode: "swarm" })).toBe(true);
    expect(labsEnabled({ ...base, pinned: ["agents", "design"] })).toBe(true);
    expect(labsEnabled({ ...base, usedSections: ["agents", "games"] })).toBe(true);
    expect(labsEnabled({ ...base, pinned: ["agents", "automations"] })).toBe(false);
  });

  it("lets the saved setting win", () => {
    expect(labsEnabled({ ...base, saved: true })).toBe(true);
    expect(labsEnabled({ ...base, railDefaults: "legacy", saved: false })).toBe(false);
  });

  it("hides Labs from More unless on or open", () => {
    const more = ["design", "automations", "docker", "brain"] as const;
    expect(filterLabsFromMore(more, true)).toEqual([...more]);
    expect(filterLabsFromMore(more, false)).toEqual(["automations", "brain"]);
    expect(filterLabsFromMore(more, false, "docker")).toEqual(["automations", "docker", "brain"]);
  });
});
