import { describe, expect, it } from "vitest";
import {
  customThemeCss,
  customThemeFromInput,
  normalizeThemeBackdrop,
  type CustomTheme,
} from "./customTheme.js";
import { activeThemeRef, normalizeThemePreferences } from "./themePreferences.js";
import { materializeTheme, themeAsSpec } from "./themeInheritance.js";
import { exportThemePack, importThemePack, mergeThemeSpec } from "./themePack.js";

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMkoAAAAASUVORK5CYII=";

describe("theme packs", () => {
  it("round-trips palettes, component overrides, effects, and embedded raster assets", () => {
    const dark = customThemeFromInput({
      name: "Porcelain night",
      scheme: "dark",
      base: "porcelain",
      backdrop: png,
      extraColors: { terminal: "#111122", terminalText: "#ffeedd", codeBlock: "#112233" },
    });
    const light = customThemeFromInput({
      name: "Porcelain day",
      scheme: "light",
      quietEffects: true,
    });
    const json = exportThemePack("Porcelain pair", [dark, light]);
    const pack = importThemePack(json, [dark.id]);
    expect(pack.name).toBe("Porcelain pair");
    expect(pack.variants).toMatchObject([
      { id: `${dark.id}-2`, backdrop: png, base: "porcelain", extraColors: dark.extraColors },
      { id: light.id, scheme: "light", quietEffects: true },
    ]);
    const css = customThemeCss(pack.variants[0]!, true);
    expect(css).toContain(`[data-theme="${dark.id}-2"][data-theme-draft]`);
    expect(css).toContain(`url("${png}")`);
    expect(css).toContain("--term-fg: #ffeedd");
    expect(css).toContain("background: #112233");
  });

  it("rejects unknown versions, filename URLs, unsafe image types, and packs over capacity", () => {
    expect(() =>
      importThemePack('{"format":"locus-theme-pack","version":3,"variants":[]}', []),
    ).toThrow(/version/);
    expect(() =>
      importThemePack(
        JSON.stringify({ name: "Remote", backdrop: "https://example.com/a.png" }),
        [],
      ),
    ).toThrow(/backdrop/);
    expect(normalizeThemeBackdrop("data:image/svg+xml;base64,PHN2Zz4=")).toBeUndefined();
    expect(normalizeThemeBackdrop(`${png}\n`)).toBeUndefined();
    expect(normalizeThemeBackdrop("data:image/png;base64,BBBBBBBBBBBBBBBB")).toBeUndefined();
    expect(() =>
      importThemePack(
        '{"name":"Overflow"}',
        Array.from({ length: 48 }, (_, i) => `custom-${i}`),
      ),
    ).toThrow(/space/);
  });
});

