# Themes

Locus themes are validated data, never raw CSS. One engine
(`packages/shared/src/models/customTheme.ts`) compiles a theme spec into CSS
scoped to `[data-theme="<id>"]`. The same spec format is used by the
**Generated** editor, the AI generator, the `manage_theme` agent tool and
theme packs.

## Kinds of built-in theme

| Kind | Where it lives | Remix / extend |
|---|---|---|
| Hand-written | `apps/desktop/src/index.css`, `styles/themeStyles.css` | Remix copies the colours |
| Token data | `packages/shared/src/models/tokenThemeData.ts` (75 colour-only themes such as Nord) | Yes |
| Crafted | `packages/shared/src/models/craftedThemes.ts` (62 themes compiled from specs) | Yes |

Token themes compile to the same CSS blocks they used to be. The desktop app
installs token and crafted CSS once at startup (`ensureCraftedThemeCss`).

## Spec reference

Only `name` and either `colors` (`bg`, `text`, `accent` at least) or
`palette.seed` are needed. Everything else is optional. The full field list,
with every allowed value, is `CUSTOM_THEME_SPEC_GUIDE` (the text the AI
generator and `manage_theme` see).

```json
{
  "name": "Harbour",
  "scheme": "dark",
  "palette": { "seed": "#22c3d6", "harmony": "analogous" },
  "adaptive": true,
  "variants": { "light": { "colors": { "accent": "#0b6f7c" } } },
  "layout": { "background": "waves", "pane": "glass", "paneAccent": "gradient" },
  "components": {
    "modal": { "radius": 22, "shadow": "layered" },
    "button": { "radius": 999 }
  },
  "code": {
    "syntax": { "keyword": "#7fd4ff", "string": "#b5e48c" },
    "ansi": { "magenta": "#d06a92" },
    "diffAdd": "#6ee7a0",
    "diffDel": "#ff6e6e"
  },
  "effects": { "sheen": true }
}
```

- **`palette`** grows the whole palette from one seed colour and a harmony
  (`mono`, `analogous`, `complementary`, `split`, `triadic`). Colours you give
  in `colors` win over it. All palette maths (growing, mixing, mirroring for
  the other scheme, contrast repair) is done in OKLCH/OKLab
  (`packages/shared/src/models/colorSpace.ts`), so equal steps look equal and
  every hue gets an accent of the same perceived brightness. Contrast repair
  changes lightness only, so a repaired red stays the same red. In the editor, **Use the image's colours** picks the
  seed and backdrop colours from the backdrop image.
- **`layout.background`** includes fourteen drawn backdrops: `snow`, `fireworks`,
  `confetti`, `lights` (string lights), `hearts`, `bats`, `leaves`, `clovers`,
  `stars`, `bubbles`, `blizzard`, `pines`, `snowmen` and `santa`. They take up to four
  `backgroundColors`. `motion.backdrop: "fall"` scrolls a tiled pattern
  downwards in a seamless loop; backdrops that do not tile drift instead.
- **`adaptive`** makes one theme follow the system light/dark setting. The
  other scheme is regrown from the seed, or mirrored, and `variants.light` /
  `variants.dark` pin colours for either one. Adaptive themes can fill either
  slot of the light/dark pair.
- **`code`** themes syntax highlighting (`--syn-*` tokens), diff lines
  (`--diff-add`, `--diff-del`) and the terminal's 16 ANSI colours
  (`--ansi-*`). Give `{}` to derive all of them from the palette. Every theme
  built by the engine gets a matching ANSI palette, even without `code`.
- **`components`** sets radius (0–40, or 999 for a pill), border width, shadow,
  fill, text and border colour for one kind of component (`modal`, `composer`,
  `menu`, `button`, `input`, `bubble`, `sidebar`, `topbar`, `rail`), plus
  `hover`, `active`, `focus` and `disabled` states (each `fill`, `text`,
  `border`, `shadow`, `opacity`). Text on a state fill is picked or repaired
  for contrast. These win over `layout`.
