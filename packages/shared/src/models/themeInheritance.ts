/**
 * Theme inheritance: a generated theme can extend a crafted built-in, a token
 * built-in, or another generated theme. It stores only its `overrides`; the
 * full theme is the base merged with them, recomputed on every load so a
 * change to the base flows through to everything built on it.
 */
import { craftedTheme } from "./craftedThemes.js";
import {
  applyThemeManageActionRows,
  CUSTOM_THEME_COLOR_LABELS,
  CUSTOM_THEME_COMPONENT_LABELS,
  CUSTOM_THEME_EXTRA_COLOR_LABELS,
  customThemeFromInput,
  defaultCustomThemeColors,
  isCustomThemeId,
  mergeDeep,
  normalizeCustomThemeRows,
  parseCustomThemeJson,
  type CustomTheme,
  type ThemeManageResult,
} from "./customTheme.js";
import { isCraftedThemeId, themeOption, isThemeId } from "./theme.js";
import { isTokenThemeId, tokenThemeSpec } from "./tokenThemes.js";

/** Bookkeeping fields that never take part in a merge or a diff. */
const META = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "origin",
  "extends",
  "overrides",
  "specVersion",
]);
const MAX_DEPTH = 6;

function isPlain(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** A theme as a spec with no bookkeeping, ready to merge or diff. */
export function themeAsSpec(theme: CustomTheme): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(JSON.parse(JSON.stringify(theme)) as Record<string, unknown>).filter(
      ([key]) => !META.has(key),
    ),
  );
}

/** Whether `ref` names something a theme can extend. */
export function isExtendableTheme(ref: unknown, themes: readonly CustomTheme[]): boolean {
  if (isCraftedThemeId(ref) || isTokenThemeId(ref)) return true;
  return isCustomThemeId(ref) && themes.some((t) => t.id === ref);
}

/** The full spec of an extendable theme, resolved through its own bases. */
export function themeBaseSpec(
  ref: unknown,
  themes: readonly CustomTheme[],
  seen: ReadonlySet<string> = new Set(),
): Record<string, unknown> | undefined {
  if (typeof ref !== "string" || seen.has(ref) || seen.size >= MAX_DEPTH) return undefined;
  if (isCraftedThemeId(ref)) return themeAsSpec(craftedTheme(ref)!);
  // Token data is colour-only; normalize it so derived colours are part of the base.
  if (isTokenThemeId(ref)) {
    return themeAsSpec(customThemeFromInput(tokenThemeSpec(ref), { fixContrast: false }));
  }
  const found = isCustomThemeId(ref) ? themes.find((t) => t.id === ref) : undefined;
  if (!found) return undefined;
  return themeAsSpec(materializeTheme(found, themes, new Set([...seen, ref])));
}

/**
 * What a spec changes relative to its base: leaves that differ, nested
 * objects recursed, and `null` for values the base has and the spec dropped.
 * Name and summary are always kept.
 */
export function diffThemeSpec(
  spec: Record<string, unknown>,
  base: Record<string, unknown>,
  top = true,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(spec)) {
    if (META.has(key) && top) continue;
    const prev = base[key];
    if (isPlain(value) && (isPlain(prev) || prev === undefined)) {
      const nested = diffThemeSpec(value, isPlain(prev) ? prev : {}, false);
      if (Object.keys(nested).length) out[key] = nested;
    } else if (JSON.stringify(value) !== JSON.stringify(prev)) {
      out[key] = value;
    }
  }
  for (const key of Object.keys(base)) {
    if (!(key in spec) && !(top && META.has(key)) && base[key] !== undefined) out[key] = null;
  }
  if (top) {
    if (typeof spec.name === "string") out.name = spec.name;
    if (typeof spec.summary === "string") out.summary = spec.summary;
  }
  return out;
}

/**
 * The theme with its base re-applied. A theme whose base is gone keeps its
 * last merged fields and loses the link.
 */
