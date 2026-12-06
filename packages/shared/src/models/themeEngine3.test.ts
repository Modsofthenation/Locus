import { describe, expect, it } from "vitest";
import {
  apcaContrast,
  cvdDistance,
  ensureContrast,
  hexToOklch,
  oklchToHex,
  simulateColorVision,
  wcagContrast,
} from "./colorSpace.js";
import { colorExprRefs, evalColorExpr, isColorExpr, resolveColorExprs } from "./colorExpr.js";
import {
  CUSTOM_THEME_SPEC_VERSION,
  customThemeCss,
  customThemeFromInput,
  deriveThemePalette,
  fixThemeReadability,
  migrateThemeSpec,
  themeColorVisionIssues,
  themeForScheme,
  themeReadabilityIssues,
  themeVariationSpecs,
} from "./customTheme.js";
import { applyThemeManageAction, explainThemeDifferences } from "./themeInheritance.js";
import { applyThemeToolAction } from "./themeTool.js";

const NOW = "2026-12-01T00:00:00.000Z";

describe("OKLCH colour", () => {
  it("round-trips and gamut-maps without shifting hue", () => {
    const [L, C, h] = hexToOklch("#3a7bd5");
    expect(oklchToHex(L, C, h)).toBe("#3a7bd5");
    // Far outside sRGB: keeps lightness and hue, loses chroma.
    const mapped = oklchToHex(0.7, 0.4, 30);
    const [mL, mC, mh] = hexToOklch(mapped);
    expect(mL).toBeCloseTo(0.7, 1);
    expect(mC).toBeLessThan(0.4);
    expect(Math.abs(mh - 30)).toBeLessThan(6);
  });

  it("matches APCA reference values", () => {
    expect(apcaContrast("#000000", "#ffffff")).toBeCloseTo(106, 0);
    expect(apcaContrast("#ffffff", "#000000")).toBeCloseTo(-107.9, 0);
    expect(apcaContrast("#777777", "#ffffff")).toBeGreaterThan(70);
  });

  it("flags red/green pairs that blur under colour blindness", () => {
    expect(cvdDistance("#d73a49", "#28a745").distance).toBeLessThan(0.1);
    expect(cvdDistance("#d55e00", "#0072b2").distance).toBeGreaterThan(0.15);
    expect(simulateColorVision("#ffffff", "deuteranopia")).toBe("#ffffff");
  });

  it("repairs contrast by lightness, keeping the hue", () => {
    const fixed = ensureContrast("#e05050", "#ffffff", 4.5);
    expect(wcagContrast(fixed, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(Math.abs(hexToOklch(fixed)[2] - hexToOklch("#e05050")[2])).toBeLessThan(8);
  });

  it("grows accents of equal perceived lightness whatever the hue", () => {
    const ls = ["#ffdd00", "#0033ff", "#00cc66", "#ff0066"].map(
      (seed) => hexToOklch(deriveThemePalette(seed, "dark").accent)[0],
    );
    expect(Math.max(...ls) - Math.min(...ls)).toBeLessThan(0.13);
  });
});

describe("colour expressions", () => {
  const look = (name: string) =>
    ({ bg: "#101010", text: "#f0f0f0", accent: "#ff8800", surface: "#181818" })[name];

  it("evaluates the fixed function set", () => {
    expect(evalColorExpr("$accent", look)).toBe("#ff8800");
    expect(evalColorExpr("mix($text, $bg, 0)", look)).toBe("#f0f0f0");
    expect(evalColorExpr("mix(#000, #fff, 100%)", look)).toBe("#ffffff");
    expect(evalColorExpr("alpha($accent, 0)", look)).toBe("#101010");
    expect(evalColorExpr("ink($accent)", look)).toBe("#111111");
    const lighter = evalColorExpr("lighten($accent, 0.1)", look)!;
    expect(hexToOklch(lighter)[0]).toBeGreaterThan(hexToOklch("#ff8800")[0]);
    expect(evalColorExpr("readable(#222222, $bg, 4.5)", look)).toMatch(/^#[0-9a-f]{6}$/);
    expect(colorExprRefs("mix($text, rotate($accent, 20), 0.5)").sort()).toEqual([
      "accent",
      "text",
    ]);
  });

  it("rejects anything outside the grammar", () => {
    for (const bad of [
      "red",
      "url(x)",
      "$accent; } body { display: none",
      "mix($a)",
      "evil($accent)",
      "#12345",
      "1.5",
      "x".repeat(200),
    ]) {
      expect(isColorExpr(bad)).toBe(false);
    }
    expect(evalColorExpr("$nothing", look)).toBeUndefined();
  });

  it("resolves chains and leaves cycles out", () => {
    const out = resolveColorExprs({ a: "$accent", b: "$a", c: "$d", d: "$c" }, (n) => look(n));
    expect(out).toEqual({ a: "#ff8800", b: "#ff8800" });
  });
});

describe("linked colours (refs)", () => {
  const spec = {
    name: "Linked",
    scheme: "dark",
    colors: { bg: "#111318", text: "#eceae4", accent: "#4fb3ff", accent2: "rotate($accent, 150)" },
    extraColors: { link: "$accent2", border: "mix($text, $bg, 0.2)" },
    components: { button: { hover: { fill: "lighten($accent, 0.06)" } } },
  };

  it("resolves expressions and remembers them", () => {
    const t = customThemeFromInput(spec, { now: NOW });
    expect(t.colors.accent2).toMatch(/^#[0-9a-f]{6}$/);
    expect(t.extraColors?.link).toBe(t.colors.accent2);
    expect(Object.keys(t.refs ?? {}).sort()).toEqual([
      "colors.accent2",
      "components.button.hover.fill",
      "extraColors.border",
      "extraColors.link",
    ]);
    expect(t.components?.button?.hover?.fill).toMatch(/^#/);
  });

  it("follows the colours it names on update, until overwritten", () => {
    const created = applyThemeManageAction([], { action: "create", theme: spec }, NOW).themes[0]!;
    const moved = applyThemeManageAction(
      [created],
      { action: "update", id: created.id, theme: { colors: { accent: "#ff5c8a" } } },
      NOW,
    ).themes[0]!;
    expect(moved.colors.accent2).not.toBe(created.colors.accent2);
    expect(moved.extraColors?.link).toBe(moved.colors.accent2);
    const pinned = applyThemeManageAction(
      [moved],
      { action: "update", id: moved.id, theme: { extraColors: { link: "#00ff99" } } },
      NOW,
    ).themes[0]!;
    expect(pinned.refs?.["extraColors.link"]).toBeUndefined();
    expect(pinned.extraColors?.link).not.toBe(pinned.colors.accent2);
  });

  it("stays stable when reloaded without contrast repair", () => {
    const t = customThemeFromInput(spec, { now: NOW });
    const again = customThemeFromInput(JSON.parse(JSON.stringify(t)), { fixContrast: false });
    expect(again.colors).toEqual(t.colors);
    expect(again.extraColors).toEqual(t.extraColors);
  });

  it("resolves expressions in adaptive variants against that scheme", () => {
    const t = customThemeFromInput(
      {
        ...spec,
        adaptive: true,
        variants: { light: { colors: { accent: "darken($accent, 0.1)" } } },
      },
      { now: NOW },
    );
    const light = themeForScheme(t, "light");
    expect(light.colors.accent).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("component states", () => {
  it("compiles hover, active, focus and disabled with readable ink", () => {
    const t = customThemeFromInput(
      {
        name: "States",
        colors: { bg: "#101114", text: "#f5f5f5", accent: "#f59e0b" },
        components: {
          button: {
            text: "#f5f5f5",
            border: "$accent",
            hover: { fill: "#fde68a", text: "#fef3c7" },
            active: { fill: "#b45309", shadow: "none" },
            disabled: { opacity: 0.4 },
          },
          input: { focus: { border: "#f59e0b", shadow: "glow" } },
        },
      },
      { now: NOW },
    );
    // A pale hover text on a pale hover fill is repaired.
    expect(wcagContrast(t.components!.button!.hover!.text!, "#fde68a")).toBeGreaterThanOrEqual(4.5);
    const css = customThemeCss(t);
    expect(css).toContain(":is(:hover, [data-theme-audit-hover]):not(:disabled");
    expect(css).toContain(':is(:active, [aria-pressed="true"])');
    expect(css).toContain(":focus-visible");
    expect(css).toContain("opacity: 0.4");
    expect(themeReadabilityIssues(t)).toEqual([]);
  });
});

describe("accessibility", () => {
  const base = {
    name: "Access",
    scheme: "light",
    colors: { bg: "#f4f1ea", text: "#3a3a3a", muted: "#7a776f", accent: "#d97706" },
  };

  it("holds text to the chosen contrast level", () => {
    const more = customThemeFromInput({ ...base, accessibility: { contrast: "more" } });
    expect(wcagContrast(more.colors.text, more.colors.bg)).toBeGreaterThanOrEqual(7);
    expect(wcagContrast(more.colors.muted, more.colors.bg)).toBeGreaterThanOrEqual(7);
    const max = customThemeFromInput({ ...base, accessibility: { contrast: "max" } });
    expect(wcagContrast(max.colors.text, max.colors.bg)).toBeGreaterThanOrEqual(12);
    expect(themeReadabilityIssues(max)).toEqual([]);
  });

  it("can hold text to APCA too", () => {
    const t = customThemeFromInput({ ...base, accessibility: { apca: true } });
    expect(Math.abs(apcaContrast(t.colors.text, t.colors.bg))).toBeGreaterThanOrEqual(75);
    expect(themeReadabilityIssues(t)).toEqual([]);
  });

  it("separates status, diff and terminal colours for colour blindness", () => {
    const risky = {
      ...base,
      colors: { ...base.colors, ok: "#2f8f46", danger: "#c0392b" },
      code: { diffAdd: "#2f8f46", diffDel: "#c0392b" },
    };
    const plain = customThemeFromInput(risky);
    expect(themeColorVisionIssues(plain).length).toBeGreaterThan(0);
    const safe = customThemeFromInput({ ...risky, accessibility: { colorBlindSafe: true } });
    expect(themeColorVisionIssues(safe)).toEqual([]);
    expect(themeReadabilityIssues(safe)).toEqual([]);
  });

  it("adds prefers-contrast and forced-colors blocks", () => {
    const css = customThemeCss(customThemeFromInput(base));
    expect(css).toContain("@media (prefers-contrast: more)");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain("outline: 2px solid Highlight");
  });
});

describe("status tokens and versions", () => {
  it("emits info and quiet status fills with readable text", () => {
    const t = customThemeFromInput({
      name: "S",
      colors: { bg: "#0f1115", text: "#eee", accent: "#7aa2f7" },
    });
    expect(t.colors.info).toMatch(/^#/);
    const css = customThemeCss(t);
    for (const token of [
      "--info:",
      "--danger-subtle:",
      "--ok-text:",
      "--on-warn:",
      "--accent-hover:",
    ]) {
      expect(css).toContain(token);
    }
    const subtle = /--danger-subtle: (#[0-9a-f]{6})/.exec(css)![1]!;
    const text = /--danger-text: (#[0-9a-f]{6})/.exec(css)![1]!;
    expect(wcagContrast(text, subtle)).toBeGreaterThanOrEqual(4.5);
  });

  it("migrates version 1 specs and stamps the current version", () => {
    const old = migrateThemeSpec({ name: "Old", effects: { lift: true } });
    expect(old.motion).toEqual({ hover: "lift" });
    expect((old.effects as Record<string, unknown>).lift).toBeUndefined();
    const t = customThemeFromInput({ name: "Old", effects: { lift: true } });
    expect(t.motion?.hover).toBe("lift");
    expect(t.specVersion).toBe(CUSTOM_THEME_SPEC_VERSION);
    // An already-current spec is left alone.
    expect(migrateThemeSpec({ specVersion: 2, effects: { lift: true } }).motion).toBeUndefined();
  });
});

describe("manage_theme tools", () => {
  const spec = {
    name: "Harbour",
    scheme: "dark",
    palette: { seed: "#22c3d6" },
    colors: { muted: "#333333" },
  };

  it("reports what it adjusted for readability", () => {
    const result = applyThemeManageAction([], { action: "create", theme: spec }, NOW);
    expect(result.ok).toBe(true);
    expect(result.output).toContain("Adjusted for readability: colors.muted #333333 →");
    expect(result.output).toContain("Contrast checks pass");
  });

  it("makes distinct variations", () => {
    expect(themeVariationSpecs(spec, 3)).toHaveLength(3);
    const result = applyThemeManageAction(
      [],
      { action: "variations", theme: spec, count: "4" },
      NOW,
    );
    expect(result.ok).toBe(true);
    expect(result.themes).toHaveLength(4);
    expect(new Set(result.themes.map((t) => t.palette?.harmony)).size).toBe(4);
    expect(result.theme).toBeUndefined();
  });

  it("explains differences in plain words", () => {
    const remix = applyThemeManageAction(
      [],
      {
        action: "create",
        theme: { extends: "nord", colors: { accent: "#ff8800" }, layout: { pane: "glass" } },
      },
      NOW,
    ).themes[0]!;
    const text = explainThemeDifferences(remix, [remix]);
    expect(text).toContain("- Accent: #ff8800");
    expect(text).toContain("Layout: pane: glass (was unset)");
    const viaTool = applyThemeManageAction([remix], { action: "explain", id: remix.id }, NOW);
    expect(viaTool.output).toBe(text);
  });

  it("exports and imports through the tool", () => {
    const made = applyThemeToolAction([], { action: "create", theme: spec }, NOW).themes;
    const vscode = applyThemeToolAction(made, {
      action: "export",
      id: made[0]!.id,
      format: "vscode",
    });
    expect(vscode.ok).toBe(true);
    const back = applyThemeToolAction(made, { action: "import", text: vscode.output }, NOW);
    expect(back.ok).toBe(true);
    expect(back.themes).toHaveLength(2);
    expect(back.output).toMatch(/^Imported a/);
    const css = applyThemeToolAction(made, { action: "export", id: made[0]!.id, format: "css" });
    expect(css.output).toContain("--locus-bg");
    expect(
      applyThemeToolAction(made, { action: "export", id: made[0]!.id, format: "pdf" }).ok,
    ).toBe(false);
  });

  it("keeps every crafted repair idempotent", () => {
    const t = customThemeFromInput(spec, { now: NOW });
    expect(fixThemeReadability(t).colors).toEqual(t.colors);
  });
});