- **`accessibility`**: `contrast` (`standard` = WCAG AA, `more` = AAA,
  `max`), `colorBlindSafe` (keeps success/danger, warning/danger, diff
  add/remove and terminal red/green apart under protanopia, deuteranopia and
  tritanopia) and `apca` (also holds text to APCA lightness contrast). See
  [Readability](#readability).
- **Status colours**: `colors` has `danger`, `ok`, `warn` and `info`. Each
  gets `--<status>`, a quiet fill `--<status>-subtle` (override with
  `extraColors.<status>Subtle`), `--<status>-text` (readable on the fill) and
  `--on-<status>` (ink on the solid colour). Hand-written themes get
  `color-mix()` fallbacks from `index.css`. Engine themes also get
  `--accent-hover` and `--accent-active`.
- **`extends`** builds on a crafted or token built-in, or on another generated
  theme. The theme stores only `overrides` (what differs), and is re-merged on
  every load, so changes to the base carry through. If the base is deleted the
  theme keeps its last look and loses the link. Remix in Settings → Appearance
  creates a linked theme; **Unlink** in the editor drops the link.

## Colour expressions

Any colour field (`colors`, `extraColors`, `layout.backgroundColors`, `code`,
`components` and `variants`) takes a colour expression instead of a hex. Expressions are
parsed by a fixed grammar (`colorExpr.ts`), never executed, and always resolve
to a 6-digit hex before reaching CSS.

```json
{
  "colors": { "accent": "#4fb3ff", "accent2": "rotate($accent, 150)" },
  "extraColors": {
    "link": "$accent2",
    "border": "mix($text, $bg, 0.12)",
    "selection": "alpha($accent, 30%)"
  },
  "components": { "button": { "hover": { "fill": "lighten($accent, 0.06)" } } }
}
```

Functions: `mix(a, b, w)`, `alpha(a, x[, over])`, `lighten`/`darken(a, x)`,
`saturate`/`desaturate(a, x)`, `rotate(a, deg)`, `complement(a)`,
`lightness`/`chroma`/`hue(a, v)`, `ink(a)` and `readable(a, bg[, ratio])`.
`$name` is any key of `colors` or `extraColors`.

The theme stores the resolved hex and records the expression in `refs` (path,
expression, last result). On every build an expression is re-resolved while
its field still holds the value it produced, so linked colours follow the
colours they name (through `extends` as well). Writing a different literal
into the field unlinks it. In adaptive `variants`, expressions resolve
against that scheme's colours.

## Readability

`themeReadabilityIssues()` checks text, muted and faint text on the page and
panes, accent ink, per-surface fills with their text, both ends of gradient
fills, syntax colours on the code block, ANSI colours on the terminal, diff
colours, and, for adaptive themes, the other scheme as well.
New input is repaired with `fixThemeReadability()`. **Fix contrast** in the
editor runs the same repair.

The targets depend on `accessibility.contrast`:

| Level | Text | Muted / faint | Accents, status, terminal |
|---|---|---|---|
| standard | 4.5 (APCA 75) | 4.5 (APCA 60) | 3 (APCA 45) |
| more | 7 (APCA 90) | 7 (APCA 75) | 4.5 (APCA 60) |
| max | 12 (APCA 95) | 9 (APCA 85) | 7 (APCA 70) |

APCA targets apply only with `accessibility.apca`. Component text and state
fills are checked as well. `themeColorVisionIssues()` reports pairs that are
too alike under colour blindness (ΔE OK below 0.1). It counts as a
readability issue, and is repaired, when `colorBlindSafe` is on. Otherwise the
editor and `manage_theme` show it as a warning.

Every engine theme also compiles:

- an `@media (prefers-contrast: more)` block with the palette repaired one
  level up and strong pane borders;
- an `@media (forced-colors: active)` block that drops decorative layers,
  gradient and outlined heading text, and shadows that carry meaning, and uses
  `Highlight` for focus.

## Spec versions

Themes carry `specVersion` (currently 2). `migrateThemeSpec()` upgrades older
specs on load (v1 → v2 moves `effects.lift` to `motion.hover: "lift"`; `info`
is derived when missing). Add a step to `SPEC_MIGRATIONS` in
`customTheme.ts` whenever a field changes shape.

## Packs, import and export

Settings → Appearance → theme packs (`themePack.ts`, `themeInterop.ts`):

- **Pack format v2.** Leaves shared by every flat variant go into a pack-level
  `base`, and each variant stores only what differs (`null` deletes a base
  field). A variant that extends another variant in the same pack is written
  as `"extends": "pack:<index>"` plus its overrides. Links to built-ins are
  kept. v1 packs still import.
- **Import from other apps:** VS Code colour themes (JSONC), TextMate
  `.tmTheme`, iTerm2 `.itermcolors`, Alacritty (TOML or YAML), Windows
  Terminal schemes and base16 YAML. Each is converted to a spec, then built and
  checked like any other.
- **Export:** a Locus pack, CSS custom properties (`--locus-*`), a Tailwind
  config, W3C design tokens, or a VS Code colour theme.

## Context overlays

`themePreferences.overlays` (`themeOverlay.ts`) are small patches on top of
whatever theme is active, built-in or generated: `accent`, `accent2`, a top
bar or rail fill, a window `frame` and a top-bar `stripe`. Each is switched
on by every condition it gives: a workspace (`project:` or `repo:` key), a
git branch glob (`main`, `release/*`), the selected session's agent state
(`running`, `waiting`, `error`, `idle`), whether the session runs on a worker,
and the light/dark scheme. Several can match at once; later ones win. The app
sets `data-theme-overlay` on `<html>`, and the overlay CSS only sets custom
properties and a few fixed rules from validated hex. Set them up under
Settings → Appearance → **Context overlays** (**Warn on main** adds a red
stripe and frame on `main`).

## The `manage_theme` tool

`applyThemeToolAction()` (`themeTool.ts`) backs the agent tool:

- `create` / `update` report which colours were adjusted for readability,
  anything still short, colour-blindness warnings and linked colours.
- `variations` makes 2–6 alternatives from a spec or theme, each with a different
  harmony, pane, backdrop and button style.
- `explain` lists, in plain words, how a theme differs from what it extends
  (or from `against`).
- `export` (`css`, `tailwind`, `tokens`, `vscode`, `pack`) and `import` (any
  of the formats above, from `text`).

## Choosing the active theme

`activeThemeRef()` picks, in order:

1. the current project's or repository's own theme
   (`themePreferences.workspaceThemes`);
2. the time-of-day schedule (`scheduleOn` with up to 8 `schedule` slots; each
   runs from its `HH:MM` until the next and wraps past midnight);
3. the light/dark pair when following the system;
4. the fixed pick (`theme`).

Choosing a theme by hand turns following the system and the schedule off, but
keeps the pair and the slots. Set all of this under Settings → Appearance →
**Automatic themes, schedules and workspace themes**.
