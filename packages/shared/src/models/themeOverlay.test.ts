import { describe, expect, it } from "vitest";
import {
  branchGlobMatches,
  matchThemeOverlays,
  normalizeThemeOverlays,
  themeOverlayCss,
  type ThemeOverlay,
} from "./themeOverlay.js";
import { normalizeThemePreferences } from "./themePreferences.js";

const overlay = (over: Partial<ThemeOverlay> & { id: string }): ThemeOverlay => ({
  name: over.id,
  when: {},
  patch: {},
  ...over,
});

describe("normalizeThemeOverlays", () => {
  it("keeps valid overlays and drops bad ids, hex and conditions", () => {
    const out = normalizeThemeOverlays([
      {
        id: "warn-main",
        name: "  Warn <b>on</b>\u0007 main  ",
        enabled: false,
        when: {
          workspace: "repo:web",
          branch: " main ",
          agentState: ["running", "bogus", "running", "error"],
          remote: true,
          scheme: "dark",
        },
        patch: { stripe: "#E5484D", frame: "f00", accent: "red;}body{display:none", topbar: 12 },
      },
      { id: "Bad Id", name: "x", when: {}, patch: {} },
      { id: "a".repeat(33), when: {}, patch: {} },
      { id: "warn-main", name: "duplicate", when: {}, patch: {} },
      { id: "x", when: { workspace: "nope:1", branch: "a b", scheme: "dim" }, patch: null },
      "not an object",
    ]);
    expect(out).toEqual([
      {
        id: "warn-main",
        name: "Warn bon/b main",
        enabled: false,
        when: {
          workspace: "repo:web",
          branch: "main",
          agentState: ["running", "error"],
          remote: true,
          scheme: "dark",
        },
        patch: { stripe: "#e5484d", frame: "#ff0000" },
      },
      { id: "x", name: "Overlay", when: {}, patch: {} },
    ]);
  });

  it("caps names and the list", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `o${i}`, name: "n".repeat(60) }));
    const out = normalizeThemeOverlays(many);
    expect(out).toHaveLength(32);
    expect(out[0]!.name).toHaveLength(40);
    expect(normalizeThemeOverlays("nope")).toEqual([]);
  });

  it("is part of theme preferences", () => {
    const prefs = normalizeThemePreferences({
      overlays: [{ id: "a", name: "A", when: { branch: "main" }, patch: { stripe: "#e5484d" } }],
    });
    expect(prefs?.overlays).toEqual([
      { id: "a", name: "A", when: { branch: "main" }, patch: { stripe: "#e5484d" } },
    ]);
    expect(normalizeThemePreferences({ overlays: [{ id: "!" }] })).toBeUndefined();
  });
});

describe("branch globs", () => {
  it("matches whole names with * and ?", () => {
    expect(branchGlobMatches("main", "main")).toBe(true);
    expect(branchGlobMatches("main", "main-2")).toBe(false);
    expect(branchGlobMatches("release/*", "release/1.2")).toBe(true);
    expect(branchGlobMatches("release/*", "hotfix/1.2")).toBe(false);
    expect(branchGlobMatches("v?.x", "v2.x")).toBe(true);
    expect(branchGlobMatches("v?.x", "v2zx")).toBe(false);
    expect(branchGlobMatches("feat(a)+", "feat(a)+")).toBe(true);
  });
});

describe("matchThemeOverlays", () => {
  const list = [
    overlay({ id: "main", when: { branch: "main" } }),
    overlay({ id: "busy", when: { agentState: ["running", "waiting"] } }),
    overlay({ id: "web", when: { workspace: "repo:web", scheme: "dark" } }),
    overlay({ id: "off", enabled: false }),
    overlay({ id: "remote", when: { remote: true } }),
    overlay({ id: "local", when: { remote: false } }),
  ];

  it("requires every condition and keeps list order", () => {
    expect(
      matchThemeOverlays(list, {
        branch: "main",
        agentState: "running",
        workspaceKey: ["project:p", "repo:web"],
        scheme: "dark",
      }).map((o) => o.id),
    ).toEqual(["main", "busy", "web", "local"]);
    expect(
      matchThemeOverlays(list, {
        branch: "dev",
        agentState: "idle",
        workspaceKey: "repo:web",
        remote: true,
        scheme: "light",
      }).map((o) => o.id),
    ).toEqual(["remote"]);
    expect(matchThemeOverlays(list, { scheme: "dark" }).map((o) => o.id)).toEqual(["local"]);
    expect(matchThemeOverlays(undefined, { scheme: "dark" })).toEqual([]);
  });
});

describe("themeOverlayCss", () => {
  it("emits only overlay-scoped rules, later overlays after earlier ones", () => {
    const css = themeOverlayCss([
      overlay({
        id: "first",
        patch: { accent: "#3366ff", accent2: "#22aa88", topbar: "#202020", rail: "#fafafa" },
      }),
      overlay({ id: "second", patch: { frame: "#e5484d", stripe: "#e5484d" } }),
      overlay({ id: "hidden", enabled: false, patch: { accent: "#000000" } }),
    ]);
    const selectors = [...css.matchAll(/^([^\s{}][^{}]*) \{$/gm)].map((m) => m[1]);
    expect(selectors).toEqual([
      'html[data-theme][data-theme-overlay~="first"]',
      'html[data-theme][data-theme-overlay~="first"] .topbar',
      'html[data-theme][data-theme-overlay~="first"] .side-rail',
      'html[data-theme][data-theme-overlay~="second"] .topbar',
      'html[data-theme][data-theme-overlay~="second"] #root::after',
    ]);
    expect(css).toContain("--accent: #3366ff;");
    expect(css).toContain("--accent-ink: #ffffff;");
    expect(css).toContain("--accent-text: color-mix(in oklch, #3366ff 70%, var(--text));");
    expect(css).toContain("--accent-deep: color-mix(in oklch, #3366ff, black 14%);");
    expect(css).toContain("--brand-lo: #22aa88;");
    expect(css).toMatch(/\.topbar \{\n {2}background: #202020;\n {2}--text: #ffffff;/);
    expect(css).toMatch(/\.side-rail \{\n {2}background: #fafafa;\n {2}--text: #111111;/);
    expect(css).toContain("box-shadow: inset 0 -3px 0 #e5484d;");
    expect(css).toContain("z-index: var(--z-chrome);");
    expect(css).toContain("pointer-events: none;");
    expect(css).not.toContain("hidden");
  });

  it("never lets unvalidated values through", () => {
    const css = themeOverlayCss([
      {
        id: 'x"]{}body{display:none}[a="',
        name: "x",
        when: {},
        patch: { accent: "#fff" },
      },
      {
        id: "ok",
        name: "x",
        when: {},
        patch: { accent: "red;}body{display:none", stripe: "#e5484d" } as never,
      },
    ]);
    expect(css).not.toContain("display:none");
    expect(css).not.toContain("body");
    expect(css).toContain('[data-theme-overlay~="ok"] .topbar');
    expect(css).not.toContain("--accent:");
  });
});