export function materializeTheme(
  theme: CustomTheme,
  themes: readonly CustomTheme[],
  seen: ReadonlySet<string> = new Set([theme.id]),
): CustomTheme {
  if (!theme.extends) return theme;
  const base = themeBaseSpec(theme.extends, themes, seen);
  if (!base) {
    const { extends: _e, overrides: _o, ...rest } = theme;
    return rest;
  }
  const overrides = theme.overrides ?? diffThemeSpec(themeAsSpec(theme), base);
  const merged = customThemeFromInput(
    {
      ...mergeDeep(base, overrides),
      extends: theme.extends,
      overrides,
      origin: theme.origin,
      createdAt: theme.createdAt,
      updatedAt: theme.updatedAt,
    },
    { id: theme.id, fixContrast: false },
  );
  return merged;
}

/** Links an edited theme to its base by recording only what differs from it. */
export function relinkTheme(theme: CustomTheme, themes: readonly CustomTheme[]): CustomTheme {
  if (!theme.extends) return theme;
  const base = themeBaseSpec(theme.extends, themes, new Set([theme.id]));
  if (!base) {
    const { extends: _e, overrides: _o, ...rest } = theme;
    return rest;
  }
  return { ...theme, overrides: diffThemeSpec(themeAsSpec(theme), base) };
}

/** A new editable theme that extends a built-in or generated theme ("Remix"). */
export function remixTheme(
  ref: unknown,
  themes: readonly CustomTheme[],
  now = new Date().toISOString(),
): CustomTheme | undefined {
  const base = themeBaseSpec(ref, themes);
  if (!base || typeof ref !== "string") return undefined;
  const baseName =
    typeof base.name === "string" ? base.name : isThemeId(ref) ? themeOption(ref).name : ref;
  const overrides = { name: `${baseName} remix`, summary: base.summary ?? "" };
  return materializeTheme(
    customThemeFromInput(
      { ...base, ...overrides, extends: ref, overrides },
      { taken: themes.map((t) => t.id), origin: "user", now, fixContrast: false },
    ),
    themes,
  );
}

const SECTION_LABELS: Record<string, string> = {
  colors: "",
  extraColors: "",
  layout: "Layout",
  type: "Type",
  motion: "Motion",
  effects: "Effects",
  code: "Code",
  components: "",
  accessibility: "Accessibility",
  palette: "Palette",
  variants: "Variant",
};

/** "paneAccent" → "pane accent". */
function words(key: string): string {
  return key.replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase();
}

/** A spec path in plain words: colors.accent → "Accent", layout.pane → "Layout: pane". */
function pathLabel(path: string[]): string {
  const [head, key, ...rest] = path;
  if (head === "colors" && key)
    return CUSTOM_THEME_COLOR_LABELS[key as keyof typeof CUSTOM_THEME_COLOR_LABELS] ?? words(key);
  if (head === "extraColors" && key) {
    return (
      CUSTOM_THEME_EXTRA_COLOR_LABELS[key as keyof typeof CUSTOM_THEME_EXTRA_COLOR_LABELS] ??
      words(key)
    );
  }
  if (head === "components" && key) {
    const label =
      CUSTOM_THEME_COMPONENT_LABELS[key as keyof typeof CUSTOM_THEME_COMPONENT_LABELS] ?? key;
    return `${label}: ${rest.map(words).join(" ")}`;
  }
  const section = SECTION_LABELS[head ?? ""] ?? words(head ?? "");
  const tail = [key, ...rest]
    .filter(Boolean)
    .map((k) => words(k!))
    .join(" ");
  return section ? `${section}: ${tail}` : tail;
}

