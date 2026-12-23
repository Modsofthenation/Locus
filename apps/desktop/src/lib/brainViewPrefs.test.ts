import { describe, expect, it } from "vitest";
import {
  BRAIN_VIEW_PREFS_KEY,
  loadBrainViewPrefs,
  rememberBrainInbox,
  saveBrainViewPrefs,
} from "./brainViewPrefs";

function memoryStorage(seed?: unknown) {
  const map = new Map<string, string>();
  if (seed !== undefined)
    map.set(BRAIN_VIEW_PREFS_KEY, typeof seed === "string" ? seed : JSON.stringify(seed));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

describe("brainViewPrefs", () => {
  it("opens on Knowledge for every repo", () => {
    const fresh = { view: "knowledge", repoKey: null };
    expect(loadBrainViewPrefs(memoryStorage())).toEqual(fresh);
    expect(loadBrainViewPrefs(memoryStorage("{nope"))).toEqual(fresh);
    expect(loadBrainViewPrefs(memoryStorage({ view: "sideways", repoKey: 4 }))).toEqual(fresh);
  });

  it("round-trips the view and repo", () => {
    const storage = memoryStorage();
    saveBrainViewPrefs({ view: "map", repoKey: "https://github.com/acme/api" }, storage);
    expect(loadBrainViewPrefs(storage)).toEqual({
      view: "map",
      repoKey: "https://github.com/acme/api",
    });
  });

  it("reads prefs saved by earlier builds", () => {
    const old = (segment: string) =>
      loadBrainViewPrefs(memoryStorage({ segment, repoKey: "/src/api", layout: "force" }));
    expect(old("inbox")).toEqual({ view: "review", repoKey: "/src/api" });
    expect(old("graph")).toEqual({ view: "knowledge", repoKey: "/src/api" });
  });

  it("opens Review next, and keeps the repo", () => {
    const storage = memoryStorage({ view: "map", repoKey: "/src/api" });
    rememberBrainInbox(storage);
    expect(loadBrainViewPrefs(storage)).toEqual({ view: "review", repoKey: "/src/api" });
  });
});
