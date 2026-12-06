import {
  customThemeFromInput,
  isCustomThemeId,
  MAX_CUSTOM_THEMES,
  normalizeThemeBackdrop,
  type CustomTheme,
} from "./customTheme.js";
import { diffThemeSpec, materializeTheme, themeAsSpec, themeBaseSpec } from "./themeInheritance.js";

const FORMAT = "locus-theme-pack";
const VERSION = 2;
const SUPPORTED_VERSIONS = new Set([1, 2]);
export const MAX_THEME_PACK_BYTES = 10 * 1024 * 1024;

/** `"extends": "pack:<index>"` names another variant of the same pack. */
const PACK_REF_RE = /^pack:(\d{1,3})$/;
/** Fields that never go into a pack's shared `base`. */
const NOT_SHARED = new Set(["name", "summary", "backdrop", "id", "createdAt", "updatedAt"]);

export interface ThemePack {
  name: string;
  variants: CustomTheme[];
}

type Row = Record<string, unknown>;

function isPlain(value: unknown): value is Row {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Leaves (and nested objects) that are equal in every spec. */
function sharedLeaves(specs: readonly Row[], top = true): Row {
  const [first, ...rest] = specs;
  if (!first) return {};
  const out: Row = {};
  for (const [key, value] of Object.entries(first)) {
    if (top && NOT_SHARED.has(key)) continue;
    if (!rest.every((spec) => key in spec)) continue;
    const values = specs.map((spec) => spec[key]);
    if (values.every(isPlain)) {
      const nested = sharedLeaves(values as Row[], false);
      if (Object.keys(nested).length) out[key] = nested;
    } else if (values.every((v) => JSON.stringify(v) === JSON.stringify(value))) {
      out[key] = value;
    }
  }
  return out;
}

/** Deep merge where `null` in the patch deletes the key. */
export function mergeThemeSpec(base: Row, patch: Row): Row {
  const out: Row = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete out[key];
      continue;
    }
    const prev = out[key];
    out[key] = isPlain(value) && isPlain(prev) ? mergeThemeSpec(prev, value) : value;
  }
  return out;
}

/** Every `null` removed, at any depth (a dropped key reads as "use the default"). */
function withoutNulls(row: Row): Row {
  return mergeThemeSpec({}, row);
}

/**
 * Writes a version 2 pack. A theme that extends another selected generated
 * theme is stored as `"extends": "pack:<index>"` plus its overrides; one that
 * extends a built-in keeps its link. When two or more variants stand alone,
 * the fields they share are stored once as `base` and each keeps only what
 * differs from it.
 */
export function exportThemePack(
  name: string,
  themes: readonly CustomTheme[],
  allThemes: readonly CustomTheme[] = themes,
): string {
  if (!themes.length || themes.length > MAX_CUSTOM_THEMES) {
    throw new Error(`Select between 1 and ${MAX_CUSTOM_THEMES} variants`);
  }
  const index = new Map<string, number>(themes.map((theme, i) => [theme.id, i]));
  const lookup = [...themes, ...allThemes.filter((t) => !index.has(t.id))];
  const flat: number[] = [];
  const variants: Row[] = themes.map((theme, i) => {
    const { id: _id, createdAt: _created, updatedAt: _updated, ...rest } = theme;
    const ref = theme.extends;
    const target = ref === undefined ? undefined : index.get(ref);
    if (ref && isCustomThemeId(ref) && target !== undefined && target !== i) {
      const overrides =
        theme.overrides ??
        diffThemeSpec(themeAsSpec(theme), themeBaseSpec(ref, lookup, new Set([theme.id])) ?? {});
      return { extends: `pack:${target}`, overrides };
    }
    if (ref && !isCustomThemeId(ref)) return rest;
    // A theme built on a generated theme that is not in the pack is written whole.
    flat.push(i);
    const { extends: _e, overrides: _o, ...whole } = rest;
    return whole;
  });

  let base: Row | undefined;
  if (flat.length >= 2) {
    const specs = flat.map((i) => themeAsSpec(themes[i]!));
    const shared = sharedLeaves(specs);
    if (Object.keys(shared).length) {
      base = shared;
      for (const [n, i] of flat.entries()) {
        const { origin } = themes[i]!;
        variants[i] = { ...diffThemeSpec(specs[n]!, shared), origin };
      }
    }
  }

  return JSON.stringify(
    {
      format: FORMAT,
      version: VERSION,
      name: name.trim().slice(0, 60) || "Locus themes",
      ...(base ? { base } : {}),
      variants,
    },
    null,
    2,
  );
}

