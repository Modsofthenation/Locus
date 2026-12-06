/**
 * The full manage_theme tool: the inheritance-aware reducer plus the actions
 * that need the interop and pack modules (export and import). Kept separate
 * so those modules can depend on the reducer without a cycle.
 */
import { type CustomTheme, type ThemeManageResult } from "./customTheme.js";
import { applyThemeManageAction, materializeTheme } from "./themeInheritance.js";
import {
  detectForeignTheme,
  importForeignTheme,
  themeToCssVariables,
  themeToDesignTokens,
  themeToTailwind,
  themeToVsCode,
} from "./themeInterop.js";
import { exportThemePack, importThemePack } from "./themePack.js";

export const THEME_EXPORT_FORMATS = ["css", "tailwind", "tokens", "vscode", "pack"] as const;
export type ThemeExportFormat = (typeof THEME_EXPORT_FORMATS)[number];

/** A theme written out for use outside Locus. */
export function exportTheme(
  theme: CustomTheme,
  format: ThemeExportFormat,
  themes: readonly CustomTheme[] = [theme],
): string {
  switch (format) {
    case "css":
      return themeToCssVariables(theme);
    case "tailwind":
      return themeToTailwind(theme);
    case "tokens":
      return themeToDesignTokens(theme);
    case "vscode":
      return themeToVsCode(theme);
    case "pack":
      return exportThemePack(theme.name, [theme], themes);
  }
}

/** manage_theme with every action, including export and import. */
export function applyThemeToolAction(
  themes: readonly CustomTheme[],
  args: Record<string, unknown>,
  now = new Date().toISOString(),
): ThemeManageResult {
  const list = [...themes];
  if (args.action === "export") {
    const theme = list.find((t) => t.id === args.id || t.name === args.id);
    if (!theme)
      return { ok: false, output: `No generated theme ${String(args.id ?? "")}.`, themes: list };
    const format = (THEME_EXPORT_FORMATS as readonly string[]).includes(String(args.format))
      ? (args.format as ThemeExportFormat)
      : undefined;
    if (!format) {
      return {
        ok: false,
        output: `format must be one of ${THEME_EXPORT_FORMATS.join(", ")}.`,
        themes: list,
      };
    }
    return { ok: true, output: exportTheme(theme, format, list), themes: list };
  }
  if (args.action === "import") {
    const text = typeof args.text === "string" ? args.text : "";
    if (!text.trim())
      return { ok: false, output: "Pass the theme file's text in `text`.", themes: list };
    const applyFlag = args.apply !== "false" && args.apply !== false;
    try {
      if (detectForeignTheme(text)) {
        const { spec, format } = importForeignTheme(text);
        const result = applyThemeManageAction(
          list,
          { action: "create", theme: spec, apply: applyFlag ? "true" : "false" },
          now,
        );
        return result.ok
          ? { ...result, output: `Imported a ${format} theme. ${result.output}` }
          : result;
      }
      const pack = importThemePack(
        text,
        list.map((t) => t.id),
        list,
      );
      const merged = [...list, ...pack.variants];
      const imported = pack.variants.map((t) => materializeTheme(t, merged));
      const first = imported[0]!;
      return {
        ok: true,
        output: `Imported ${imported.length} theme${imported.length === 1 ? "" : "s"} from ${pack.name}: ${imported.map((t) => `${t.name} (${t.id})`).join(", ")}.${applyFlag ? ` Applied ${first.name}.` : ""}`,
        themes: [...list, ...imported],
        ...(applyFlag ? { theme: first.id } : {}),
      };
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err), themes: list };
    }
  }
  return applyThemeManageAction(list, args, now);
}
