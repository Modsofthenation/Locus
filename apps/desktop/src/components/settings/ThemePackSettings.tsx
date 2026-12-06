import { useId, useState } from "react";
import {
  FOREIGN_THEME_EXTENSIONS,
  MAX_THEME_PACK_BYTES,
  customThemeFromInput,
  customThemeSlug,
  detectForeignTheme,
  exportThemePack,
  importForeignTheme,
  importThemePack,
  themeToCssVariables,
  themeToDesignTokens,
  themeToTailwind,
  themeToVsCode,
  type CustomTheme,
  type ThemePack,
} from "@locus/shared";
import { downloadTextFile } from "@/lib/chatExport";

type ExportFormat = "pack" | "css" | "tailwind" | "tokens" | "vscode";

const EXPORT_FORMATS: Record<
  ExportFormat,
  {
    label: string;
    file: (slug: string) => string;
    mime: string;
    write?: (t: CustomTheme) => string;
  }
> = {
  pack: {
    label: "Locus theme pack",
    file: () => "locus-theme-pack.json",
    mime: "application/json",
  },
  css: {
    label: "CSS variables",
    file: (slug) => `${slug}.css`,
    mime: "text/css",
    write: (theme) => themeToCssVariables(theme),
  },
  tailwind: {
    label: "Tailwind config",
    file: (slug) => `${slug}.tailwind.js`,
    mime: "text/javascript",
    write: themeToTailwind,
  },
  tokens: {
    label: "Design tokens",
    file: (slug) => `${slug}.tokens.json`,
    mime: "application/json",
    write: themeToDesignTokens,
  },
  vscode: {
    label: "VS Code theme",
    file: (slug) => `${slug}-color-theme.json`,
    mime: "application/json",
    write: themeToVsCode,
  },
};

export function ThemePackSettings({
  themes,
  onPreview,
}: {
  themes: readonly CustomTheme[];
  onPreview: (pack: ThemePack) => void;
}) {
  const formId = useId();
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [format, setFormat] = useState<ExportFormat>("pack");
  const [error, setError] = useState<string | null>(null);
  const selected = themes.filter((theme) => ids.includes(theme.id));
  const singleOnly = format !== "pack";

  /** A Locus theme or pack, or else a theme from another app. */
  function readPack(contents: string, filename?: string): ThemePack {
    const taken = themes.map(({ id }) => id);
    if (!detectForeignTheme(contents, filename)) {
      try {
        return importThemePack(contents, taken, themes);
      } catch (err) {
        // Not JSON at all: maybe a format the foreign reader can name the problem with.
        if (!(err instanceof Error) || err.message !== "That is not valid JSON") throw err;
      }
    }
    const { spec } = importForeignTheme(contents, filename);
    const theme = customThemeFromInput(spec, { taken, origin: "user" });
    return { name: theme.name, variants: [theme] };
  }

  function preview(contents: string, filename?: string) {
    try {
      onPreview(readPack(contents, filename));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the theme pack");
    }
  }

  async function openFile(file: File) {
    try {
      if (file.size > MAX_THEME_PACK_BYTES) throw new Error("The theme pack is too large");
      preview(await file.text(), file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the file");
    }
  }

  function download() {
    try {
      const target = EXPORT_FORMATS[format];
      const theme = selected[0];
      if (target.write) {
        if (!theme || selected.length !== 1) throw new Error("Select one theme for this format");
        downloadTextFile(
          target.write(theme),
          target.file(customThemeSlug(theme.name)),
          target.mime,
        );
      } else {
        downloadTextFile(exportThemePack(name, selected, themes), target.file(""), target.mime);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export the theme pack");
    }
  }

  return (
    <details className="theme-pack">
      <summary>Import and export theme packs</summary>
      <div className="theme-import">
        <div className="field">
          <label htmlFor={`${formId}-file`}>Open theme file</label>
          <input
            id={`${formId}-file`}
            type="file"
            accept={[...FOREIGN_THEME_EXTENSIONS, "application/json"].join(",")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void openFile(file);
              event.target.value = "";
            }}
          />
        </div>
        <div className="field">
          <label htmlFor={`${formId}-json`}>Or paste a theme</label>
          <textarea
            id={`${formId}-json`}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <p className="theme-editor-hint">
          Opens Locus themes and packs, and VS Code, TextMate, iTerm2, Alacritty, Windows Terminal
          and base16 themes.
        </p>
        <button
          type="button"
          className="btn small"
          disabled={!text.trim()}
          onClick={() => preview(text)}
        >
          Preview import
        </button>
      </div>
      {themes.length ? (
        <div className="theme-import">
          <div className="field">
            <label htmlFor={`${formId}-format`}>Export as</label>
            <select
              id={`${formId}-format`}
              value={format}
              onChange={(event) => setFormat(event.target.value as ExportFormat)}
            >
              {(Object.keys(EXPORT_FORMATS) as ExportFormat[]).map((key) => (
                <option key={key} value={key}>
                  {EXPORT_FORMATS[key].label}
                </option>
              ))}
            </select>
          </div>
          {singleOnly ? null : (
            <div className="field">
              <label htmlFor={`${formId}-name`}>Pack name</label>
              <input
                id={`${formId}-name`}
                maxLength={60}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          )}
          <div
            className="theme-pack-variants"
            role="group"
            aria-label={singleOnly ? "Theme to export" : "Variants to export"}
          >
            {themes.map((theme) => (
              <label key={theme.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(theme.id)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setIds((prev) =>
                      checked ? [...prev, theme.id] : prev.filter((id) => id !== theme.id),
                    );
                  }}
                />
                {theme.name} ({theme.scheme})
              </label>
            ))}
          </div>
          {singleOnly && selected.length > 1 ? (
            <p className="theme-editor-hint">Select one theme for this format.</p>
          ) : null}
          <button
            type="button"
            className="btn small"
            disabled={singleOnly ? selected.length !== 1 : !selected.length}
            onClick={download}
          >
            {singleOnly ? "Export theme" : "Export selected variants"}
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="theme-editor-error" role="alert">
          {error}
        </p>
      ) : null}
    </details>
  );
}