function show(value: unknown): string {
  if (value === null || value === undefined) return "unset";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/**
 * What makes one theme different from another, in plain lines. With no
 * `against`, a theme is compared with what it extends, or else with the
 * engine's default colours for its scheme.
 */
export function explainThemeDifferences(
  theme: CustomTheme,
  themes: readonly CustomTheme[],
  against?: string,
): string {
  const ref = against ?? theme.extends;
  const base = ref
    ? themeBaseSpec(ref, themes, new Set([theme.id]))
    : themeAsSpec(
        customThemeFromInput(
          { name: "Default", scheme: theme.scheme, colors: defaultCustomThemeColors(theme.scheme) },
          { fixContrast: false },
        ),
      );
  if (!base) return `Cannot compare with ${String(ref)}: no such theme.`;
  const diff = diffThemeSpec(themeAsSpec(theme), base);
  delete diff.name;
  delete diff.summary;
  delete diff.refs;
  const lines: string[] = [];
  const walk = (value: unknown, path: string[]) => {
    if (isPlain(value)) {
      for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
      return;
    }
    const before = path.reduce<unknown>(
      (at, k) => (isPlain(at) ? (at as Record<string, unknown>)[k] : undefined),
      base,
    );
    lines.push(`- ${pathLabel(path)}: ${show(value)} (was ${show(before)})`);
  };
  walk(diff, []);
  const name = ref ? (typeof base.name === "string" ? base.name : ref) : "the default colours";
  if (!lines.length) return `${theme.name} looks the same as ${name}.`;
  const shown = lines.slice(0, 40);
  return `${theme.name} compared with ${name} (${lines.length} difference${lines.length === 1 ? "" : "s"}):\n${shown.join("\n")}${lines.length > shown.length ? `\n…and ${lines.length - shown.length} more` : ""}`;
}

/** Load-side normalizer for config.customThemes, with inheritance re-applied. */
export function normalizeCustomThemes(raw: unknown): CustomTheme[] {
  const rows = normalizeCustomThemeRows(raw);
  return rows.map((theme) => materializeTheme(theme, rows));
}

/** The manage_theme reducer, with `extends` on create and override-aware updates. */
export function applyThemeManageAction(
  themes: readonly CustomTheme[],
  args: Record<string, unknown>,
  now = new Date().toISOString(),
): ThemeManageResult {
  const spec = (() => {
    const raw = args.theme;
    if (isPlain(raw)) return raw;
    if (typeof raw !== "string") return undefined;
    try {
      const parsed = parseCustomThemeJson(raw);
      return isPlain(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  })();
  const action = args.action;
  if (action === "explain") {
    const theme = themes.find((t) => t.id === args.id || t.name === args.id);
    if (!theme)
      return {
        ok: false,
        output: `No generated theme ${String(args.id ?? "")}.`,
        themes: [...themes],
      };
    const against = typeof args.against === "string" && args.against ? args.against : undefined;
    return {
      ok: true,
      output: explainThemeDifferences(theme, themes, against),
      themes: [...themes],
    };
  }
  if (action === "create" && spec && typeof spec.extends === "string") {
    const base = themeBaseSpec(spec.extends, themes);
    if (!base) {
      return {
        ok: false,
        output: `Cannot extend ${spec.extends}: no such theme.`,
        themes: [...themes],
      };
    }
    const { extends: ref, ...overrides } = spec;
    const result = applyThemeManageActionRows(
      themes,
      { ...args, theme: { ...mergeDeep(base, overrides), extends: ref, overrides } },
      now,
    );
    return { ...result, themes: result.themes.map((t) => materializeTheme(t, result.themes)) };
  }
  if (action === "update" && spec) {
    const current = themes.find((t) => t.id === args.id || t.name === args.id);
    if (current?.extends) {
      const overrides = mergeDeep(current.overrides ?? {}, spec);
      const result = applyThemeManageActionRows(
        themes,
        { ...args, theme: { ...spec, overrides } },
        now,
      );
      return { ...result, themes: result.themes.map((t) => materializeTheme(t, result.themes)) };
    }
  }
  const result = applyThemeManageActionRows(themes, args, now);
  // Themes built on a changed or deleted theme are re-merged (or unlinked).
  return { ...result, themes: result.themes.map((t) => materializeTheme(t, result.themes)) };
}