/** Pack indexes each variant extends, with cycles and bad references rejected. */
function packOrder(variants: readonly Row[]): { refs: (number | undefined)[]; order: number[] } {
  const refs = variants.map((variant, i) => {
    const ref = variant.extends;
    if (typeof ref !== "string" || !ref.startsWith("pack:")) return undefined;
    const match = PACK_REF_RE.exec(ref);
    const target = match ? Number(match[1]) : NaN;
    if (!Number.isInteger(target) || target < 0 || target >= variants.length || target === i) {
      throw new Error(`Variant ${i + 1} extends a variant that is not in the pack`);
    }
    return target;
  });
  const order: number[] = [];
  const state = new Array<0 | 1 | 2>(variants.length).fill(0);
  const visit = (i: number) => {
    if (state[i] === 2) return;
    if (state[i] === 1) throw new Error("Theme pack variants extend each other in a loop");
    state[i] = 1;
    const target = refs[i];
    if (target !== undefined) visit(target);
    state[i] = 2;
    order.push(i);
  };
  for (let i = 0; i < variants.length; i += 1) visit(i);
  return { refs, order };
}

function checkBackdrop(spec: Row): void {
  if (spec.backdrop !== undefined && !normalizeThemeBackdrop(spec.backdrop)) {
    throw new Error("A backdrop is invalid or exceeds the size limit");
  }
}

/**
 * Reads a version 1 or 2 pack, or a single theme spec. Version 2 `base` is
 * merged into each standalone variant, `pack:<index>` links are pointed at
 * the new ids, and inherited themes are re-merged. `existing` lets a variant
 * keep a link to a generated theme the operator already has.
 */
export function importThemePack(
  text: string,
  taken: Iterable<string>,
  existing: readonly CustomTheme[] = [],
): ThemePack {
  if (text.length > MAX_THEME_PACK_BYTES) throw new Error("The theme pack is too large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("That is not valid JSON");
  }
  if (!isPlain(raw)) {
    throw new Error("Theme JSON must be an object");
  }
  const row = raw;
  const isPack = "format" in row || "variants" in row || "version" in row;
  if (
    isPack &&
    (row.format !== FORMAT ||
      typeof row.version !== "number" ||
      !SUPPORTED_VERSIONS.has(row.version))
  ) {
    throw new Error("Unsupported theme pack format or version");
  }
  const variants = isPack ? row.variants : [row];
  if (!Array.isArray(variants) || !variants.length || variants.length > MAX_CUSTOM_THEMES) {
    throw new Error(`Use between 1 and ${MAX_CUSTOM_THEMES} theme variants`);
  }

  const used = new Set(taken);
  if (used.size + variants.length > MAX_CUSTOM_THEMES) {
    throw new Error(
      `Only ${MAX_CUSTOM_THEMES} custom themes can be saved. Free space before importing this pack.`,
    );
  }
  for (const variant of variants) {
    if (!isPlain(variant)) throw new Error("Each theme variant must be an object");
  }
  const rows = variants as Row[];
  const v2 = isPack && row.version === 2;
  let base: Row = {};
  if (v2 && row.base !== undefined) {
    if (!isPlain(row.base)) throw new Error("The pack base must be an object");
    const {
      id: _i,
      extends: _e,
      overrides: _o,
      createdAt: _c,
      updatedAt: _u,
      ...shared
    } = row.base;
    base = withoutNulls(shared);
    checkBackdrop(base);
  }
  const { refs, order } = v2 ? packOrder(rows) : { refs: [], order: rows.map((_, i) => i) };

  const specs = rows.map((variant, i): Row => {
    const { id: _i, createdAt: _c, updatedAt: _u, ...spec } = variant;
    if (refs[i] !== undefined) {
      const overrides = isPlain(spec.overrides)
        ? spec.overrides
        : (({ extends: _e, ...rest }) => rest)(spec);
      return { overrides };
    }
    return v2 && spec.extends === undefined ? mergeThemeSpec(base, spec) : spec;
  });
  for (const spec of specs) checkBackdrop(isPlain(spec.overrides) ? spec.overrides : spec);

  // Ids follow the pack order, whatever order the variants are built in.
  const ids = specs.map((spec) => {
    const source = isPlain(spec.overrides) && !("name" in spec) ? spec.overrides : spec;
    const id = customThemeFromInput({ name: source.name }, { taken: used, fixContrast: false }).id;
    used.add(id);
    return id;
  });

  const built: CustomTheme[] = new Array<CustomTheme>(rows.length);
  const known = (): CustomTheme[] => [...existing, ...built.filter(Boolean)];
  for (const i of order) {
    const spec = specs[i]!;
    const target = refs[i];
    let theme: CustomTheme;
    if (target !== undefined) {
      const overrides = spec.overrides as Row;
      const parent = built[target]!;
      theme = customThemeFromInput(
        {
          ...mergeThemeSpec(themeAsSpec(parent), overrides),
          extends: parent.id,
          overrides,
        },
        { id: ids[i], origin: "user", fixContrast: false },
      );
    } else {
      theme = customThemeFromInput(
        { ...spec, origin: undefined },
        { id: ids[i], origin: "user", fixContrast: false },
      );
    }
    built[i] = materializeTheme(theme, known());
  }
  const all = known();
  const themes = built.map((theme) => materializeTheme(theme, all));
  return {
    name: (typeof row.name === "string" ? row.name.trim().slice(0, 60) : "") || themes[0]!.name,
    variants: themes,
  };
}
