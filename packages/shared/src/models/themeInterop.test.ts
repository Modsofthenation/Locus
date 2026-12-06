import { describe, expect, it } from "vitest";
import { customThemeFromInput } from "./customTheme.js";
import {
  detectForeignTheme,
  importForeignTheme,
  parsePlist,
  parseToml,
  parseYaml,
  stripJsonComments,
  themeToCssVariables,
  themeToDesignTokens,
  themeToTailwind,
  themeToVsCode,
} from "./themeInterop.js";

const vscode = `// Tokyo-ish night, exported from VS Code
{
  "$schema": "vscode://schemas/color-theme",
  "name": "Harbour Night",
  "type": "dark",
  "colors": {
    "editor.background": "#1a1b26",
    "editor.foreground": "#c0caf5",
    "sideBar.background": "#16161e",
    "activityBar.background": "#13131a",
    "titleBar.activeBackground": "#16161e",
    "focusBorder": "#7aa2f780", /* translucent */
    "button.background": "#7aa2f7",
    "button.foreground": "#1a1b26",
    "editor.selectionBackground": "#ffffff20",
    "editorError.foreground": "#f7768e",
    "editorWarning.foreground": "#e0af68",
    "gitDecoration.addedResourceForeground": "#9ece6a",
    "terminal.ansiBlack": "#15161e",
    "terminal.ansiBrightMagenta": "#bb9af7ff",
  },
  "tokenColors": [
    { "settings": { "foreground": "#c0caf5", "background": "#1a1b26" } },
    { "scope": ["keyword", "storage.modifier"], "settings": { "foreground": "#bb9af7" } },
    { "scope": "keyword.control.flow", "settings": { "foreground": "#ff00ff" } },
    { "scope": "string, string.quoted", "settings": { "foreground": "#9ece6a" } },
    { "scope": "comment", "settings": { "foreground": "#565f89", "fontStyle": "italic" } },
    { "scope": "constant.numeric", "settings": { "foreground": "#ff9e64" } },
    { "scope": ["entity.name.function", "support.function"], "settings": { "foreground": "#7aa2f7" } },
    { "scope": "storage.type", "settings": { "foreground": "#2ac3de" } },
    { "scope": "meta.decorator", "settings": { "foreground": "#e0af68" } },
    { "scope": "variable.language", "settings": { "foreground": "#f7768e" } },
    { "scope": "meta.tag entity.other.attribute-name", "settings": { "foreground": "#73daca" } },
    { "scope": "markup.inserted", "settings": { "foreground": "#449dab" } },
  ],
}`;

const tmTheme = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>name</key>
  <string>Paper &amp; Ink</string>
  <key>settings</key>
  <array>
    <dict>
      <key>settings</key>
      <dict>
        <key>background</key><string>#FAF8F5</string>
        <key>foreground</key><string>#2B2B2B</string>
        <key>caret</key><string>#D33682</string>
        <key>selection</key><string>#E3DED4</string>
      </dict>
    </dict>
    <dict>
      <key>name</key><string>Comment</string>
      <key>scope</key><string>comment</string>
      <key>settings</key><dict><key>foreground</key><string>#8A8A8A</string></dict>
    </dict>
    <dict>
      <key>scope</key><string>keyword, storage</string>
      <key>settings</key><dict><key>foreground</key><string>#8B3A9E</string></dict>
    </dict>
    <dict>
      <key>scope</key><string>entity.name.function</string>
      <key>settings</key><dict><key>foreground</key><string>#1F5FA8</string></dict>
    </dict>
    <dict>
      <key>scope</key><string>string</string>
      <key>settings</key><dict><key>foreground</key><string>#3C7A2B</string></dict>
    </dict>
    <dict>
      <key>scope</key><string>markup.deleted</string>
      <key>settings</key><dict><key>foreground</key><string>#B3261E</string></dict>
    </dict>
  </array>
  <key>uuid</key><string>0E8D3E77-5A8C-4C69-9C44-4F7AE3C9C112</string>