describe("theme pack families (version 2)", () => {
  const now = "2026-01-01T00:00:00.000Z";
  const shared = {
    layout: { radius: 14, pane: "glass", background: "waves" },
    type: { font: "grotesk", scale: 1.05 },
    effects: { sheen: true },
  };
  const night = customThemeFromInput(
    {
      name: "Harbour night",
      scheme: "dark",
      colors: { bg: "#0f1720", text: "#e6edf3", accent: "#22c3d6" },
      ...shared,
    },
    { now },
  );
  const day = customThemeFromInput(
    {
      name: "Harbour day",
      scheme: "light",
      colors: { bg: "#f7fafc", text: "#102030", accent: "#0b6f7c" },
      ...shared,
      effects: { sheen: true, noise: true },
    },
    { taken: [night.id], now },
  );
  /** A generated theme that extends `base` with the given overrides. */
  function child(base: CustomTheme, overrides: Record<string, unknown>, all: CustomTheme[]) {
    return materializeTheme(
      customThemeFromInput(
        { ...themeAsSpec(base), ...overrides, extends: base.id, overrides },
        { taken: all.map((t) => t.id), now, fixContrast: false },
      ),
      all,
    );
  }
  const dusk = child(night, { name: "Harbour dusk", colors: { accent: "#ff8a3d" } }, [night, day]);
  const ember = child(dusk, { name: "Harbour ember", layout: { radius: 4 } }, [night, day, dusk]);
  const nordish = materializeTheme(
    customThemeFromInput(
      {
        name: "Nordish",
        extends: "nord",
        overrides: { name: "Nordish", colors: { accent: "#ff5577" } },
      },
      { taken: [night.id, day.id, dusk.id, ember.id], now, fixContrast: false },
    ),
    [],
  );
  const all = [night, day, dusk, ember, nordish];

  it("stores shared fields once, links in-pack bases by index and keeps built-in links", () => {
    // Children come before their bases, so references point forwards.
    const json = exportThemePack("Harbour", [ember, dusk, night, day, nordish], all);
    const pack = JSON.parse(json) as {
      version: number;
      base: Record<string, unknown>;
      variants: Record<string, unknown>[];
    };
    expect(pack.version).toBe(2);
    expect(pack.base).toMatchObject({
      layout: { radius: 14, pane: "glass", background: "waves" },
      type: { font: "grotesk", scale: 1.05 },
      effects: { sheen: true },
    });
    expect(pack.base).not.toHaveProperty("name");
    expect(pack.base).not.toHaveProperty("colors.bg");
    expect(pack.variants[0]).toEqual({
      extends: "pack:1",
      overrides: { name: "Harbour ember", layout: { radius: 4 } },
    });
    expect(pack.variants[1]).toMatchObject({
      extends: "pack:2",
      overrides: { name: "Harbour dusk" },
    });
    expect(pack.variants[2]).toMatchObject({ name: "Harbour night", colors: { bg: "#0f1720" } });
    expect(pack.variants[2]).not.toHaveProperty("layout");
    expect(pack.variants[3]).toMatchObject({ effects: { noise: true } });
    expect(pack.variants[3]).not.toHaveProperty("effects.sheen");
    expect(pack.variants[4]).toMatchObject({ extends: "nord", overrides: { name: "Nordish" } });

    const taken = all.map((t) => t.id);
    const imported = importThemePack(json, taken.slice(0, 1));
    const [emberIn, duskIn, nightIn, dayIn, nordIn] = imported.variants;
    expect(imported.name).toBe("Harbour");
    expect(new Set(imported.variants.map((t) => t.id)).size).toBe(5);
    expect(nightIn!.id).not.toBe(night.id);
    expect(nightIn).toMatchObject({ colors: night.colors, layout: night.layout, type: night.type });
    expect(dayIn).toMatchObject({ colors: day.colors, layout: day.layout, effects: day.effects });
    expect(duskIn).toMatchObject({
      extends: nightIn!.id,
      colors: { ...night.colors, accent: "#ff8a3d" },
      layout: night.layout,
    });
    expect(emberIn).toMatchObject({
      extends: duskIn!.id,
      colors: { accent: "#ff8a3d", bg: "#0f1720" },
      layout: { ...night.layout, radius: 4 },
    });
    expect(nordIn).toMatchObject({ extends: "nord", colors: { accent: "#ff5577" } });
    expect(nordIn!.colors.bg).toBe(nordish.colors.bg);
  });

  it("flattens a theme whose generated base is not in the pack", () => {
    const pack = JSON.parse(exportThemePack("Solo", [dusk], all)) as {
      base?: unknown;
      variants: Record<string, unknown>[];
    };
    expect(pack.base).toBeUndefined();
    expect(pack.variants[0]).not.toHaveProperty("extends");
    const [theme] = importThemePack(JSON.stringify(pack), []).variants;
    expect(theme).toMatchObject({ colors: dusk.colors, layout: dusk.layout });
    expect(theme!.extends).toBeUndefined();
  });

  it("treats null in a variant as removing a base field, and rejects loops and bad links", () => {
    expect(mergeThemeSpec({ a: 1, b: { c: 2, d: 3 } }, { b: { c: null }, a: null })).toEqual({
      b: { d: 3 },
    });
    const pack = {
      format: "locus-theme-pack",
      version: 2,
      name: "Nulls",
      base: { layout: { radius: 20, pane: "glass" }, effects: { sheen: true } },
      variants: [
        {
          name: "Plain",
          colors: { bg: "#101010", text: "#f0f0f0", accent: "#ff8800" },
          effects: null,
        },
        { name: "Square", layout: { radius: null } },
      ],
    };
    const [plain, square] = importThemePack(JSON.stringify(pack), []).variants;
    expect(plain!.effects).toEqual({});
    expect(plain!.layout).toMatchObject({ radius: 20, pane: "glass" });
    expect(square!.layout.radius).toBeUndefined();
    expect(square!.layout.pane).toBe("glass");

    const loop = {
      ...pack,
      base: undefined,
      variants: [
        { extends: "pack:1", overrides: { name: "A" } },
        { extends: "pack:0", overrides: { name: "B" } },
      ],
    };
    expect(() => importThemePack(JSON.stringify(loop), [])).toThrow(/loop/);
    const missing = { ...loop, variants: [{ extends: "pack:5", overrides: { name: "A" } }] };
    expect(() => importThemePack(JSON.stringify(missing), [])).toThrow(/not in the pack/);
    const self = { ...loop, variants: [{ extends: "pack:0", overrides: { name: "A" } }] };
    expect(() => importThemePack(JSON.stringify(self), [])).toThrow(/not in the pack/);
    const badBackdrop = { ...pack, base: { backdrop: "https://example.com/a.png" } };
    expect(() => importThemePack(JSON.stringify(badBackdrop), [])).toThrow(/backdrop/);
  });

  it("still reads version 1 packs", () => {
    const v1 = JSON.stringify({
      format: "locus-theme-pack",
      version: 1,
      name: "Old pack",
      variants: [
        {
          name: "Old night",
          scheme: "dark",
          colors: night.colors,
          layout: night.layout,
          type: night.type,
          effects: night.effects,
          origin: "ai",
        },
      ],
    });
    const pack = importThemePack(v1, []);
    expect(pack.name).toBe("Old pack");
    expect(pack.variants[0]).toMatchObject({
      name: "Old night",
      origin: "user",
      colors: night.colors,
      layout: night.layout,
    });
  });
});

describe("system theme preferences", () => {
  it("clears invalid choices and keeps fixed selections and scheme-compatible system fallbacks", () => {
    const dark = customThemeFromInput({ name: "Dark accent", scheme: "dark" });
    const prefs = normalizeThemePreferences(
      {
        followSystem: true,
        light: dark.id,
        dark: dark.id,
        workspaceAccents: {
          "repo:my-repo": "abc",
          "project:my-project": "#f13030",
          "repo:bad": "url()",
          __proto__: "#ffffff",
        },
      },
      [dark],
    );
    expect(prefs).toEqual({
      followSystem: true,
      dark: dark.id,
      workspaceAccents: { "repo:my-repo": "#aabbcc", "project:my-project": "#f13030" },
    });
    expect(activeThemeRef("nord", prefs, false, [dark])).toBe("paper");
    expect(activeThemeRef("nord", prefs, true, [dark])).toBe(dark.id);
    expect(activeThemeRef("nord", prefs, true, [])).toBe("ember");
    expect(activeThemeRef("nord", { ...prefs, followSystem: false }, false, [dark])).toBe("nord");
  });
});