</dict>
</plist>`;

function itermColor(r: number, g: number, b: number): string {
  return `<dict>
    <key>Alpha Component</key><real>1</real>
    <key>Blue Component</key><real>${b / 255}</real>
    <key>Color Space</key><string>sRGB</string>
    <key>Green Component</key><real>${g / 255}</real>
    <key>Red Component</key><real>${r / 255}</real>
  </dict>`;
}

const ansiRgb: Array<[number, number, number]> = [
  [0x28, 0x2c, 0x34],
  [0xe0, 0x6c, 0x75],
  [0x98, 0xc3, 0x79],
  [0xe5, 0xc0, 0x7b],
  [0x61, 0xaf, 0xef],
  [0xc6, 0x78, 0xdd],
  [0x56, 0xb6, 0xc2],
  [0xab, 0xb2, 0xbf],
  [0x5c, 0x63, 0x70],
  [0xff, 0x7a, 0x85],
  [0xb5, 0xe8, 0x90],
  [0xff, 0xd6, 0x8a],
  [0x7d, 0xc4, 0xff],
  [0xde, 0x95, 0xf5],
  [0x6f, 0xd0, 0xdb],
  [0xff, 0xff, 0xff],
];

const iterm = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
${ansiRgb.map((rgb, i) => `  <key>Ansi ${i} Color</key>\n  ${itermColor(...rgb)}`).join("\n")}
  <key>Background Color</key>
  ${itermColor(0x21, 0x25, 0x2b)}
  <key>Foreground Color</key>
  ${itermColor(0xab, 0xb2, 0xbf)}
  <key>Cursor Color</key>
  ${itermColor(0x52, 0x8b, 0xff)}
  <key>Selection Color</key>
  ${itermColor(0x3e, 0x44, 0x51)}
</dict>
</plist>`;

const alacritty = `# Alacritty colours
[colors.primary]
background = "#1d1f21"   # page
foreground = '#c5c8c6'

[colors.cursor]
text = "#1d1f21"
cursor = "#c5c8c6"

[colors.selection]
background = "#373b41"

[colors.normal]
black = "0x282a2e"
red = "#a54242"
green = "#8c9440"
yellow = "#de935f"
blue = "#5f819d"
magenta = "#85678f"
cyan = "#5e8d87"
white = "#707880"

[colors.bright]
black = "#373b41"
red = "#cc6666"
green = "#b5bd68"
yellow = "#f0c674"
blue = "#81a2be"
magenta = "#b294bb"
cyan = "#8abeb7"
white = "#c5c8c6"
`;

const windowsTerminal = JSON.stringify({
  name: "Campbell Light",
  background: "#FFFFFF",
  foreground: "#383A42",
  cursorColor: "#4078F2",
  selectionBackground: "#E5E5E6",
  black: "#383A42",
  red: "#E45649",
  green: "#50A14F",
  yellow: "#C18401",
  blue: "#0184BC",
  purple: "#A626A4",
  cyan: "#0997B3",
  white: "#FAFAFA",
  brightBlack: "#4F525E",
  brightRed: "#E06C75",
  brightGreen: "#98C379",
  brightYellow: "#E5C07B",
  brightBlue: "#61AFEF",
  brightPurple: "#C678DD",
  brightCyan: "#56B6C2",
  brightWhite: "#FFFFFF",
});

const base16 = `scheme: "Ocean"
author: "Chris Kempson (http://chriskempson.com)"
base00: "2b303b" # Default background
base01: "343d46"
base02: "4f5b66"
base03: "65737e"
base04: "a7adba"
base05: "c0c5ce"
base06: "dfe1e8"
base07: "eff1f5"
base08: "bf616a"
base09: "d08770"
base0A: "ebcb8b"
base0B: "a3be8c"
base0C: "96b5b4"
base0D: "8fa1b3"
base0E: "b48ead"
base0F: "ab7967"
`;

describe("foreign theme parsers", () => {
  it("strips JSONC comments and trailing commas but not slashes inside strings", () => {
    const text = stripJsonComments('{ "a": "http://x/*y*/", // c\n "b": [1, 2,], /* d */ }');
    expect(JSON.parse(text)).toEqual({ a: "http://x/*y*/", b: [1, 2] });
  });

  it("parses plists, TOML and YAML into plain values", () => {
    expect(
      parsePlist(
        "<plist><dict><key>a</key><real>0.5</real><key>b</key><array><true/><string>x &lt; y</string></array></dict></plist>",
      ),
    ).toEqual({ a: 0.5, b: [true, "x < y"] });
    expect(() => parsePlist("<plist><dict><key>a</key></plist>")).toThrow();
    expect(parseToml('[a.b]\nc = "#fff" # hex\nd = { e = "1", f = 2 }\n')).toEqual({
      a: { b: { c: "#fff", d: { e: "1", f: 2 } } },
    });
    expect(parseYaml("colors:\n  primary:\n    background: '#123456'\n  x: 1\ny: \"z\"\n")).toEqual(
      {
        colors: { primary: { background: "#123456" }, x: "1" },
        y: "z",
      },
    );
  });
});

describe("importForeignTheme", () => {
  it("reads a VS Code theme (JSONC) with workbench colours, ANSI and token scopes", () => {
    const { spec, format } = importForeignTheme(vscode, "harbour-color-theme.json");
    expect(format).toBe("vscode");
    expect(spec).toMatchObject({
      name: "Harbour Night",
      scheme: "dark",
      colors: {
        bg: "#1a1b26",
        text: "#c0caf5",
        surface: "#16161e",
        accent: "#7aa2f7",
        accentInk: "#1a1b26",
        danger: "#f7768e",
        warn: "#e0af68",
        ok: "#9ece6a",
      },
      extraColors: { rail: "#13131a", topbar: "#16161e", sidebar: "#16161e" },
      code: {
        syntax: {
          keyword: "#bb9af7",
          string: "#9ece6a",
          comment: "#565f89",
          number: "#ff9e64",
          function: "#7aa2f7",
          type: "#2ac3de",
          decorator: "#e0af68",
          builtin: "#f7768e",
          attribute: "#73daca",
        },
        ansi: { black: "#15161e", brightMagenta: "#bb9af7" },
        diffAdd: "#449dab",
      },
    });
    // A translucent selection is laid over the editor background, not made opaque white.
    const selection = (spec.extraColors as Record<string, string>).selection!;
    expect(selection).toMatch(/^#[0-9a-f]{6}$/);
    expect(selection).not.toBe("#ffffff");
    const theme = customThemeFromInput(spec);
    expect(theme.colors.bg).toBe("#1a1b26");
    expect(theme.name).toBe("Harbour Night");
  });

  it("reads a TextMate .tmTheme plist", () => {
    const { spec, format } = importForeignTheme(tmTheme, "paper.tmTheme");
    expect(format).toBe("textmate");
    expect(spec).toMatchObject({
      name: "Paper & Ink",
      scheme: "light",
      colors: { bg: "#faf8f5", text: "#2b2b2b", accent: "#1f5fa8", accent2: "#8b3a9e" },
      extraColors: { caret: "#d33682", selection: "#e3ded4" },
      code: {
        syntax: { comment: "#8a8a8a", keyword: "#8b3a9e", function: "#1f5fa8", string: "#3c7a2b" },
        diffDel: "#b3261e",
      },
    });
    expect(customThemeFromInput(spec).scheme).toBe("light");
  });

  it("reads iTerm2 .itermcolors with component floats", () => {
    const { spec, format } = importForeignTheme(iterm, "One_Dark.itermcolors");
    expect(format).toBe("iterm2");
    expect(spec).toMatchObject({
      name: "One Dark",
      scheme: "dark",
      colors: { bg: "#21252b", text: "#abb2bf", accent: "#61afef", danger: "#e06c75" },
      extraColors: {
        terminal: "#21252b",
        terminalText: "#abb2bf",
        terminalCursor: "#528bff",
        selection: "#3e4451",
      },
      code: { ansi: { black: "#282c34", blue: "#61afef", brightWhite: "#ffffff" } },
    });
    expect(Object.keys((spec.code as { ansi: object }).ansi)).toHaveLength(16);
  });

  it("reads Alacritty TOML", () => {
    const { spec, format } = importForeignTheme(alacritty, "tomorrow-night.toml");
    expect(format).toBe("alacritty");
    expect(spec).toMatchObject({
      name: "Tomorrow night",
      colors: { bg: "#1d1f21", text: "#c5c8c6" },
      extraColors: { terminalCursor: "#c5c8c6", selection: "#373b41" },
      code: {
        ansi: { black: "#282a2e", blue: "#5f819d", brightBlue: "#81a2be", brightWhite: "#c5c8c6" },
        diffAdd: "#8c9440",
        diffDel: "#a54242",
      },
    });
    expect((spec.colors as Record<string, string>).accent).toBe("#5f819d");
  });

  it("reads a Windows Terminal scheme, alone or inside settings.json", () => {
    const { spec, format } = importForeignTheme(windowsTerminal);
    expect(format).toBe("windows-terminal");
    expect(spec).toMatchObject({
      name: "Campbell Light",
      scheme: "light",
      colors: { bg: "#ffffff", text: "#383a42", accent: "#0184bc" },
      code: { ansi: { magenta: "#a626a4", brightMagenta: "#c678dd" } },
    });
    const settings = `{ "profiles": {}, "schemes": [${windowsTerminal}] }`;
    expect(importForeignTheme(settings, "settings.json").format).toBe("windows-terminal");
  });

  it("reads base16 YAML", () => {
    const { spec, format } = importForeignTheme(base16, "ocean.yaml");
    expect(format).toBe("base16");
    expect(spec).toMatchObject({
      name: "Ocean",
      scheme: "dark",
      colors: {
        bg: "#2b303b",
        surface: "#343d46",
        text: "#c0c5ce",
        muted: "#a7adba",
        accent: "#8fa1b3",
        accent2: "#b48ead",
      },
      code: {
        syntax: { keyword: "#b48ead", string: "#a3be8c", comment: "#65737e", function: "#8fa1b3" },
        ansi: { red: "#bf616a", brightWhite: "#eff1f5" },
      },
    });
  });

  it("leaves Locus JSON alone and rejects unknown or oversized input", () => {
    expect(detectForeignTheme('{"name":"Mine","colors":{"bg":"#000000"}}')).toBeUndefined();
    expect(
      detectForeignTheme('{"format":"locus-theme-pack","version":2,"variants":[]}'),
    ).toBeUndefined();
    expect(detectForeignTheme(vscode)).toBe("vscode");
    expect(detectForeignTheme("<plist><dict><key>a</key>")).toBeUndefined();
    expect(() => importForeignTheme("hello: world\n", "x.yaml")).toThrow(/Not a theme/);
    expect(() => importForeignTheme("")).toThrow(/empty/);
    expect(() => importForeignTheme(" ".repeat(10 * 1024 * 1024 + 1) + "{}")).toThrow(/too large/);
  });
});

describe("theme exports", () => {
  const theme = customThemeFromInput({
    name: "Harbour",
    scheme: "dark",
    colors: { bg: "#0f1720", text: "#e6edf3", accent: "#22c3d6" },
    extraColors: { codeBlock: "#111b26", terminalCursor: "#ffcc00" },
    code: { syntax: { keyword: "#7fd4ff" } },
  });

  it("writes CSS variables", () => {
    const css = themeToCssVariables(theme, "My App!");
    expect(css).toContain(":root {");
    expect(css).toContain("--my-app-bg: #0f1720;");
    expect(css).toContain(`--my-app-accent-ink: ${theme.colors.accentInk};`);
    expect(css).toContain("--my-app-code-block: #111b26;");
    expect(css).toContain("--my-app-syntax-keyword: ");
    expect(css).toContain("--my-app-ansi-bright-black: ");
    expect(css).toContain("--my-app-diff-add: ");
    expect(css).not.toContain("--my-app-sidebar:");
    expect(themeToCssVariables(theme)).toContain("--locus-text: #e6edf3;");
  });

  it("writes a Tailwind config module", () => {
    const js = themeToTailwind(theme);
    expect(js).toMatch(/export default \{/);
    const config = JSON.parse(
      js.slice(js.indexOf("export default ") + 15, js.lastIndexOf("}") + 1),
    ) as {
      theme: { extend: { colors: Record<string, unknown> } };
    };
    expect(config.theme.extend.colors).toMatchObject({
      bg: "#0f1720",
      accent: { DEFAULT: "#22c3d6", ink: theme.colors.accentInk, 2: theme.colors.accent2 },
      text: { DEFAULT: "#e6edf3" },
      "code-block": "#111b26",
      ansi: { "bright-black": expect.stringMatching(/^#/) },
    });
  });

  it("writes W3C design tokens", () => {
    const tokens = JSON.parse(themeToDesignTokens(theme)) as {
      color: Record<string, Record<string, unknown>>;
    };
    expect(tokens.color.bg).toEqual({ $type: "color", $value: "#0f1720" });
    expect(tokens.color.terminalCursor).toEqual({ $type: "color", $value: "#ffcc00" });
    expect(tokens.color.syntax!.keyword).toMatchObject({ $type: "color" });
    expect(tokens.color.diff!.add).toMatchObject({ $type: "color" });
  });

  it("round-trips through a VS Code theme, keeping page, text and accent", () => {
    const text = themeToVsCode(theme);
    const json = JSON.parse(text) as { type: string; tokenColors: unknown[] };
    expect(json.type).toBe("dark");
    expect(json.tokenColors.length).toBeGreaterThan(5);
    const { spec, format } = importForeignTheme(text, "harbour-color-theme.json");
    expect(format).toBe("vscode");
    const back = customThemeFromInput(spec);
    expect(back.name).toBe("Harbour");
    expect(back.scheme).toBe("dark");
    expect(back.colors.bg).toBe(theme.colors.bg);
    expect(back.colors.text).toBe(theme.colors.text);
    expect(back.colors.accent).toBe(theme.colors.accent);
    expect(back.colors.accent2).toBe(theme.colors.accent2);
    expect(back.colors.danger).toBe(theme.colors.danger);
    expect(back.code?.syntax?.keyword).toBe(theme.code?.syntax?.keyword);
  });
});
