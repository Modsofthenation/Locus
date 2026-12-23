/**
 * Generated themes: user-built or AI-built theme specs stored in config.
 *
 * A spec contains structured settings, including validated colours and raster
 * backdrops. customThemeCss() is the only place that turns a spec into CSS.
 */
import {
  apcaContrast,
  cvdDistance,
  deltaEOk,
  ensureContrast,
  hexToOklch,
  meetsContrast,
  mixOklab,
  oklchToHex,
  relativeLuminance,
  wcagContrast,
  type ContrastNeed,
} from "./colorSpace.js";
import { evalColorExpr, isColorExpr, resolveColorExprs } from "./colorExpr.js";
import type { ExtraToolDef } from "./mcp.js";
import { THEME_STYLES, isThemeId, type ThemeId, type ThemeStyle } from "./theme.js";

export const CUSTOM_THEME_PREFIX = "custom-";
export type CustomThemeId = `custom-${string}`;
/** A built-in theme id or a generated theme id. */
export type ThemeRef = ThemeId | CustomThemeId;

export const MAX_CUSTOM_THEMES = 48;
const CUSTOM_ID_RE = /^custom-[a-z0-9][a-z0-9-]{0,47}$/;
const HEX_RE = /^#[0-9a-f]{6}$/;

export const CUSTOM_THEME_FONTS = [
  "system",
  "outfit",
  "grotesk",
  "geometric",
  "rounded",
  "serif",
  "didone",
  "mono",
  "tech",
  "hand",
  "comic",
  "poster",
  "pixel",
  "humanist",
  "slab",
  "condensed",
  "elegant",
  "typewriter",
  "script",
  "blackletter",
] as const;
export type CustomThemeFont = (typeof CUSTOM_THEME_FONTS)[number];

export const CUSTOM_THEME_FONT_LABELS: Record<CustomThemeFont, string> = {
  system: "System UI",
  outfit: "Outfit",
  grotesk: "Grotesk",
  geometric: "Geometric",
  rounded: "Rounded",
  serif: "Book serif",
  didone: "Didone display",
  mono: "Monospace",
  tech: "Tech / HUD",
  hand: "Handwritten",
  comic: "Comic",
  poster: "Poster",
  pixel: "Pixel",
  humanist: "Humanist sans",
  slab: "Slab serif",
  condensed: "Condensed",
  elegant: "Elegant serif",
  typewriter: "Typewriter",
  script: "Script",
  blackletter: "Blackletter",
};

const FONT_STACKS: Record<CustomThemeFont, string> = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  outfit: '"Outfit", "Segoe UI", system-ui, sans-serif',
  grotesk: '"Helvetica Neue", "Inter", Arial, "Liberation Sans", sans-serif',
  geometric: 'Futura, "Century Gothic", "Jost", "Avenir Next", sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Nunito", "Varela Round", "Outfit", sans-serif',
  serif: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
  didone: 'Didot, "Bodoni 72", "Playfair Display", "Times New Roman", serif',
  mono: '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  tech: '"Rajdhani", "Eurostile", "Bahnschrift", "Arial Narrow", sans-serif',
  hand: '"Patrick Hand", "Segoe Print", "Bradley Hand", "Comic Neue", cursive',
  comic: '"Comic Neue", "Comic Sans MS", "Chalkboard SE", sans-serif',
  poster: '"Bangers", Impact, "Arial Black", sans-serif',
  pixel: '"Silkscreen", "Lucida Console", ui-monospace, monospace',
  humanist: '"Source Sans 3", "Gill Sans", Optima, "Segoe UI", sans-serif',
  slab: '"Zilla Slab", Rockwell, "Roboto Slab", Georgia, serif',
  condensed: '"Oswald", "Bebas Neue", "Arial Narrow", sans-serif-condensed, sans-serif',
  elegant: '"Cormorant Garamond", Garamond, "Times New Roman", serif',
  typewriter: '"Courier Prime", "American Typewriter", "Courier New", monospace',
  script: '"Pacifico", "Brush Script MT", cursive',
  blackletter: '"UnifrakturMaguntia", "Old English Text MT", serif',
};

/** Web fonts some presets need that index.html does not already load. */
const PRESET_WEB_FONTS: Partial<Record<CustomThemeFont, string>> = {
  humanist: "Source Sans 3",
  slab: "Zilla Slab",
  condensed: "Oswald",
  elegant: "Cormorant Garamond",
  typewriter: "Courier Prime",
  script: "Pacifico",
  blackletter: "UnifrakturMaguntia",
};

/**
 * A named web font (Google Fonts family) such as "Space Grotesk". Letters,
 * digits and single spaces only, so a name can never close a CSS string or a URL.
 */
const FONT_FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9 ]{0,47}$/;

export function normalizeFontFamily(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.replace(/["']/g, "").replace(/\s+/g, " ").trim();
  return FONT_FAMILY_RE.test(name) ? name : undefined;
}

/** Stylesheet URL that loads one Google Fonts family (regular weight; bold is synthesized). */
export function webFontHref(family: string): string | undefined {
  const name = normalizeFontFamily(family);
  if (!name) return undefined;
  return `https://fonts.googleapis.com/css2?family=${encodeURIComponent(name).replace(/%20/g, "+")}&display=swap`;
}

function fontStack(family: string | undefined, preset: CustomThemeFont | undefined): string {
  const fallback = FONT_STACKS[preset ?? "system"];
  return family ? `"${family}", ${fallback}` : fallback;
}

export const CUSTOM_THEME_BACKGROUNDS = [
  "solid",
  "gradient",
  "mesh",
  "dots",
  "grid",
  "lines",
  "diagonal",
  "grain",
  "aurora",
  "spotlight",
  "checker",
  "stripes",
  "crosshatch",
  "rings",
  "sunburst",
  "plaid",
  "zigzag",
  "waves",
  "halftone",
  "bricks",
  "snow",
  "fireworks",
  "confetti",
  "lights",
  "hearts",
  "bats",
  "leaves",
  "clovers",
  "stars",
  "bubbles",
  "blizzard",
  "pines",
  "snowmen",
  "santa",
] as const;
export type CustomThemeBackground = (typeof CUSTOM_THEME_BACKGROUNDS)[number];

export const CUSTOM_THEME_PANES = ["solid", "glass", "outline", "raised", "flat"] as const;
export type CustomThemePane = (typeof CUSTOM_THEME_PANES)[number];

export const CUSTOM_THEME_SHADOWS = ["none", "soft", "lifted", "hard", "glow", "layered"] as const;
export type CustomThemeShadow = (typeof CUSTOM_THEME_SHADOWS)[number];

export const CUSTOM_THEME_BORDER_STYLES = ["solid", "dashed", "double"] as const;
export type CustomThemeBorderStyle = (typeof CUSTOM_THEME_BORDER_STYLES)[number];

export const CUSTOM_THEME_CONTROL_SHAPES = ["match", "pill", "square"] as const;
export type CustomThemeControlShape = (typeof CUSTOM_THEME_CONTROL_SHAPES)[number];

export const CUSTOM_THEME_CASES = ["none", "upper", "lower"] as const;
export type CustomThemeCase = (typeof CUSTOM_THEME_CASES)[number];

export const CUSTOM_THEME_SIDEBARS = [
  "surface",
  "tinted",
  "accent",
  "inverted",
  "glass",
  "gradient",
] as const;
export type CustomThemeSidebar = (typeof CUSTOM_THEME_SIDEBARS)[number];

export const CUSTOM_THEME_BUBBLES = [
  "filled",
  "outline",
  "accent",
  "quote",
  "plain",
  "tail",
  "gradient",
  "glass",
] as const;
export type CustomThemeBubble = (typeof CUSTOM_THEME_BUBBLES)[number];

export const CUSTOM_THEME_BUTTONS = [
  "filled",
  "outline",
  "gradient",
  "glow",
  "soft",
  "depth",
  "brutal",
] as const;
export type CustomThemeButton = (typeof CUSTOM_THEME_BUTTONS)[number];

export const CUSTOM_THEME_DENSITIES = ["compact", "cozy", "spacious"] as const;
export type CustomThemeDensity = (typeof CUSTOM_THEME_DENSITIES)[number];

export const CUSTOM_THEME_TOPBARS = [
  "surface",
  "transparent",
  "glass",
  "accent",
  "gradient",
  "underline",
] as const;
export type CustomThemeTopbar = (typeof CUSTOM_THEME_TOPBARS)[number];

export const CUSTOM_THEME_BORDER_COLORS = ["line", "text", "accent", "accent2"] as const;
export type CustomThemeBorderColor = (typeof CUSTOM_THEME_BORDER_COLORS)[number];

export const CUSTOM_THEME_FOCUS_RINGS = ["accent", "thick", "glow", "dashed"] as const;
export type CustomThemeFocusRing = (typeof CUSTOM_THEME_FOCUS_RINGS)[number];

export const CUSTOM_THEME_SCROLLBARS = ["default", "thin", "accent"] as const;
export type CustomThemeScrollbar = (typeof CUSTOM_THEME_SCROLLBARS)[number];

export const CUSTOM_THEME_HEADING_STYLES = [
  "plain",
  "gradient",
  "underline",
  "highlight",
  "outline",
  "shadow",
  "boxed",
] as const;
export type CustomThemeHeadingStyle = (typeof CUSTOM_THEME_HEADING_STYLES)[number];

export const CUSTOM_THEME_LINK_STYLES = ["underline", "plain", "dotted", "highlight"] as const;
export type CustomThemeLinkStyle = (typeof CUSTOM_THEME_LINK_STYLES)[number];

export const CUSTOM_THEME_SPEEDS = ["instant", "fast", "normal", "relaxed", "slow"] as const;
export type CustomThemeSpeed = (typeof CUSTOM_THEME_SPEEDS)[number];

export const CUSTOM_THEME_EASINGS = ["standard", "smooth", "snappy", "bouncy", "linear"] as const;
export type CustomThemeEasing = (typeof CUSTOM_THEME_EASINGS)[number];

/** How a new chat message arrives. */
export const CUSTOM_THEME_ENTRANCES = [
  "none",
  "fade",
  "rise",
  "slide",
  "pop",
  "blur",
  "drop",
  "unfold",
  "flip",
] as const;
export type CustomThemeEntrance = (typeof CUSTOM_THEME_ENTRANCES)[number];

export const CUSTOM_THEME_HOVERS = ["none", "lift", "grow", "glow", "press", "shine"] as const;
export type CustomThemeHover = (typeof CUSTOM_THEME_HOVERS)[number];

/** Slow ambient motion on the backdrop pattern. */
export const CUSTOM_THEME_BACKDROP_MOTIONS = [
  "none",
  "drift",
  "pulse",
  "hue",
  "pan",
  "breathe",
  "sway",
  "fall",
] as const;
export type CustomThemeBackdropMotion = (typeof CUSTOM_THEME_BACKDROP_MOTIONS)[number];

/** A coloured edge on panes (composer, modals, menus). */
export const CUSTOM_THEME_PANE_ACCENTS = ["none", "top", "left", "gradient"] as const;
export type CustomThemePaneAccent = (typeof CUSTOM_THEME_PANE_ACCENTS)[number];

/** OpenType numeral style for the whole app. */
export const CUSTOM_THEME_NUMERALS = ["default", "tabular", "oldstyle", "slashed"] as const;
export type CustomThemeNumerals = (typeof CUSTOM_THEME_NUMERALS)[number];

/** Colour-wheel relationships for deriving a whole palette from one seed colour. */
export const CUSTOM_THEME_HARMONIES = [
  "mono",
  "analogous",
  "complementary",
  "split",
  "triadic",
] as const;
export type CustomThemeHarmony = (typeof CUSTOM_THEME_HARMONIES)[number];

export interface CustomThemePalette {
  /** Seed hex the palette grows from; it becomes the accent. */
  seed: string;
  harmony?: CustomThemeHarmony;
}

/** Syntax roles the code highlighter paints (see `.tok-*` in index.css). */
export const CUSTOM_THEME_SYNTAX_KEYS = [
  "keyword",
  "string",
  "comment",
  "number",
  "function",
  "type",
  "decorator",
  "builtin",
  "attribute",
] as const;
export type CustomThemeSyntaxKey = (typeof CUSTOM_THEME_SYNTAX_KEYS)[number];

/** The CSS token each syntax role sets: `--syn-<short>`. */
export const SYNTAX_TOKEN: Record<CustomThemeSyntaxKey, string> = {
  keyword: "kw",
  string: "str",
  comment: "cm",
  number: "num",
  function: "fn",
  type: "type",
  decorator: "dec",
  builtin: "bi",
  attribute: "attr",
};

/** The 16 terminal colours, named as xterm.js names them. */
export const CUSTOM_THEME_ANSI_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;
export type CustomThemeAnsiKey = (typeof CUSTOM_THEME_ANSI_KEYS)[number];

/** CSS token for an ANSI colour: brightBlack → --ansi-bright-black. */
export function ansiToken(key: CustomThemeAnsiKey): string {
  return `--ansi-${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

/** Colours for code, terminals and diffs. Anything left out is derived from the palette. */
export interface CustomThemeCode {
  syntax?: Partial<Record<CustomThemeSyntaxKey, string>>;
  ansi?: Partial<Record<CustomThemeAnsiKey, string>>;
  /** Added lines in diffs. */
  diffAdd?: string;
  /** Removed lines in diffs. */
  diffDel?: string;
}

/** Per-component overrides; values are validated numbers, enums and hex colours. */
export const CUSTOM_THEME_COMPONENTS = [
  "modal",
  "composer",
  "menu",
  "button",
  "input",
  "bubble",
  "sidebar",
  "topbar",
  "rail",
] as const;
export type CustomThemeComponentKey = (typeof CUSTOM_THEME_COMPONENTS)[number];

export const CUSTOM_THEME_COMPONENT_LABELS: Record<CustomThemeComponentKey, string> = {
  modal: "Dialogs",
  composer: "Composer",
  menu: "Menus",
  button: "Buttons",
  input: "Text fields",
  bubble: "Messages",
  sidebar: "Sidebar",
  topbar: "Top bar",
  rail: "Icon rail",
};

/** Interaction states a component can style. */
export const CUSTOM_THEME_COMPONENT_STATES = ["hover", "active", "focus", "disabled"] as const;
export type CustomThemeComponentState = (typeof CUSTOM_THEME_COMPONENT_STATES)[number];

/** How a component looks in one interaction state. Colours may be hex or colour expressions. */
export interface CustomThemeComponentStateStyle {
  fill?: string;
  /** Text colour; picked for contrast on the fill when left out. */
  text?: string;
  /** Border colour. */
  border?: string;
  shadow?: CustomThemeShadow;
  /** 0.3–1; mostly for disabled. */
  opacity?: number;
}

export interface CustomThemeComponentStyle extends Partial<
  Record<CustomThemeComponentState, CustomThemeComponentStateStyle>
> {
  /** Corner radius in px (0–40); 999 for a full pill. */
  radius?: number;
  /** Border width in px (0–4). */
  borderWidth?: number;
  shadow?: CustomThemeShadow;
  /** Fill colour; text on it is picked for contrast. */
  fill?: string;
  /** Text colour (kept readable on the fill). */
  text?: string;
  /** Border colour. */
  border?: string;
}

export type CustomThemeComponents = Partial<
  Record<CustomThemeComponentKey, CustomThemeComponentStyle>
>;

/** Colour overrides for one scheme of an adaptive theme. */
export interface CustomThemeVariant {
  colors?: Partial<CustomThemeColors>;
  extraColors?: CustomThemeExtraColors;
  code?: CustomThemeCode;
}

export const CUSTOM_THEME_COLOR_KEYS = [
  "bg",
  "surface",
  "raised",
  "overlay",
  "text",
  "muted",
  "faint",
  "accent",
  "accent2",
  "accentInk",
  "danger",
  "ok",
  "warn",
  "info",
] as const;
export type CustomThemeColorKey = (typeof CUSTOM_THEME_COLOR_KEYS)[number];
export type CustomThemeColors = Record<CustomThemeColorKey, string>;

export const CUSTOM_THEME_COLOR_LABELS: Record<CustomThemeColorKey, string> = {
  bg: "Page",
  surface: "Panes",
  raised: "Raised",
  overlay: "Overlay",
  text: "Text",
  muted: "Muted text",
  faint: "Faint text",
  accent: "Accent",
  accent2: "Second accent",
  accentInk: "Text on accent",
  danger: "Danger",
  ok: "Success",
  warn: "Warning",
  info: "Info",
};

/**
 * Optional colours for individual surfaces. Anything left out is derived from
 * the core palette; ink on filled surfaces is picked for contrast automatically.
 */
export const CUSTOM_THEME_EXTRA_COLOR_KEYS = [
  "border",
  "link",
  "heading",
  "selection",
  "focus",
  "rail",
  "sidebar",
  "topbar",
  "userBubble",
  "userBubbleText",
  "assistantBubble",
  "assistantBubbleText",
  "sidebarText",
  "codeBlock",
  "codeText",
  "terminal",
  "terminalText",
  "terminalCursor",
  "caret",
  "scrollbar",
  "dangerSubtle",
  "okSubtle",
  "warnSubtle",
  "infoSubtle",
] as const;
export type CustomThemeExtraColorKey = (typeof CUSTOM_THEME_EXTRA_COLOR_KEYS)[number];
export type CustomThemeExtraColors = Partial<Record<CustomThemeExtraColorKey, string>>;

export const CUSTOM_THEME_EXTRA_COLOR_LABELS: Record<CustomThemeExtraColorKey, string> = {
  border: "Borders",
  link: "Links",
  heading: "Headings",
  selection: "Text selection",
  focus: "Focus ring",
  rail: "Icon rail",
  sidebar: "Sidebar",
  topbar: "Top bar",
  userBubble: "Your messages",
  userBubbleText: "Your message text",
  assistantBubble: "Agent messages",
  assistantBubbleText: "Agent message text",
  sidebarText: "Sidebar text",
  codeBlock: "Code block",
  codeText: "Code text",
  terminal: "Terminal background",
  terminalText: "Terminal text",
  terminalCursor: "Terminal cursor",
  caret: "Text cursor",
  scrollbar: "Scrollbar thumb",
  dangerSubtle: "Error banners",
  okSubtle: "Success banners",
  warnSubtle: "Warning banners",
  infoSubtle: "Info banners",
};

/** The status colours that get a solid token, a quiet fill and readable inks. */
export const CUSTOM_THEME_STATUS_KEYS = ["danger", "ok", "warn", "info"] as const;
export type CustomThemeStatusKey = (typeof CUSTOM_THEME_STATUS_KEYS)[number];

export interface CustomThemeLayout {
  /** Corner radius for panes, in px (0–32). */
  radius?: number;
  controls?: CustomThemeControlShape;
  /** Pane and control border width, in px (0–4). */
  borderWidth?: number;
  borderStyle?: CustomThemeBorderStyle;
  shadow?: CustomThemeShadow;
  pane?: CustomThemePane;
  background?: CustomThemeBackground;
  sidebar?: CustomThemeSidebar;
  bubble?: CustomThemeBubble;
  button?: CustomThemeButton;
  /** Spacing scale for padding and gaps. */
  density?: CustomThemeDensity;
  topbar?: CustomThemeTopbar;
  /** Which colour pane and control borders use. */
  borderColor?: CustomThemeBorderColor;
  focusRing?: CustomThemeFocusRing;
  scrollbar?: CustomThemeScrollbar;
  /** Frosted-glass blur in px (0–40) for glass panes and top bars. */
  blur?: number;
  /** Max width of chat messages, in px (560–1200). */
  messageWidth?: number;
  /** Backdrop colours (1–4 hex) for gradient, mesh and aurora; default accent + accent2. */
  backgroundColors?: string[];
  /** Backdrop direction in degrees (0–360) for gradient, stripes and diagonal. */
  backgroundAngle?: number;
  /** Backdrop strength (0–1). Default 0.5. */
  backgroundIntensity?: number;
  /** Pattern size multiplier (0.5–4). Default 1. */
  patternScale?: number;
  /** Coloured edge on the composer, modals and menus. */
  paneAccent?: CustomThemePaneAccent;
}

export interface CustomThemeType {
  font?: CustomThemeFont;
  headingFont?: CustomThemeFont;
  headingCase?: CustomThemeCase;
  /** 300–900 in steps of 100. */
  headingWeight?: number;
  /** Heading letter spacing in em (-0.05–0.3). */
  headingTracking?: number;
  headingItalic?: boolean;
  /** Any Google Fonts family by name ("Space Grotesk"); overrides `font`. */
  fontFamily?: string;
  /** Any Google Fonts family by name; overrides `headingFont`. */
  headingFontFamily?: string;
  /** Code and terminal font preset. */
  monoFont?: CustomThemeFont;
  /** Any Google Fonts family by name; overrides `monoFont`. */
  monoFontFamily?: string;
  /** Type scale multiplier (0.85–1.3). */
  scale?: number;
  /** Body weight, 300–700 in steps of 100. */
  bodyWeight?: number;
  /** Body letter spacing in em (-0.03–0.1). */
  bodyTracking?: number;
  /** Chat line height (1.2–2). */
  lineHeight?: number;
  headingStyle?: CustomThemeHeadingStyle;
  links?: CustomThemeLinkStyle;
  /** Numeral style (tabular figures for tables, oldstyle for prose, slashed zero). */
  numerals?: CustomThemeNumerals;
}

export interface CustomThemeMotion {
  /** Overall UI animation speed. */
  speed?: CustomThemeSpeed;
  easing?: CustomThemeEasing;
  /** How new chat messages appear. */
  enter?: CustomThemeEntrance;
  /** Button hover effect. */
  hover?: CustomThemeHover;
  /** Ambient backdrop animation (needs a patterned backdrop). */
  backdrop?: CustomThemeBackdropMotion;
}

export interface CustomThemeEffects {
  scanlines?: boolean;
  vignette?: boolean;
  /** Buttons lift slightly on hover. Off under reduced motion. Same as motion.hover "lift". */
  lift?: boolean;
  /** Film-grain noise over the whole app. */
  noise?: boolean;
  /** Neon glow on headings and the primary button. */
  glow?: boolean;
  /** Red/cyan split on headings, like misregistered print or a CRT. */
  chromatic?: boolean;
  /** A thin accent frame around the whole window. */
  frame?: boolean;
  /** A soft diagonal light across panes. */
  sheen?: boolean;
}

export const MAX_THEME_BACKDROP_BYTES = 128 * 1024;

/** An embedded raster image. Restrict the data URL before writing it into CSS. */
export function normalizeThemeBackdrop(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > Math.ceil(MAX_THEME_BACKDROP_BYTES / 3) * 4 + 32
  ) {
    return undefined;
  }
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[0] !== value) return undefined;
  const [, format, data = ""] = match;
  const size = (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  if (data.length % 4 || size < 12 || size > MAX_THEME_BACKDROP_BYTES) return undefined;
  const header = atob(data.slice(0, 16));
  const valid =
    format === "png"
      ? header.startsWith("\x89PNG\r\n\x1a\n")
      : format === "jpeg"
        ? header.startsWith("\xff\xd8\xff")
        : header.startsWith("RIFF") && header.slice(8, 12) === "WEBP";
  return valid ? value : undefined;
}

export interface CustomTheme {
  id: CustomThemeId;
  name: string;
  summary: string;
  scheme: "light" | "dark";
  /** Optional structural group to build on (Brutalist, Comic, …). */
  base?: ThemeStyle;
  colors: CustomThemeColors;
  /** The seed the colours were derived from, kept so the editor can re-derive. */
  palette?: CustomThemePalette;
  /** Optional per-surface colours. */
  extraColors?: CustomThemeExtraColors;
  layout: CustomThemeLayout;
  type: CustomThemeType;
  effects: CustomThemeEffects;
  /** Hides ambient decoration inherited from the selected component style. */
  quietEffects?: boolean;
  /** Optional embedded PNG, JPEG or WebP backdrop. */
  backdrop?: string;
  motion?: CustomThemeMotion;
  /** Syntax, terminal (ANSI) and diff colours. */
  code?: CustomThemeCode;
  /** Per-component radius, border, shadow and fill. */
  components?: CustomThemeComponents;
  /** Follows the system light/dark setting, deriving the other scheme's colours. */
  adaptive?: boolean;
  /** Hand-tuned colours for either scheme when adaptive. */
  variants?: Partial<Record<"light" | "dark", CustomThemeVariant>>;
  /**
   * A theme this one builds on (crafted or token built-in id, or a generated
   * theme id). The stored fields are the base merged with `overrides`, and
   * are re-merged on load so base updates flow through.
   */
  extends?: string;
  /** The partial spec layered over `extends`. */
  overrides?: Record<string, unknown>;
  /** Contrast level, colour-blind safety and APCA checking. */
  accessibility?: CustomThemeAccessibility;
  /**
   * Colours given as expressions ("$accent2", "mix($text, $bg, 0.12)"), by
   * path, with the value they last resolved to. They are re-resolved on every
   * build, so they follow the colours they name, until the field is set to a
   * different literal.
   */
  refs?: Record<string, CustomThemeColorRef>;
  /** Spec format version; older specs are migrated on load. */
  specVersion?: number;
  /** Who made it: built in the editor, or generated by Locus. */
  origin: "user" | "ai";
  createdAt: string;
  updatedAt: string;
}

export function isCustomThemeId(value: unknown): value is CustomThemeId {
  return typeof value === "string" && CUSTOM_ID_RE.test(value);
}

export function customThemeSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return slug || "theme";
}

/** Picks a fresh id from a name, avoiding ids already taken. */
export function newCustomThemeId(name: string, taken: Iterable<string>): CustomThemeId {
  const used = new Set(taken);
  const base = `${CUSTOM_THEME_PREFIX}${customThemeSlug(name)}`;
  if (!used.has(base)) return base as CustomThemeId;
  for (let n = 2; n < 1000; n += 1) {
    const id = `${base}-${n}`;
    if (!used.has(id)) return id as CustomThemeId;
  }
  return `${base}-${Date.now().toString(36)}` as CustomThemeId;
}

/** A built-in id, or a generated id that exists in `customThemes`; else the fallback. */
export function resolveThemeRef(
  value: unknown,
  customThemes: readonly CustomTheme[] | undefined,
  fallback: ThemeId = "ember",
): ThemeRef {
  if (typeof value === "string" && isThemeId(value)) return value;
  if (isCustomThemeId(value) && customThemes?.some((t) => t.id === value)) return value;
  return fallback;
}

export function findCustomTheme(
  id: unknown,
  customThemes: readonly CustomTheme[] | undefined,
): CustomTheme | undefined {
  return isCustomThemeId(id) ? customThemes?.find((t) => t.id === id) : undefined;
}

// ─────────────────────────── Colour helpers ───────────────────────────

function hexToRgb(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function rgbToHex(rgb: [number, number, number]): string {
  return `#${rgb
    .map((c) =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function normalizeThemeHex(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let raw = value.trim().toLowerCase();
  if (!raw.startsWith("#")) raw = `#${raw}`;
  if (/^#[0-9a-f]{3}$/.test(raw)) raw = `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  return HEX_RE.test(raw) ? raw : undefined;
}

function luminance(hex: string): number {
  return relativeLuminance(hex);
}

export function hexContrast(a: string, b: string): number {
  return wcagContrast(a, b);
}

/** Blends two colours in OKLab (perceptually even, no muddy grey mid-points). */
export function mixHex(a: string, b: string, weightOfB: number): string {
  return mixOklab(a, b, weightOfB);
}

function rgbList(hex: string): string {
  return hexToRgb(hex).join(", ");
}

// ─────────────────────────── Accessibility ───────────────────────────

export const CUSTOM_THEME_CONTRAST_LEVELS = ["standard", "more", "max"] as const;
export type CustomThemeContrastLevel = (typeof CUSTOM_THEME_CONTRAST_LEVELS)[number];

export interface CustomThemeAccessibility {
  /** How hard text and controls are pushed off their backgrounds. Default standard (WCAG AA). */
  contrast?: CustomThemeContrastLevel;
  /** Keep status, diff and red/green terminal colours apart under colour blindness. */
  colorBlindSafe?: boolean;
  /** Also hold text to APCA lightness contrast, which judges dark themes and thin text better. */
  apca?: boolean;
}

/** One colour given as an expression, and what it last resolved to. */
export interface CustomThemeColorRef {
  expr: string;
  /** What the expression resolved to, before any contrast repair. */
  was?: string;
  /** The value the field ended up with. */
  value?: string;
}

/** What text, secondary text and non-text UI must clear for a theme. */
export interface ContrastPolicy {
  level: CustomThemeContrastLevel;
  body: ContrastNeed;
  secondary: ContrastNeed;
  ui: ContrastNeed;
}

const POLICY_LEVELS: Record<
  CustomThemeContrastLevel,
  { wcag: [number, number, number]; apca: [number, number, number] }
> = {
  standard: { wcag: [4.5, 4.5, 3], apca: [75, 60, 45] },
  more: { wcag: [7, 7, 4.5], apca: [90, 75, 60] },
  max: { wcag: [12, 9, 7], apca: [95, 85, 70] },
};

export function contrastPolicy(a?: CustomThemeAccessibility): ContrastPolicy {
  const level = a?.contrast ?? "standard";
  const { wcag, apca } = POLICY_LEVELS[level];
  const need = (i: number): ContrastNeed =>
    a?.apca ? { wcag: wcag[i]!, apca: apca[i]! } : { wcag: wcag[i]! };
  return { level, body: need(0), secondary: need(1), ui: need(2) };
}

const STANDARD_POLICY = contrastPolicy();

/** The policy a theme asks for. */
export function themeContrastPolicy(theme: Pick<CustomTheme, "accessibility">): ContrastPolicy {
  return contrastPolicy(theme.accessibility);
}

/** Moves `fg` in OKLCH lightness (keeping its hue) until it clears `need` on `bg`. */
function pushContrast(fg: string, bg: string, need: number | ContrastNeed): string {
  return ensureContrast(fg, bg, need);
}

/** Pushes against both backgrounds, so the colour reads on each. */
function pushContrastOn(fg: string, bgs: readonly string[], need: number | ContrastNeed): string {
  let out = fg;
  for (let pass = 0; pass < 3; pass += 1) {
    for (const bg of bgs) out = pushContrast(out, bg, need);
    if (bgs.every((bg) => meetsContrast(out, bg, need))) return out;
  }
  return out;
}

export interface CustomThemeContrastIssue {
  pair: string;
  ratio: number;
  minimum: number;
  /** contrast: WCAG 2 ratio; apca: APCA |Lc|; color-vision: ΔE OK under colour blindness. */
  kind?: "contrast" | "apca" | "color-vision";
}

type Tier = "body" | "secondary" | "ui";

const CONTRAST_PAIRS: Array<[CustomThemeColorKey, CustomThemeColorKey, Tier]> = [
  ["text", "bg", "body"],
  ["text", "surface", "body"],
  ["muted", "bg", "secondary"],
  ["muted", "surface", "secondary"],
  // Faint is small print (hints, counts, group labels), so it needs body-text AA too.
  ["faint", "bg", "secondary"],
  ["faint", "surface", "secondary"],
  ["accentInk", "accent", "body"],
  ["accent", "bg", "ui"],
  ["accent2", "bg", "ui"],
  ["danger", "bg", "body"],
  ["ok", "bg", "ui"],
  ["warn", "bg", "ui"],
  ["info", "bg", "ui"],
];

/** Every way `fg` on `bg` falls short of `need` (WCAG ratio, then APCA). */
function contrastShortfalls(
  pair: string,
  fg: string,
  bg: string,
  need: number | ContrastNeed,
): CustomThemeContrastIssue[] {
  const req = typeof need === "number" ? { wcag: need } : need;
  const out: CustomThemeContrastIssue[] = [];
  const ratio = hexContrast(fg, bg);
  if (ratio + 1e-6 < req.wcag) out.push({ pair, ratio, minimum: req.wcag });
  if (req.apca !== undefined) {
    const lc = Math.abs(apcaContrast(fg, bg));
    if (lc + 1e-6 < req.apca) out.push({ pair, ratio: lc, minimum: req.apca, kind: "apca" });
  }
  return out;
}

export function customThemeContrastIssues(
  colors: CustomThemeColors,
  policy: ContrastPolicy = STANDARD_POLICY,
): CustomThemeContrastIssue[] {
  const issues: CustomThemeContrastIssue[] = [];
  for (const [fg, bg, tier] of CONTRAST_PAIRS) {
    issues.push(...contrastShortfalls(`${fg} / ${bg}`, colors[fg], colors[bg], policy[tier]));
  }
  return issues;
}

/** Nudges failing colours until every pair the built-in themes promise is readable. */
export function fixCustomThemeContrast(
  colors: CustomThemeColors,
  policy: ContrastPolicy = STANDARD_POLICY,
): CustomThemeColors {
  const next = { ...colors };
  const pages = [next.bg, next.surface];
  next.text = pushContrastOn(next.text, pages, policy.body);
  next.muted = pushContrastOn(next.muted, pages, policy.secondary);
  next.faint = pushContrastOn(next.faint, pages, policy.secondary);
  // Danger labels destructive buttons and error lines, so it is held to body text.
  next.danger = pushContrast(next.danger, next.bg, policy.body);
  for (const key of ["accent", "accent2", "ok", "warn", "info"] as const) {
    next[key] = pushContrast(next[key], next.bg, policy.ui);
  }
  if (!meetsContrast(next.accentInk, next.accent, policy.body)) {
    // Try each ink; keep the one that needs the smallest accent change and
    // still leaves the accent readable on the page.
    let best: { ink: string; accent: string; cost: number; ok: boolean } | undefined;
    for (const ink of ["#ffffff", "#111111", "#000000"]) {
      let accent = next.accent;
      for (let pass = 0; pass < 3; pass += 1) {
        accent = pushContrast(accent, ink, policy.body);
        accent = pushContrast(accent, next.bg, policy.ui);
      }
      const ok =
        meetsContrast(ink, accent, policy.body) && meetsContrast(accent, next.bg, policy.ui);
      const cost = deltaEOk(accent, next.accent);
      if (!best || (ok && !best.ok) || (ok === best.ok && cost < best.cost)) {
        best = { ink, accent, cost, ok };
      }
    }
    next.accentInk = best!.ink;
    next.accent = best!.accent;
  }
  return next;
}

/** Keeps links and headings readable on the page and panes. Fills pick their own ink. */
export function fixExtraColorContrast(
  extra: CustomThemeExtraColors,
  colors: CustomThemeColors,
  policy: ContrastPolicy = STANDARD_POLICY,
): CustomThemeExtraColors {
  const next = { ...extra };
  const pages = [colors.bg, colors.surface];
  if (next.link) next.link = pushContrastOn(next.link, pages, policy.body);
  if (next.heading) next.heading = pushContrastOn(next.heading, pages, policy.body);
  if (next.focus) next.focus = pushContrast(next.focus, colors.bg, policy.ui);
  if (next.caret) next.caret = pushContrast(next.caret, colors.surface, policy.ui);
  return next;
}

/** Readable ink for text on a filled surface: `preferred` if it clears the need, else black or white. */
export function inkOn(fill: string, preferred: string, need: number | ContrastNeed = 4.5): string {
  if (meetsContrast(preferred, fill, need)) return preferred;
  return hexContrast("#ffffff", fill) >= hexContrast("#111111", fill) ? "#ffffff" : "#111111";
}

/** Black or white, whichever keeps the most contrast across every fill (for gradients). */
export function inkAcross(fills: readonly string[]): string {
  const worst = (ink: string) => Math.min(...fills.map((fill) => hexContrast(ink, fill)));
  return worst("#ffffff") >= worst("#111111") ? "#ffffff" : "#111111";
}

/**
 * `--accent-text` for a generated theme: the accent pulled 30% toward text (the
 * built-in default mix), deepened further toward text until it clears body
 * contrast on both the page and panes. Small accent labels and links use it;
 * fills keep --accent.
 */
export function customAccentText(
  colors: CustomThemeColors,
  policy: ContrastPolicy = STANDARD_POLICY,
): string {
  const clears = (hex: string) =>
    meetsContrast(hex, colors.bg, policy.body) && meetsContrast(hex, colors.surface, policy.body);
  for (let step = 6; step <= 20; step += 1) {
    const next = mixHex(colors.accent, colors.text, step / 20);
    if (clears(next)) return next;
  }
  return pushContrastOn(colors.text, [colors.bg, colors.surface], policy.body);
}

/** For a status colour: a quiet fill on the panes, readable text on it, and ink on the solid colour. */
export function statusTokens(
  status: string,
  colors: CustomThemeColors,
  subtle: string | undefined,
  policy: ContrastPolicy = STANDARD_POLICY,
): { subtle: string; text: string; on: string } {
  const light = luminance(colors.bg) > 0.4;
  const fill = subtle ?? mixHex(colors.surface, status, light ? 0.12 : 0.18);
  return {
    subtle: fill,
    text: pushContrast(status, fill, policy.body),
    on: inkOn(status, colors.text, policy.body),
  };
}

function hexToHsl(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) * 60
      : max === g
        ? ((b - r) / d + 2) * 60
        : ((r - g) / d + 4) * 60;
  return [h, s, l];
}

const HARMONY_SHIFT: Record<CustomThemeHarmony, number> = {
  mono: 0,
  analogous: 32,
  complementary: 180,
  split: 150,
  triadic: 120,
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Status colours at fixed OKLCH hues, lit for the scheme. */
function statusColors(
  scheme: "light" | "dark",
): Pick<CustomThemeColors, "danger" | "ok" | "warn" | "info"> {
  const light = scheme === "light";
  return {
    danger: oklchToHex(light ? 0.52 : 0.7, 0.19, 25),
    ok: oklchToHex(light ? 0.52 : 0.82, 0.14, 150),
    warn: oklchToHex(light ? 0.56 : 0.84, 0.13, 75),
    info: oklchToHex(light ? 0.5 : 0.76, 0.14, 250),
  };
}

/**
 * A full, readable palette grown from one seed colour, worked out in OKLCH so
 * equal steps look equal. The seed becomes the accent (lit to suit the
 * scheme, at the same perceived brightness whatever its hue); the second
 * accent follows the colour-wheel harmony; page, panes and text carry a quiet
 * tint of the seed hue so the whole UI reads as one family.
 */
export function deriveThemePalette(
  seed: string,
  scheme: "light" | "dark",
  harmony: CustomThemeHarmony = "analogous",
  policy: ContrastPolicy = STANDARD_POLICY,
): CustomThemeColors {
  const hex = normalizeThemeHex(seed) ?? (scheme === "light" ? "#c2410c" : "#f59e0b");
  const [seedL, seedC, h] = hexToOklch(hex);
  const light = scheme === "light";
  // Grey seeds have no hue to carry; keep the neutrals neutral.
  const neutral = seedC < 0.03;
  const chroma = neutral ? 0.02 : clamp(seedC, 0.09, 0.2);
  const tint = neutral ? 0 : light ? 0.012 : 0.014;
  const accentL = light ? clamp(seedL, 0.45, 0.58) : clamp(seedL, 0.7, 0.82);
  const accent = oklchToHex(accentL, chroma, h);
  const shift = HARMONY_SHIFT[harmony];
  const accent2 =
    harmony === "mono"
      ? oklchToHex(light ? accentL + 0.12 : accentL - 0.12, chroma * 0.6, h)
      : oklchToHex(accentL, chroma * 0.9, h + shift);
  const base = (L: number, k = 1) => oklchToHex(L, tint * k, h);
  const colors: CustomThemeColors = light
    ? {
        bg: base(0.975),
        surface: base(0.99, 0.8),
        raised: base(0.935),
        overlay: "#ffffff",
        text: base(0.2, 2.5),
        muted: base(0.42, 2),
        faint: base(0.5, 1.5),
        accent,
        accent2,
        accentInk: "#ffffff",
        ...statusColors(scheme),
      }
    : {
        bg: base(0.17),
        surface: base(0.2),
        raised: base(0.24),
        overlay: base(0.285),
        text: base(0.94, 0.8),
        muted: base(0.8, 0.8),
        faint: base(0.7, 0.7),
        accent,
        accent2,
        accentInk: "#111111",
        ...statusColors(scheme),
      };
  return fixCustomThemeContrast(colors, policy);
}

/** Where code and terminals are painted, for contrast checks. */
export function codeSurfaces(
  colors: CustomThemeColors,
  extra: CustomThemeExtraColors,
  scheme: "light" | "dark",
): { code: string; terminal: string; terminalText: string } {
  const terminal =
    extra.terminal ?? (scheme === "light" ? "#1d1f22" : mixHex(colors.bg, "#000000", 0.3));
  const terminalText =
    extra.terminalText ??
    (extra.terminal ? inkOn(terminal, colors.text) : scheme === "light" ? "#e6e6e2" : colors.text);
  return { code: extra.codeBlock ?? colors.raised, terminal, terminalText };
}

/** ANSI hues in OKLCH degrees. */
const ANSI_HUES: Array<[CustomThemeAnsiKey, CustomThemeAnsiKey, number]> = [
  ["red", "brightRed", 28],
  ["green", "brightGreen", 145],
  ["yellow", "brightYellow", 95],
  ["blue", "brightBlue", 255],
  ["magenta", "brightMagenta", 330],
  ["cyan", "brightCyan", 200],
];

/**
 * Every syntax, ANSI and diff colour for a theme: the given ones (pushed until
 * readable on their surface) plus the rest derived from the palette.
 */
export function resolveCodeColors(
  colors: CustomThemeColors,
  extra: CustomThemeExtraColors,
  scheme: "light" | "dark",
  code: CustomThemeCode = {},
  policy: ContrastPolicy = STANDARD_POLICY,
): {
  syntax: Record<CustomThemeSyntaxKey, string>;
  ansi: Record<CustomThemeAnsiKey, string>;
  diffAdd: string;
  diffDel: string;
} {
  const surf = codeSurfaces(colors, extra, scheme);
  const derivedSyntax: Record<CustomThemeSyntaxKey, string> = {
    keyword: colors.accent2,
    string: colors.ok,
    comment: colors.muted,
    number: colors.accent,
    function: colors.accent,
    type: colors.warn,
    decorator: colors.danger,
    builtin: colors.accent2,
    attribute: colors.muted,
  };
  const syntax = {} as Record<CustomThemeSyntaxKey, string>;
  for (const key of CUSTOM_THEME_SYNTAX_KEYS) {
    syntax[key] = pushContrast(code.syntax?.[key] ?? derivedSyntax[key], surf.code, policy.body);
  }
  const term = surf.terminal;
  const fg = surf.terminalText;
  const termLight = luminance(term) > 0.4;
  const nearest: Partial<Record<CustomThemeAnsiKey, string>> = {
    red: colors.danger,
    green: colors.ok,
    yellow: colors.warn,
    blue: colors.info,
  };
  const ansi = {} as Record<CustomThemeAnsiKey, string>;
  for (const [base, bright, hue] of ANSI_HUES) {
    let normal = oklchToHex(termLight ? 0.5 : 0.72, 0.14, hue);
    if (nearest[base]) normal = mixHex(normal, nearest[base]!, 0.5);
    ansi[base] = normal;
    const [L, C, h] = hexToOklch(normal);
    ansi[bright] = oklchToHex(L + (termLight ? -0.08 : 0.08), C, h);
  }
  ansi.black = termLight ? fg : mixHex(term, fg, 0.28);
  ansi.brightBlack = mixHex(term, fg, 0.5);
  ansi.white = termLight ? mixHex(term, fg, 0.3) : mixHex(fg, term, 0.15);
  ansi.brightWhite = termLight ? mixHex(term, fg, 0.15) : fg;
  for (const key of CUSTOM_THEME_ANSI_KEYS) {
    const given = code.ansi?.[key];
    if (given) ansi[key] = given;
    // Black and white are expected to vanish into their own background.
    const decorative = termLight ? key === "white" || key === "brightWhite" : key === "black";
    if (!decorative) ansi[key] = pushContrast(ansi[key], term, policy.ui);
  }
  return {
    syntax,
    ansi,
    diffAdd: pushContrast(code.diffAdd ?? colors.ok, colors.bg, policy.ui),
    diffDel: pushContrast(code.diffDel ?? colors.danger, colors.bg, policy.ui),
  };
}

/**
 * Mirrors a colour's OKLCH lightness for the other scheme, keeping hue and
 * chroma. The curve is not a straight 1 − L: dark pages land near white and
 * light text near black, the way hand-made light/dark pairs do.
 */
function flipHex(hex: string, to: "light" | "dark"): string {
  const [L, C, h] = hexToOklch(hex);
  const next = to === "light" ? 1 - L ** 1.85 : (1 - L) ** (1 / 1.85);
  return oklchToHex(next, C, h);
}

/**
 * Core colours for the scheme a theme was not designed in: a seeded palette
 * is regrown; otherwise surfaces and text mirror their lightness and the
 * accents are re-lit for the new background. Readability is re-checked.
 */
export function oppositeSchemeColors(
  colors: CustomThemeColors,
  scheme: "light" | "dark",
  palette?: CustomThemePalette,
  policy: ContrastPolicy = STANDARD_POLICY,
): CustomThemeColors {
  if (palette) return deriveThemePalette(palette.seed, scheme, palette.harmony, policy);
  const light = scheme === "light";
  const relight = (hex: string) => {
    const [L, C, h] = hexToOklch(hex);
    return oklchToHex(light ? clamp(L, 0.45, 0.58) : clamp(L, 0.7, 0.82), C, h);
  };
  const status = statusColors(scheme);
  return fixCustomThemeContrast(
    {
      bg: flipHex(colors.bg, scheme),
      surface: flipHex(colors.surface, scheme),
      raised: flipHex(colors.raised, scheme),
      overlay: light
        ? mixHex(flipHex(colors.overlay, scheme), "#ffffff", 0.6)
        : flipHex(colors.overlay, scheme),
      text: flipHex(colors.text, scheme),
      muted: flipHex(colors.muted, scheme),
      faint: flipHex(colors.faint, scheme),
      accent: relight(colors.accent),
      accent2: relight(colors.accent2),
      accentInk: light ? "#ffffff" : "#111111",
      ...status,
    },
    policy,
  );
}

/** A `$name` lookup over a theme's core and per-surface colours. */
export function themeColorLookup(
  colors: CustomThemeColors,
  extra: CustomThemeExtraColors = {},
): (name: string) => string | undefined {
  return (name) =>
    (CUSTOM_THEME_COLOR_KEYS as readonly string[]).includes(name)
      ? colors[name as CustomThemeColorKey]
      : (CUSTOM_THEME_EXTRA_COLOR_KEYS as readonly string[]).includes(name)
        ? extra[name as CustomThemeExtraColorKey]
        : undefined;
}

/** Resolves literal-or-expression colours against a lookup, dropping ones that do not resolve. */
function resolveColorRecord<K extends string>(
  record: Partial<Record<K, string>> | undefined,
  lookup: (name: string) => string | undefined,
): Partial<Record<K, string>> | undefined {
  if (!record) return undefined;
  const exprs: Record<string, string> = {};
  const out: Partial<Record<K, string>> = {};
  for (const [key, value] of Object.entries(record) as Array<[K, string | undefined]>) {
    if (!value) continue;
    const hex = normalizeThemeHex(value);
    if (hex) out[key] = hex;
    else if (isColorExpr(value)) exprs[key] = value;
  }
  const resolved = resolveColorExprs(exprs, (name) => out[name as K] ?? lookup(name));
  return { ...out, ...(resolved as Partial<Record<K, string>>) };
}

/**
 * The theme as it renders in `scheme`: itself for its own scheme, or its
 * adaptive counterpart with mirrored colours and that scheme's variant applied.
 * Variant colours may be expressions; they resolve against that scheme.
 */
export function themeForScheme(theme: CustomTheme, scheme: "light" | "dark"): CustomTheme {
  const variant = theme.variants?.[scheme];
  if (scheme === theme.scheme && !variant) return theme;
  const policy = themeContrastPolicy(theme);
  const own = scheme === theme.scheme;
  const base = own
    ? theme.colors
    : oppositeSchemeColors(theme.colors, scheme, theme.palette, policy);
  const variantColors = resolveColorRecord(variant?.colors, themeColorLookup(base));
  const colors = fixCustomThemeContrast({ ...base, ...variantColors }, policy);
  // Fills tuned for one scheme would glare in the other, so they are mirrored too.
  const extraBase: CustomThemeExtraColors = own
    ? (theme.extraColors ?? {})
    : (Object.fromEntries(
        Object.entries(theme.extraColors ?? {}).map(([k, v]) => [k, flipHex(v!, scheme)]),
      ) as CustomThemeExtraColors);
  const variantExtra = resolveColorRecord(
    variant?.extraColors,
    themeColorLookup(colors, extraBase),
  );
  const extraColors = fixExtraColorContrast({ ...extraBase, ...variantExtra }, colors, policy);
  const lookup = themeColorLookup(colors, extraColors);
  const variantCode = variant?.code
    ? definedOnly({
        syntax: resolveColorRecord(variant.code.syntax, lookup),
        ansi: resolveColorRecord(variant.code.ansi, lookup),
        diffAdd: resolveColorRecord({ v: variant.code.diffAdd }, lookup)?.v,
        diffDel: resolveColorRecord({ v: variant.code.diffDel }, lookup)?.v,
      })
    : undefined;
  const code = own
    ? { ...theme.code, ...variantCode }
    : (variantCode ?? (theme.code ? {} : undefined));
  // Derived colours get the same full readability pass as hand-made ones.
  return fixThemeReadability({
    ...theme,
    scheme,
    colors,
    extraColors,
    ...(code ? { code } : {}),
  });
}

export interface ThemeReadabilityIssue extends CustomThemeContrastIssue {
  /** What the pair paints, e.g. "Your messages (gradient)". */
  where: string;
}

/** Colour pairs that must stay tellable apart for people with colour blindness. */
function colorVisionPairs(theme: CustomTheme): Array<[string, string, string]> {
  const c = theme.colors;
  const pairs: Array<[string, string, string]> = [
    ["Success and danger", c.ok, c.danger],
    ["Warning and danger", c.warn, c.danger],
  ];
  if (theme.code) {
    const code = resolveCodeColors(c, theme.extraColors ?? {}, theme.scheme, theme.code);
    pairs.push(["Diff added and removed", code.diffAdd, code.diffDel]);
    pairs.push(["Terminal red and green", code.ansi.red, code.ansi.green]);
  }
  return pairs;
}

/** Below this ΔE OK two colours are hard to tell apart at a glance. */
export const COLOR_VISION_MIN_DISTANCE = 0.1;

/**
 * Pairs that blur together under protanopia, deuteranopia or tritanopia.
 * Reported by themeReadabilityIssues() when the theme asks to be
 * colour-blind safe; available to anyone as a warning.
 */
export function themeColorVisionIssues(theme: CustomTheme): ThemeReadabilityIssue[] {
  const out: ThemeReadabilityIssue[] = [];
  for (const [where, a, b] of colorVisionPairs(theme)) {
    const { distance, worst } = cvdDistance(a, b);
    if (distance + 1e-6 < COLOR_VISION_MIN_DISTANCE) {
      out.push({
        where: `${where} (${worst})`,
        pair: `${a} / ${b}`,
        ratio: distance,
        minimum: COLOR_VISION_MIN_DISTANCE,
        kind: "color-vision",
      });
    }
  }
  return out;
}

/**
 * Separates a "good" and a "bad" colour so they stay distinct under colour
 * blindness: the good one turns toward blue-green, the bad one toward
 * vermilion, and their lightness is pulled apart.
 */
function separateForColorVision(
  good: string,
  bad: string,
  scheme: "light" | "dark",
): [string, string] {
  if (cvdDistance(good, bad).distance >= COLOR_VISION_MIN_DISTANCE) return [good, bad];
  const [gl, gc] = hexToOklch(good);
  const [bl, bc] = hexToOklch(bad);
  let g = good;
  let b = bad;
  for (let step = 1; step <= 10; step += 1) {
    const t = step / 10;
    // Light themes: good goes deeper; dark themes: good goes paler. Hues are the Okabe–Ito pair.
    const spread = 0.14 * t;
    g = oklchToHex(gl + (scheme === "light" ? -spread : spread) / 2, Math.max(gc, 0.1), 215);
    b = oklchToHex(bl - (scheme === "light" ? -spread : spread) / 2, Math.max(bc, 0.14), 40);
    if (cvdDistance(g, b).distance >= COLOR_VISION_MIN_DISTANCE) break;
  }
  return [g, b];
}

/**
 * Every readability promise a spec makes, beyond the core palette: per-surface
 * fills and their text, gradient fills end to end, component fills and their
 * interaction states, code, terminal and diffs, colour blindness when asked,
 * and the other scheme of an adaptive theme.
 */
export function themeReadabilityIssues(theme: CustomTheme): ThemeReadabilityIssue[] {
  const out: ThemeReadabilityIssue[] = [];
  const policy = themeContrastPolicy(theme);
  const check = (where: string, fg: string, bg: string, need: number | ContrastNeed) => {
    for (const row of contrastShortfalls(`${fg} / ${bg}`, fg, bg, need)) {
      out.push({ ...row, where });
    }
  };
  const scan = (t: CustomTheme, prefix: string) => {
    const c = t.colors;
    const x = t.extraColors ?? {};
    for (const row of customThemeContrastIssues(c, policy))
      out.push({ ...row, where: `${prefix}${row.pair}` });
    const fills: Array<[string, string | undefined, string | undefined]> = [
      ["Your messages", x.userBubble, x.userBubbleText],
      ["Agent messages", x.assistantBubble, x.assistantBubbleText],
      ["Sidebar", x.sidebar, x.sidebarText],
      ["Code block", x.codeBlock, x.codeText],
      ["Terminal", x.terminal, x.terminalText],
    ];
    for (const [where, fill, text] of fills) {
      if (fill && text) check(`${prefix}${where}`, text, fill, policy.body);
    }
    for (const key of CUSTOM_THEME_COMPONENTS) {
      const part = t.components?.[key];
      if (!part) continue;
      const label = CUSTOM_THEME_COMPONENT_LABELS[key];
      if (part.text) check(`${prefix}${label}`, part.text, part.fill ?? c.surface, policy.body);
      for (const state of CUSTOM_THEME_COMPONENT_STATES) {
        const s = part[state];
        if (s?.text && state !== "disabled") {
          check(
            `${prefix}${label} (${state})`,
            s.text,
            s.fill ?? part.fill ?? c.surface,
            policy.body,
          );
        }
      }
    }
    const gradientEnds = [c.accent, c.accent2, mixHex(c.accent, c.accent2, 0.5)];
    const ink = inkAcross(gradientEnds);
    const gradients: string[] = [];
    if (t.layout.bubble === "gradient") gradients.push("Your messages (gradient)");
    if (t.layout.sidebar === "gradient") gradients.push("Icon rail (gradient)");
    for (const where of gradients) {
      const worst = gradientEnds.reduce((a, b) =>
        hexContrast(ink, a) < hexContrast(ink, b) ? a : b,
      );
      check(`${prefix}${where}`, ink, worst, policy.body);
    }
    if (t.code) {
      const surf = codeSurfaces(c, x, t.scheme);
      for (const key of CUSTOM_THEME_SYNTAX_KEYS) {
        const given = t.code.syntax?.[key];
        if (given) check(`${prefix}Syntax ${key}`, given, surf.code, policy.body);
      }
      for (const key of CUSTOM_THEME_ANSI_KEYS) {
        const given = t.code.ansi?.[key];
        const decorative = luminance(surf.terminal) > 0.4 ? key.endsWith("hite") : key === "black";
        if (given && !decorative)
          check(`${prefix}Terminal ${key}`, given, surf.terminal, policy.ui);
      }
      if (t.code.diffAdd) check(`${prefix}Diff added`, t.code.diffAdd, c.bg, policy.ui);
      if (t.code.diffDel) check(`${prefix}Diff removed`, t.code.diffDel, c.bg, policy.ui);
    }
    if (t.accessibility?.colorBlindSafe) {
      for (const row of themeColorVisionIssues(t))
        out.push({ ...row, where: `${prefix}${row.where}` });
    }
  };
  scan(theme, "");
  if (theme.adaptive) {
    const other = theme.scheme === "light" ? "dark" : "light";
    scan(themeForScheme(theme, other), `${other === "light" ? "Light" : "Dark"}: `);
  }
  return out;
}

/** Repairs everything themeReadabilityIssues() can report. */
export function fixThemeReadability(theme: CustomTheme): CustomTheme {
  const policy = themeContrastPolicy(theme);
  let colors = fixCustomThemeContrast(theme.colors, policy);
  const x = { ...(theme.extraColors ?? {}) };
  const pairs: Array<[CustomThemeExtraColorKey, CustomThemeExtraColorKey]> = [
    ["userBubble", "userBubbleText"],
    ["assistantBubble", "assistantBubbleText"],
    ["sidebar", "sidebarText"],
    ["codeBlock", "codeText"],
    ["terminal", "terminalText"],
  ];
  for (const [fill, text] of pairs) {
    if (x[fill] && x[text]) x[text] = pushContrast(x[text]!, x[fill]!, policy.body);
  }
  if (theme.layout.bubble === "gradient" || theme.layout.sidebar === "gradient") {
    // Pull the second accent toward the first until one ink reads on the whole sweep.
    for (let step = 0; step <= 10; step += 1) {
      const a2 = mixHex(colors.accent2, colors.accent, step / 10);
      const ends = [colors.accent, a2, mixHex(colors.accent, a2, 0.5)];
      const ink = inkAcross(ends);
      if (ends.every((e) => meetsContrast(ink, e, policy.body)) || step === 10) {
        colors.accent2 = a2;
        break;
      }
    }
    // A mid-tone accent no ink can read on: move the accent itself off the ink.
    const ends = [colors.accent, colors.accent2, mixHex(colors.accent, colors.accent2, 0.5)];
    const ink = inkAcross(ends);
    if (!ends.every((e) => meetsContrast(ink, e, policy.body))) {
      colors.accent = pushContrast(colors.accent, ink, policy.body);
      colors.accent2 = colors.accent;
      if (!meetsContrast(colors.accentInk, colors.accent, policy.body)) colors.accentInk = ink;
    }
  }
  if (theme.accessibility?.colorBlindSafe) {
    const [ok, danger] = separateForColorVision(colors.ok, colors.danger, theme.scheme);
    const [warn] = separateForColorVision(colors.warn, danger, theme.scheme);
    colors = fixCustomThemeContrast({ ...colors, ok, danger, warn }, policy);
  }
  const extraColors = fixExtraColorContrast(x, colors, policy);
  let code = theme.code;
  if (code) {
    if (theme.accessibility?.colorBlindSafe) {
      const derived = resolveCodeColors(colors, extraColors, theme.scheme, code, policy);
      const [add, del] = separateForColorVision(derived.diffAdd, derived.diffDel, theme.scheme);
      const [green, red] = separateForColorVision(
        derived.ansi.green,
        derived.ansi.red,
        theme.scheme,
      );
      code = {
        ...code,
        ...(add !== derived.diffAdd || code.diffAdd ? { diffAdd: add } : {}),
        ...(del !== derived.diffDel || code.diffDel ? { diffDel: del } : {}),
        ...(green !== derived.ansi.green || red !== derived.ansi.red
          ? { ansi: { ...code.ansi, green, red } }
          : {}),
      };
    }
    const resolved = resolveCodeColors(colors, extraColors, theme.scheme, code, policy);
    code = {
      ...(code.syntax
        ? {
            syntax: Object.fromEntries(
              Object.keys(code.syntax).map((k) => [k, resolved.syntax[k as CustomThemeSyntaxKey]]),
            ),
          }
        : {}),
      ...(code.ansi
        ? {
            ansi: Object.fromEntries(
              Object.keys(code.ansi).map((k) => [k, resolved.ansi[k as CustomThemeAnsiKey]]),
            ),
          }
        : {}),
      ...(code.diffAdd ? { diffAdd: resolved.diffAdd } : {}),
      ...(code.diffDel ? { diffDel: resolved.diffDel } : {}),
    };
  }
  let components = theme.components;
  if (components) {
    components = Object.fromEntries(
      Object.entries(components).map(([key, raw]) => {
        const part = { ...raw! };
        const fill = part.fill ?? colors.surface;
        if (part.text) part.text = pushContrast(part.text, fill, policy.body);
        for (const state of CUSTOM_THEME_COMPONENT_STATES) {
          const s = part[state];
          if (s?.text && state !== "disabled") {
            part[state] = { ...s, text: pushContrast(s.text, s.fill ?? fill, policy.body) };
          }
        }
        return [key, part];
      }),
    ) as CustomThemeComponents;
  }
  // Variants are checked when themeForScheme() applies them.
  return {
    ...theme,
    colors,
    ...(Object.keys(extraColors).length ? { extraColors } : {}),
    ...(code ? { code } : {}),
    ...(components ? { components } : {}),
  };
}

/**
 * A seed and backdrop colours from an image's RGBA pixels: the most vivid,
 * most common hues win; the overall lightness suggests a scheme.
 */
export function paletteFromPixels(rgba: ArrayLike<number>): {
  seed: string;
  colors: string[];
  scheme: "light" | "dark";
} {
  const buckets = new Map<number, { weight: number; r: number; g: number; b: number }>();
  let lum = 0;
  let count = 0;
  const stride = Math.max(4, Math.floor(rgba.length / 4 / 4096) * 4);
  for (let i = 0; i + 3 < rgba.length; i += stride) {
    if ((rgba[i + 3] ?? 255) < 128) continue;
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const hex = rgbToHex([r, g, b]);
    const [h, sat, l] = hexToHsl(hex);
    lum += luminance(hex);
    count += 1;
    // Vivid mid-tones say the most about an image's colour.
    const weight = sat * (1 - Math.abs(2 * l - 1));
    if (weight < 0.12) continue;
    const key = Math.round(h / 15) % 24;
    const slot = buckets.get(key) ?? { weight: 0, r: 0, g: 0, b: 0 };
    slot.weight += weight;
    slot.r += r * weight;
    slot.g += g * weight;
    slot.b += b * weight;
    buckets.set(key, slot);
  }
  const ranked = [...buckets.entries()]
    .sort((a, b) => b[1].weight - a[1].weight)
    .map(([key, v]) => ({ key, hex: rgbToHex([v.r / v.weight, v.g / v.weight, v.b / v.weight]) }));
  // Keep hues at least two buckets (30°) apart so the colours are distinct.
  const picked: typeof ranked = [];
  for (const row of ranked) {
    const far = picked.every((p) => {
      const d = Math.abs(p.key - row.key);
      return Math.min(d, 24 - d) >= 2;
    });
    if (far) picked.push(row);
    if (picked.length === 3) break;
  }
  const scheme = count && lum / count > 0.45 ? "light" : "dark";
  if (!picked.length) {
    return { seed: scheme === "light" ? "#5b6472" : "#9aa3b2", colors: [], scheme };
  }
  return { seed: picked[0]!.hex, colors: picked.map((p) => p.hex), scheme };
}

// ─────────────────────────── Normalizing ───────────────────────────

const LIGHT_DEFAULTS: CustomThemeColors = {
  bg: "#f6f4ef",
  surface: "#fbfaf7",
  raised: "#ece9e1",
  overlay: "#ffffff",
  text: "#1c1b19",
  muted: "#4a4740",
  faint: "#6e6a61",
  accent: "#c2410c",
  accent2: "#1d4ed8",
  accentInk: "#ffffff",
  danger: "#c0262d",
  ok: "#2f7a45",
  warn: "#8a5d06",
  info: "#2459b5",
};

const DARK_DEFAULTS: CustomThemeColors = {
  bg: "#111214",
  surface: "#17181b",
  raised: "#1f2024",
  overlay: "#282a2f",
  text: "#eceae4",
  muted: "#b9b5ab",
  faint: "#8d897f",
  accent: "#f59e0b",
  accent2: "#60a5fa",
  accentInk: "#111111",
  danger: "#ff6e6e",
  ok: "#6ee7a0",
  warn: "#f5c26b",
  info: "#7cb3ff",
};

export function defaultCustomThemeColors(scheme: "light" | "dark"): CustomThemeColors {
  return { ...(scheme === "light" ? LIGHT_DEFAULTS : DARK_DEFAULTS) };
}

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

function clampNum(value: unknown, min: number, max: number, step?: number): number | undefined {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
  const clamped = Math.min(max, Math.max(min, n));
  return step ? Math.round(clamped / step) * step : clamped;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // Drop control characters and angle brackets: names render in cards and tool output.
  const kept = [...value].filter((ch) => ch.charCodeAt(0) >= 0x20 && ch !== "<" && ch !== ">");
  return kept.join("").trim().slice(0, max);
}

function definedOnly<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function hexRecord<K extends string>(
  value: unknown,
  keys: readonly K[],
  allowExpr = false,
): Partial<Record<K, string>> | undefined {
  const row = plainObject(value);
  if (!row) return undefined;
  const out = definedOnly(
    Object.fromEntries(
      keys.map((key) => [key, allowExpr ? colorValue(row[key]) : normalizeThemeHex(row[key])]),
    ) as Partial<Record<K, string>>,
  );
  return Object.keys(out).length ? out : undefined;
}

/** A hex colour, or a colour expression kept as written (trimmed). */
function colorValue(value: unknown): string | undefined {
  return normalizeThemeHex(value) ?? (isColorExpr(value) ? value.trim() : undefined);
}

/** Validated `code` block (hex colours only). */
export function normalizeThemeCode(value: unknown, allowExpr = false): CustomThemeCode | undefined {
  const row = plainObject(value);
  if (!row) return undefined;
  const one = allowExpr ? colorValue : normalizeThemeHex;
  const code: CustomThemeCode = definedOnly({
    syntax: hexRecord(row.syntax, CUSTOM_THEME_SYNTAX_KEYS, allowExpr),
    ansi: hexRecord(row.ansi, CUSTOM_THEME_ANSI_KEYS, allowExpr),
    diffAdd: one(row.diffAdd ?? row.diff_add),
    diffDel: one(row.diffDel ?? row.diff_del),
  });
  // An empty block still opts in to derived syntax and diff colours.
  return code;
}

function normalizeComponents(value: unknown): CustomThemeComponents | undefined {
  const row = plainObject(value);
  if (!row) return undefined;
  const out: CustomThemeComponents = {};
  for (const key of CUSTOM_THEME_COMPONENTS) {
    const part = plainObject(row[key]);
    if (!part) continue;
    const rawRadius = part.radius;
    const style: CustomThemeComponentStyle = definedOnly({
      radius: rawRadius === 999 || rawRadius === "pill" ? 999 : clampNum(rawRadius, 0, 40, 1),
      borderWidth: clampNum(part.borderWidth ?? part.border_width, 0, 4, 1),
      shadow: pick(part.shadow, CUSTOM_THEME_SHADOWS),
      fill: colorValue(part.fill),
      text: colorValue(part.text ?? part.color),
      border: colorValue(part.border ?? part.borderColor ?? part.border_color),
    });
    for (const state of CUSTOM_THEME_COMPONENT_STATES) {
      const raw = plainObject(part[state]);
      if (!raw) continue;
      const s: CustomThemeComponentStateStyle = definedOnly({
        fill: colorValue(raw.fill),
        text: colorValue(raw.text ?? raw.color),
        border: colorValue(raw.border ?? raw.borderColor ?? raw.border_color),
        shadow: pick(raw.shadow, CUSTOM_THEME_SHADOWS),
        opacity: clampNum(raw.opacity, 0.3, 1, 0.05),
      });
      if (Object.keys(s).length) style[state] = s;
    }
    if (Object.keys(style).length) out[key] = style;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeVariants(value: unknown): CustomTheme["variants"] {
  const row = plainObject(value);
  if (!row) return undefined;
  const out: NonNullable<CustomTheme["variants"]> = {};
  for (const scheme of ["light", "dark"] as const) {
    const v = plainObject(row[scheme]);
    if (!v) continue;
    const variant: CustomThemeVariant = definedOnly({
      colors: hexRecord(v.colors, CUSTOM_THEME_COLOR_KEYS, true),
      extraColors: hexRecord(v.extraColors ?? v.extra_colors, CUSTOM_THEME_EXTRA_COLOR_KEYS, true),
      code: v.code ? normalizeThemeCode(v.code, true) : undefined,
    });
    if (Object.keys(variant).length) out[scheme] = variant;
  }
  return Object.keys(out).length ? out : undefined;
}

const MAX_OVERRIDES_CHARS = 64 * 1024;

/** A JSON-safe copy of a partial spec, or undefined when it is not one or is too big. */
function normalizeOverrides(value: unknown): Record<string, unknown> | undefined {
  const row = plainObject(value);
  if (!row) return undefined;
  try {
    const text = JSON.stringify(row);
    if (text.length > MAX_OVERRIDES_CHARS) return undefined;
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** A built-in or generated theme id a spec may extend. */
function normalizeExtends(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return isThemeId(value) || isCustomThemeId(value) ? value : undefined;
}

/** The spec format this engine writes. Older specs are migrated on load. */
export const CUSTOM_THEME_SPEC_VERSION = 2;

/** Each step upgrades a raw spec from version i + 1 to i + 2. */
const SPEC_MIGRATIONS: Array<(spec: Record<string, unknown>) => Record<string, unknown>> = [
  // 1 → 2: the `lift` effect became motion.hover "lift"; `info` joined the core colours
  // (derived when missing, so nothing to move).
  (spec) => {
    const effects = plainObject(spec.effects);
    const flatLift = spec.lift === true;
    if (effects?.lift !== true && !flatLift) return spec;
    const motion = plainObject(spec.motion) ?? {};
    const { lift: _lift, ...restEffects } = effects ?? {};
    const { lift: _flat, ...rest } = spec;
    return {
      ...rest,
      ...(effects ? { effects: restEffects } : {}),
      motion: { ...motion, hover: motion.hover ?? "lift" },
    };
  },
];

/** A raw spec upgraded to CUSTOM_THEME_SPEC_VERSION. Unknown future versions pass through. */
export function migrateThemeSpec(raw: unknown): Record<string, unknown> {
  let spec = { ...(plainObject(raw) ?? {}) };
  const declared = Number(spec.specVersion ?? spec.spec_version ?? 1);
  const from = Number.isInteger(declared) && declared >= 1 ? declared : 1;
  for (let v = from; v < CUSTOM_THEME_SPEC_VERSION; v += 1) {
    spec = SPEC_MIGRATIONS[v - 1]!(spec);
  }
  return spec;
}

const REF_PATH_RE = /^[a-zA-Z][a-zA-Z0-9]{0,31}(\.[a-zA-Z0-9]{1,32}){1,3}$/;
const MAX_REFS = 128;

function normalizeRefs(value: unknown): Record<string, CustomThemeColorRef> {
  const row = plainObject(value);
  const out: Record<string, CustomThemeColorRef> = {};
  if (!row) return out;
  for (const [path, raw] of Object.entries(row)) {
    if (!REF_PATH_RE.test(path)) continue;
    const ref = typeof raw === "string" ? { expr: raw } : plainObject(raw);
    const expr = ref?.expr;
    if (!isColorExpr(expr)) continue;
    const was = normalizeThemeHex(ref?.was);
    const value = normalizeThemeHex(ref?.value);
    out[path] = { expr: expr.trim(), ...(was ? { was } : {}), ...(value ? { value } : {}) };
    if (Object.keys(out).length >= MAX_REFS) break;
  }
  return out;
}

function readPath(obj: unknown, path: string): unknown {
  let at: unknown = obj;
  for (const part of path.split(".")) {
    if (!at || typeof at !== "object") return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

export interface CustomThemeInputOptions {
  /** Id to keep (update) — otherwise a fresh id is picked from the name. */
  id?: string;
  taken?: Iterable<string>;
  origin?: "user" | "ai";
  now?: string;
  /** Repair unreadable colour pairs. Default true. */
  fixContrast?: boolean;
}

/**
 * Builds a valid theme from loose input (editor state, model JSON, imports).
 * Accepts camelCase or snake_case keys and a flat or nested shape, migrates
 * older spec versions, and resolves colour expressions ("$accent2",
 * "mix($text, $bg, 0.1)") into hex while remembering them in `refs`.
 */
export function customThemeFromInput(
  raw: unknown,
  options: CustomThemeInputOptions = {},
): CustomTheme {
  const row = migrateThemeSpec(raw);
  const get = (obj: Record<string, unknown> | undefined, key: string): unknown => {
    if (!obj) return undefined;
    if (key in obj) return obj[key];
    const snake = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    return obj[snake];
  };
  const sub = (key: string): Record<string, unknown> => {
    const v = get(row, key);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  };
  const colorsIn = sub("colors");
  const layoutIn = { ...row, ...sub("layout") };
  const typeIn = { ...row, ...sub("type"), ...sub("typography") };
  const effectsIn = { ...row, ...sub("effects") };
  const motionIn = { ...sub("motion"), ...sub("animation") };
  const extraIn = { ...colorsIn, ...sub("extraColors") };
  const accessIn = { ...sub("accessibility"), ...sub("a11y") };

  const accessibility: CustomThemeAccessibility = definedOnly({
    contrast: pick(get(accessIn, "contrast"), CUSTOM_THEME_CONTRAST_LEVELS),
    colorBlindSafe: bool(get(accessIn, "colorBlindSafe")),
    apca: bool(get(accessIn, "apca")),
  });
  const policy = contrastPolicy(accessibility);

  // ── Colour expressions ──
  // A field given as an expression is resolved and remembered in `refs`. A
  // remembered expression keeps applying while the field still holds what it
  // last resolved to, so it follows the colours it names; any other literal wins.
  const storedRefs = normalizeRefs(get(row, "refs"));
  const refs: Record<string, CustomThemeColorRef> = {};
  type Leaf = { hex?: string; expr?: string; keep?: string; stored?: CustomThemeColorRef };
  const leafOf = (path: string, value: unknown): Leaf => {
    if (isColorExpr(value)) return { expr: value.trim() };
    const hex = normalizeThemeHex(value);
    const stored = storedRefs[path];
    if (stored && (hex === undefined || hex === stored.value || hex === stored.was)) {
      return { expr: stored.expr, keep: hex, stored };
    }
    return { hex };
  };
  /** The value an expression leaf lands on, recording the ref. */
  const settle = (path: string, leaf: Leaf, resolved: string | undefined): string | undefined => {
    if (!leaf.expr) return leaf.hex;
    if (!resolved) return leaf.keep;
    refs[path] = { expr: leaf.expr, was: resolved };
    // Same inputs as last time: keep the stored (possibly contrast-repaired) value.
    return leaf.stored && leaf.keep && resolved === leaf.stored.was ? leaf.keep : resolved;
  };
  const resolveLeaf = (
    path: string,
    value: unknown,
    lookup: (name: string) => string | undefined,
  ): string | undefined => {
    const leaf = leafOf(path, value);
    return settle(path, leaf, leaf.expr ? evalColorExpr(leaf.expr, lookup) : undefined);
  };

  const schemeRaw = get(row, "scheme");
  let scheme: "light" | "dark" = schemeRaw === "light" || schemeRaw === "dark" ? schemeRaw : "dark";
  const bgIn = normalizeThemeHex(get(colorsIn, "bg") ?? get(colorsIn, "background"));
  if (schemeRaw !== "light" && schemeRaw !== "dark" && bgIn) {
    scheme = luminance(bgIn) > 0.4 ? "light" : "dark";
  }
  const paletteIn = sub("palette");
  const seed = normalizeThemeHex(get(paletteIn, "seed") ?? get(row, "seed"));
  const harmony = pick(get(paletteIn, "harmony") ?? get(row, "harmony"), CUSTOM_THEME_HARMONIES);
  const palette: CustomThemePalette | undefined = seed
    ? { seed, ...(harmony ? { harmony } : {}) }
    : undefined;
  const defaults = palette
    ? deriveThemePalette(palette.seed, scheme, palette.harmony, policy)
    : defaultCustomThemeColors(scheme);
  const aliases: Partial<Record<CustomThemeColorKey, string[]>> = {
    bg: ["background", "page"],
    surface: ["bg1", "pane", "panel"],
    raised: ["bg2"],
    overlay: ["bg3"],
    accent2: ["secondary", "accentSecondary"],
    accentInk: ["onAccent"],
    ok: ["success"],
    warn: ["warning"],
    info: ["notice"],
  };
  const colors = {} as CustomThemeColors;
  const given = new Set<CustomThemeColorKey>();
  const coreLeaves: Partial<Record<CustomThemeColorKey, Leaf>> = {};
  const coreExprs: Record<string, string> = {};
  for (const key of CUSTOM_THEME_COLOR_KEYS) {
    const candidates = [key, ...(aliases[key] ?? [])];
    let value: unknown;
    for (const name of candidates) {
      value = get(colorsIn, name);
      if (normalizeThemeHex(value) || isColorExpr(value)) break;
    }
    const leaf = leafOf(`colors.${key}`, value);
    if (leaf.hex) given.add(key);
    if (leaf.expr) {
      coreLeaves[key] = leaf;
      coreExprs[key] = leaf.expr;
    }
    colors[key] = leaf.hex ?? defaults[key];
  }
  // Derive missing surfaces and text tones from what was given, so a
  // three-colour spec still looks deliberate.
  const away = scheme === "light" ? "#000000" : "#ffffff";
  // A seeded palette already has a tuned ladder of surfaces and text tones.
  if (palette) for (const key of CUSTOM_THEME_COLOR_KEYS) given.add(key);
  for (const key of Object.keys(coreExprs)) given.add(key as CustomThemeColorKey);
  if (!given.has("surface")) colors.surface = mixHex(colors.bg, "#ffffff", 0.04);
  if (!given.has("raised")) colors.raised = mixHex(colors.bg, away, 0.06);
  if (!given.has("overlay")) colors.overlay = mixHex(colors.bg, away, 0.12);
  if (!given.has("muted")) colors.muted = mixHex(colors.text, colors.bg, 0.25);
  if (!given.has("faint")) colors.faint = mixHex(colors.text, colors.bg, 0.42);
  if (!given.has("info") && !palette) {
    // Older and three-colour specs: an info blue lit like the theme's own warn colour.
    const [warnL] = hexToOklch(colors.warn);
    colors.info = oklchToHex(clamp(warnL - 0.06, 0.4, 0.82), 0.14, 250);
  }
  const coreResolved = resolveColorExprs(coreExprs, themeColorLookup(colors));
  for (const [key, leaf] of Object.entries(coreLeaves) as Array<[CustomThemeColorKey, Leaf]>) {
    const value = settle(`colors.${key}`, leaf, coreResolved[key]);
    if (value) colors[key] = value;
  }

  const baseRaw = get(row, "base") ?? get(row, "style");
  const base = pick(baseRaw, THEME_STYLES);

  const layout: CustomThemeLayout = definedOnly({
    radius: clampNum(get(layoutIn, "radius"), 0, 32, 1),
    controls: pick(get(layoutIn, "controls"), CUSTOM_THEME_CONTROL_SHAPES),
    borderWidth: clampNum(get(layoutIn, "borderWidth"), 0, 4, 1),
    borderStyle: pick(get(layoutIn, "borderStyle"), CUSTOM_THEME_BORDER_STYLES),
    shadow: pick(get(layoutIn, "shadow"), CUSTOM_THEME_SHADOWS),
    pane: pick(get(layoutIn, "pane"), CUSTOM_THEME_PANES),
    background: pick(get(layoutIn, "background"), CUSTOM_THEME_BACKGROUNDS),
    sidebar: pick(get(layoutIn, "sidebar"), CUSTOM_THEME_SIDEBARS),
    bubble: pick(get(layoutIn, "bubble"), CUSTOM_THEME_BUBBLES),
    button: pick(get(layoutIn, "button"), CUSTOM_THEME_BUTTONS),
    density: pick(get(layoutIn, "density"), CUSTOM_THEME_DENSITIES),
    topbar: pick(get(layoutIn, "topbar"), CUSTOM_THEME_TOPBARS),
    borderColor: pick(get(layoutIn, "borderColor"), CUSTOM_THEME_BORDER_COLORS),
    focusRing: pick(get(layoutIn, "focusRing"), CUSTOM_THEME_FOCUS_RINGS),
    scrollbar: pick(get(layoutIn, "scrollbar"), CUSTOM_THEME_SCROLLBARS),
    blur: clampNum(get(layoutIn, "blur"), 0, 40, 1),
    messageWidth: clampNum(get(layoutIn, "messageWidth"), 560, 1200, 10),
    backgroundAngle: clampNum(get(layoutIn, "backgroundAngle"), 0, 360, 1),
    backgroundIntensity: clampNum(get(layoutIn, "backgroundIntensity"), 0, 1, 0.05),
    patternScale: clampNum(get(layoutIn, "patternScale"), 0.5, 4, 0.25),
    paneAccent: pick(get(layoutIn, "paneAccent"), CUSTOM_THEME_PANE_ACCENTS),
  });
  const type: CustomThemeType = definedOnly({
    font: pick(get(typeIn, "font"), CUSTOM_THEME_FONTS),
    headingFont: pick(get(typeIn, "headingFont"), CUSTOM_THEME_FONTS),
    headingCase: pick(get(typeIn, "headingCase"), CUSTOM_THEME_CASES),
    headingWeight: clampNum(get(typeIn, "headingWeight"), 300, 900, 100),
    headingTracking: clampNum(get(typeIn, "headingTracking"), -0.05, 0.3, 0.01),
    headingItalic: bool(get(typeIn, "headingItalic")),
    fontFamily: normalizeFontFamily(get(typeIn, "fontFamily")),
    headingFontFamily: normalizeFontFamily(get(typeIn, "headingFontFamily")),
    monoFont: pick(get(typeIn, "monoFont"), CUSTOM_THEME_FONTS),
    monoFontFamily: normalizeFontFamily(get(typeIn, "monoFontFamily")),
    scale: clampNum(get(typeIn, "scale"), 0.85, 1.3, 0.05),
    bodyWeight: clampNum(get(typeIn, "bodyWeight"), 300, 700, 100),
    bodyTracking: clampNum(get(typeIn, "bodyTracking"), -0.03, 0.1, 0.005),
    lineHeight: clampNum(get(typeIn, "lineHeight"), 1.2, 2, 0.05),
    headingStyle: pick(get(typeIn, "headingStyle"), CUSTOM_THEME_HEADING_STYLES),
    links: pick(get(typeIn, "links"), CUSTOM_THEME_LINK_STYLES),
    numerals: pick(get(typeIn, "numerals"), CUSTOM_THEME_NUMERALS),
  });
  const effects: CustomThemeEffects = definedOnly({
    scanlines: bool(get(effectsIn, "scanlines")),
    vignette: bool(get(effectsIn, "vignette")),
    lift: bool(get(effectsIn, "lift")),
    noise: bool(get(effectsIn, "noise")),
    glow: bool(get(effectsIn, "glow")),
    chromatic: bool(get(effectsIn, "chromatic")),
    frame: bool(get(effectsIn, "frame")),
    sheen: bool(get(effectsIn, "sheen")),
  });
  const motion: CustomThemeMotion = definedOnly({
    speed: pick(get(motionIn, "speed"), CUSTOM_THEME_SPEEDS),
    easing: pick(get(motionIn, "easing"), CUSTOM_THEME_EASINGS),
    enter: pick(get(motionIn, "enter"), CUSTOM_THEME_ENTRANCES),
    hover: pick(get(motionIn, "hover"), CUSTOM_THEME_HOVERS),
    backdrop: pick(get(motionIn, "backdrop"), CUSTOM_THEME_BACKDROP_MOTIONS),
  });

  const fixed = options.fixContrast === false ? colors : fixCustomThemeContrast(colors, policy);

  // Per-surface colours: literals first, then expressions (which may name each other).
  const extraRaw: CustomThemeExtraColors = {};
  const extraLeaves: Partial<Record<CustomThemeExtraColorKey, Leaf>> = {};
  const extraExprs: Record<string, string> = {};
  for (const key of CUSTOM_THEME_EXTRA_COLOR_KEYS) {
    const leaf = leafOf(`extraColors.${key}`, get(extraIn, key));
    if (leaf.hex) extraRaw[key] = leaf.hex;
    if (leaf.expr) {
      extraLeaves[key] = leaf;
      extraExprs[key] = leaf.expr;
    }
  }
  const extraResolved = resolveColorExprs(extraExprs, themeColorLookup(fixed, extraRaw));
  for (const [key, leaf] of Object.entries(extraLeaves) as Array<
    [CustomThemeExtraColorKey, Leaf]
  >) {
    const value = settle(`extraColors.${key}`, leaf, extraResolved[key]);
    if (value) extraRaw[key] = value;
  }
  const extraColors =
    options.fixContrast === false ? extraRaw : fixExtraColorContrast(extraRaw, fixed, policy);
  const lookup = themeColorLookup(fixed, extraColors);

  const bgColorsIn = get(layoutIn, "backgroundColors");
  if (Array.isArray(bgColorsIn)) {
    const list = bgColorsIn
      .map((value, i) => resolveLeaf(`layout.backgroundColors.${i}`, value, lookup))
      .filter((hex): hex is string => Boolean(hex))
      .slice(0, 4);
    if (list.length) layout.backgroundColors = list;
  }

  const codeRaw = get(row, "code");
  let code = codeRaw ? normalizeThemeCode(codeRaw, true) : undefined;
  if (code) {
    const leaf = (path: string, value: string | undefined) =>
      resolveLeaf(`code.${path}`, value, lookup);
    const record = <K extends string>(
      name: string,
      keys: readonly K[],
      rec: Partial<Record<K, string>> | undefined,
    ) => {
      const out = definedOnly(
        Object.fromEntries(keys.map((k) => [k, leaf(`${name}.${k}`, rec?.[k])])) as Partial<
          Record<K, string>
        >,
      );
      return Object.keys(out).length ? out : undefined;
    };
    code = definedOnly({
      syntax: record("syntax", CUSTOM_THEME_SYNTAX_KEYS, code.syntax),
      ansi: record("ansi", CUSTOM_THEME_ANSI_KEYS, code.ansi),
      diffAdd: leaf("diffAdd", code.diffAdd),
      diffDel: leaf("diffDel", code.diffDel),
    });
  }
  if (code && options.fixContrast !== false) {
    code = fixThemeReadability({
      colors: fixed,
      extraColors,
      layout: {},
      scheme,
      code,
      accessibility,
    } as unknown as CustomTheme).code;
  }

  let components = normalizeComponents(get(row, "components"));
  // Remembered expressions on component colours the input dropped come back too.
  for (const path of Object.keys(storedRefs)) {
    const [head, key, a, b] = path.split(".");
    if (head !== "components" || !(CUSTOM_THEME_COMPONENTS as readonly string[]).includes(key!))
      continue;
    const isState = b !== undefined;
    if (isState && !(CUSTOM_THEME_COMPONENT_STATES as readonly string[]).includes(a!)) continue;
    const field = isState ? b : a;
    if (field !== "fill" && field !== "text" && field !== "border") continue;
    components ??= {};
    const part = (components[key as CustomThemeComponentKey] ??= {});
    const holder = isState
      ? ((part as Record<string, Record<string, string>>)[a!] ??= {})
      : (part as Record<string, unknown>);
    if (holder[field] === undefined) holder[field] = storedRefs[path]!.expr;
  }
  if (components) {
    for (const [key, part] of Object.entries(components)) {
      for (const field of ["fill", "text", "border"] as const) {
        const resolved = resolveLeaf(`components.${key}.${field}`, part![field], lookup);
        if (resolved) part![field] = resolved;
        else delete part![field];
      }
      for (const state of CUSTOM_THEME_COMPONENT_STATES) {
        const s = part![state];
        if (!s) continue;
        for (const field of ["fill", "text", "border"] as const) {
          const resolved = resolveLeaf(`components.${key}.${state}.${field}`, s[field], lookup);
          if (resolved) s[field] = resolved;
          else delete s[field];
        }
        if (!Object.keys(s).length) delete part![state];
      }
    }
  }
  const variants = normalizeVariants(get(row, "variants"));
  const extendsRef = normalizeExtends(get(row, "extends"));
  const overrides = extendsRef ? normalizeOverrides(get(row, "overrides")) : undefined;

  const backdrop = normalizeThemeBackdrop(get(row, "backdrop"));
  const name = cleanText(get(row, "name"), 40) || "Untitled theme";
  const now = options.now ?? new Date().toISOString();
  const keepId = options.id ?? get(row, "id");
  const id = isCustomThemeId(keepId) ? keepId : newCustomThemeId(name, options.taken ?? []);
  const originRaw = get(row, "origin");
  const createdAt = typeof get(row, "createdAt") === "string" ? String(get(row, "createdAt")) : now;
  const theme: CustomTheme = {
    id,
    name,
    summary: cleanText(get(row, "summary") ?? get(row, "description"), 160),
    scheme,
    ...(base ? { base } : {}),
    colors: fixed,
    ...(palette ? { palette } : {}),
    ...(Object.keys(extraColors).length ? { extraColors } : {}),
    layout,
    type,
    effects,
    ...(get(row, "quietEffects") === true ? { quietEffects: true } : {}),
    ...(backdrop ? { backdrop } : {}),
    ...(Object.keys(motion).length ? { motion } : {}),
    ...(code ? { code } : {}),
    ...(components && Object.keys(components).length ? { components } : {}),
    ...(get(row, "adaptive") === true ? { adaptive: true } : {}),
    ...(variants ? { variants } : {}),
    ...(Object.keys(accessibility).length ? { accessibility } : {}),
    ...(extendsRef ? { extends: extendsRef } : {}),
    ...(overrides ? { overrides } : {}),
    specVersion: CUSTOM_THEME_SPEC_VERSION,
    origin: options.origin ?? (originRaw === "ai" ? "ai" : "user"),
    createdAt,
    updatedAt:
      options.now ??
      (typeof get(row, "updatedAt") === "string" ? String(get(row, "updatedAt")) : now),
  };
  // Gradient fills and surface text are checked against the finished layout.
  const done = options.fixContrast === false ? theme : fixThemeReadability(theme);
  // Each ref remembers the value it landed on, so a later edit to that field is noticed.
  for (const [path, ref] of Object.entries(refs)) {
    const value = normalizeThemeHex(readPath(done, path));
    if (value) ref.value = value;
  }
  return Object.keys(refs).length ? { ...done, refs } : done;
}

/** Load-side normalizer for config.customThemes. Drops junk, de-dupes ids, caps the count. */
/**
 * Row-level normalizer (no inheritance). normalizeCustomThemes() in
 * themeInheritance.ts adds re-merging of `extends` on top.
 */
export function normalizeCustomThemeRows(raw: unknown): CustomTheme[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomTheme[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const id = (row as { id?: unknown }).id;
    if (!isCustomThemeId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(customThemeFromInput(row, { id, fixContrast: false }));
    if (out.length >= MAX_CUSTOM_THEMES) break;
  }
  return out;
}

/** The four swatches shown on a theme card. */
export function customThemeSwatches(theme: CustomTheme): [string, string, string, string] {
  return [theme.colors.bg, theme.colors.raised, theme.colors.accent, theme.colors.accent2];
}

// ─────────────────────────── CSS ───────────────────────────

const SHADOWS: Record<CustomThemeShadow, (c: CustomThemeColors) => [string, string]> = {
  none: () => ["none", "none"],
  soft: (c) => [
    `0 1px 2px rgba(${rgbList(c.text)}, 0.08)`,
    `0 10px 30px rgba(${rgbList(c.text)}, 0.12)`,
  ],
  lifted: (c) => [
    `0 2px 4px rgba(${rgbList(c.text)}, 0.12)`,
    `0 22px 50px -12px rgba(0, 0, 0, 0.45)`,
  ],
  hard: (c) => [`2px 2px 0 ${c.text}`, `5px 5px 0 ${c.text}`],
  glow: (c) => [
    `0 0 8px rgba(${rgbList(c.accent)}, 0.35)`,
    `0 0 0 1px rgba(${rgbList(c.accent)}, 0.5), 0 0 22px rgba(${rgbList(c.accent)}, 0.35)`,
  ],
  layered: (c) => [
    `0 1px 1px rgba(${rgbList(c.text)}, 0.06), 0 2px 4px rgba(0, 0, 0, 0.06)`,
    `0 1px 1px rgba(0, 0, 0, 0.08), 0 4px 8px rgba(0, 0, 0, 0.08), 0 16px 32px -8px rgba(0, 0, 0, 0.24)`,
  ],
};

function round(n: number, places = 2): string {
  return String(Number(n.toFixed(places)));
}

/** One repeating SVG tile as a background layer. Shapes only ever hold numbers and rgba() colours. */
function svgTile(shapes: string[], w: number, h: number, size: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'>${shapes.join("")}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 0 0 / ${size}`;
}

/** Small filled shapes, about 24px across and centred on 0,0, for the scattered backdrops. */
const GLYPHS = {
  hearts: "M0 10C-14 0 -11 -10 -5 -10Q-1 -10 0 -5Q1 -10 5 -10C11 -10 14 0 0 10Z",
  bats: "M0 -3L2 -6L3 -3Q8 -9 17 -7Q12 -3 12 3Q8 0 6 4Q3 2 0 8Q-3 2 -6 4Q-8 0 -12 3Q-12 -3 -17 -7Q-8 -9 -3 -3L-2 -6Z",
  leaves: "M0 13L-0.8 7Q-10 5 -7 -3Q-5 -9 0 -13Q5 -9 7 -3Q10 5 0.8 7Z",
  clovers:
    "M0 0C-9 -3 -7 -12 0 -8C7 -12 9 -3 0 0C6 -7 14 -1 9 4C9 11 0 9 0 0C0 9 -9 11 -9 4C-14 -1 -6 -7 0 0ZM-0.7 1Q0 8 3 13L4.6 12Q1.6 7 0.7 1Z",
  stars: "M0 -11Q1.5 -1.5 11 0Q1.5 1.5 0 11Q-1.5 1.5 -11 0Q-1.5 -1.5 0 -11Z",
} as const;

/** Where scattered shapes sit in a 360px tile: x, y, turn in degrees, scale. */
const SCATTER: ReadonlyArray<readonly [number, number, number, number]> = [
  [50, 45, -18, 1],
  [170, 30, 24, 0.6],
  [290, 70, 12, 1.15],
  [110, 130, 40, 0.75],
  [225, 150, -30, 0.95],
  [330, 180, 20, 0.55],
  [40, 215, 8, 0.6],
  [150, 240, -14, 1.1],
  [270, 260, 34, 0.7],
  [70, 315, -36, 0.9],
  [200, 325, 16, 0.55],
  [325, 320, -10, 0.95],
];

/** Lines from a centre, between two radii: snowflake arms and firework sparks. */
function spokes(x: number, y: number, count: number, from: number, to: number): string {
  let d = "";
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const at = (r: number) => `${round(x + Math.cos(t) * r, 1)} ${round(y + Math.sin(t) * r, 1)}`;
    d += `M${at(from)}L${at(to)}`;
  }
  return d;
}

/**
 * Height in px (at patternScale 1) after which a pattern repeats, so "fall" can
 * loop without a jump. Patterns missing here do not tile and drift instead.
 */
const FALL_PERIOD: Partial<Record<CustomThemeBackground, number>> = {
  dots: 480,
  grid: 480,
  lines: 476,
  checker: 480,
  zigzag: 480,
  waves: 480,
  halftone: 476,
  bricks: 480,
  snow: 480,
  fireworks: 640,
  confetti: 360,
  lights: 440,
  hearts: 360,
  bats: 360,
  leaves: 360,
  clovers: 360,
  stars: 360,
  bubbles: 360,
  blizzard: 360,
  pines: 360,
  snowmen: 360,
  santa: 360,
};

function backgroundLayers(
  kind: CustomThemeBackground,
  c: CustomThemeColors,
  l: CustomThemeLayout,
): string | undefined {
  const strength = (l.backgroundIntensity ?? 0.5) * 2;
  const k = l.patternScale ?? 1;
  const px = (n: number) => `${round(n * k, 1)}px`;
  const angle = l.backgroundAngle;
  const line = `rgba(${rgbList(c.text)}, ${round(0.07 * strength, 3)})`;
  const stops = l.backgroundColors?.length ? l.backgroundColors : [c.accent, c.accent2];
  const tint = (i: number, alpha = 0.16) =>
    `rgba(${rgbList(stops[i % stops.length]!)}, ${round(alpha * strength, 3)})`;
  const a = tint(0);
  const b = tint(1);
  // Character backdrops: opaque parts, one group opacity per figure.
  const solid = (i: number) => `rgb(${rgbList(stops[i % stops.length]!)})`;
  const fade = round(Math.min(1, 0.45 * strength), 3);
  const figureTile = (
    figure: string,
    filler: (spot: (typeof SCATTER)[number], i: number) => string,
  ) =>
    svgTile(
      SCATTER.map((spot, i) => {
        const [x, y, deg, size] = spot;
        // The larger spots hold a figure, the smaller ones whatever goes between.
        return size < 0.9
          ? filler(spot, i)
          : `<g transform='translate(${x} ${y}) rotate(${round(deg / 4, 1)}) scale(${size})' opacity='${fade}'>${figure}</g>`;
      }),
      360,
      360,
      `${px(360)} ${px(360)}`,
    );
  switch (kind) {
    case "solid":
      return undefined;
    case "gradient": {
      const mids =
        stops.length > 2 ? stops.slice(1, -1).map((_, i) => tint(i + 1)) : ["transparent 45%"];
      return `linear-gradient(${angle ?? 160}deg, ${a}, ${mids.join(", ")}, ${tint(stops.length > 2 ? stops.length - 1 : 1)})`;
    }
    case "mesh":
      return `radial-gradient(60% 50% at 0% 0%, ${a}, transparent 70%), radial-gradient(55% 50% at 100% 15%, ${b}, transparent 70%), radial-gradient(60% 60% at 50% 110%, ${tint(2)}, transparent 70%)`;
    case "aurora":
      return `radial-gradient(70% 40% at 20% 0%, ${tint(0, 0.26)}, transparent 70%), radial-gradient(60% 45% at 80% 5%, ${tint(1, 0.24)}, transparent 70%), radial-gradient(50% 35% at 50% 25%, ${tint(2, 0.18)}, transparent 75%), linear-gradient(to bottom, ${tint(3, 0.08)}, transparent 60%)`;
    case "spotlight":
      return `radial-gradient(80% 65% at 50% 30%, ${tint(0, 0.2)}, transparent 70%)`;
    case "dots":
      return `radial-gradient(${line} 1.2px, transparent 1.6px) 0 0 / ${px(16)} ${px(16)}`;
    case "grid":
      return `linear-gradient(${line} 1px, transparent 1px) 0 0 / ${px(24)} ${px(24)}, linear-gradient(90deg, ${line} 1px, transparent 1px) 0 0 / ${px(24)} ${px(24)}`;
    case "lines":
      return `repeating-linear-gradient(to bottom, transparent 0 ${px(27)}, ${line} ${px(27)} ${px(28)})`;
    case "diagonal":
      return `repeating-linear-gradient(${angle ?? 135}deg, transparent 0 ${px(10)}, ${line} ${px(10)} ${px(11)})`;
    case "crosshatch":
      return `repeating-linear-gradient(45deg, transparent 0 ${px(12)}, ${line} ${px(12)} ${px(13)}), repeating-linear-gradient(-45deg, transparent 0 ${px(12)}, ${line} ${px(12)} ${px(13)})`;
    case "stripes":
      return `repeating-linear-gradient(${angle ?? 90}deg, ${tint(0, 0.06)} 0 ${px(28)}, transparent ${px(28)} ${px(56)})`;
    case "checker":
      return `conic-gradient(${line} 25%, transparent 0 50%, ${line} 0 75%, transparent 0) 0 0 / ${px(32)} ${px(32)}`;
    case "rings":
      return `repeating-radial-gradient(circle at 50% 40%, transparent 0 ${px(22)}, ${line} ${px(22)} ${px(23)})`;
    case "grain":
      return `radial-gradient(rgba(${rgbList(c.text)}, ${round(0.05 * strength, 3)}) 0.7px, transparent 1px) 0 0 / ${px(5)} ${px(5)}, radial-gradient(rgba(${rgbList(c.text)}, ${round(0.04 * strength, 3)}) 0.7px, transparent 1px) 2px 3px / ${px(7)} ${px(7)}`;
    case "sunburst": {
      const ray = `${round(6 * k, 1)}deg`;
      return `repeating-conic-gradient(from ${angle ?? 0}deg at 50% 32%, ${tint(0, 0.05)} 0 ${ray}, transparent ${ray} calc(${ray} * 2)), radial-gradient(60% 50% at 50% 32%, ${tint(1, 0.14)}, transparent 70%)`;
    }
    case "plaid":
      return `repeating-linear-gradient(0deg, ${tint(0, 0.09)} 0 ${px(14)}, transparent ${px(14)} ${px(44)}), repeating-linear-gradient(90deg, ${tint(1, 0.09)} 0 ${px(14)}, transparent ${px(14)} ${px(44)}), repeating-linear-gradient(${angle ?? 45}deg, ${line} 0 1px, transparent 1px ${px(6)})`;
    case "zigzag": {
      const tile = `${px(24)} ${px(24)}`;
      return [135, 225, 315, 45]
        .map(
          (deg, i) =>
            `linear-gradient(${deg}deg, ${line} 25%, transparent 25%) ${i < 2 ? `-${px(12)}` : "0"} 0 / ${tile}`,
        )
        .join(", ");
    }
    case "waves": {
      const ring = (at: string) =>
        `radial-gradient(circle at ${at}, transparent ${px(14)}, ${line} ${px(14)} ${px(15.5)}, transparent ${px(16)})`;
      return `${ring("50% 0")} 0 0 / ${px(40)} ${px(20)}, ${ring("50% 100%")} ${px(20)} ${px(10)} / ${px(40)} ${px(20)}`;
    }
    case "halftone":
      return `radial-gradient(${tint(0, 0.2)} 24%, transparent 26%) 0 0 / ${px(14)} ${px(14)}, radial-gradient(${tint(1, 0.14)} 24%, transparent 26%) ${px(7)} ${px(7)} / ${px(14)} ${px(14)}`;
    case "bricks": {
      // Courses every 24px; the vertical joints only fill half a 48px tile, offset per row.
      const joint = `conic-gradient(at 1px 50%, transparent 75%, ${line} 0)`;
      return `linear-gradient(${line} 1px, transparent 1px) 0 0 / ${px(48)} ${px(24)}, ${joint} 0 0 / ${px(48)} ${px(48)}, ${joint} ${px(24)} ${px(24)} / ${px(48)} ${px(48)}`;
    }
    case "snow": {
      const flakes: Array<[number, number, number]> = [
        [60, 70, 11],
        [300, 40, 8],
        [410, 210, 12],
        [170, 250, 9],
        [70, 400, 8],
        [320, 390, 11],
      ];
      const dots: Array<[number, number, number]> = [
        [150, 30, 2.4],
        [225, 120, 3],
        [380, 110, 2],
        [30, 190, 2.6],
        [120, 160, 1.8],
        [280, 220, 2.2],
        [450, 320, 3],
        [230, 330, 2],
        [150, 350, 2.8],
        [390, 300, 1.8],
        [20, 300, 2],
        [200, 440, 2.4],
        [440, 450, 2.2],
        [340, 160, 1.6],
        [460, 30, 2.4],
      ];
      return svgTile(
        [
          ...flakes.map(
            ([x, y, r], i) =>
              `<path d='${spokes(x, y, 6, 0, r)}' stroke='${tint(i, 0.34)}' stroke-width='1.5' stroke-linecap='round'/><circle cx='${x}' cy='${y}' r='${round(r * 0.55, 1)}' fill='none' stroke='${tint(i, 0.22)}'/>`,
          ),
          ...dots.map(
            ([x, y, r], i) => `<circle cx='${x}' cy='${y}' r='${r}' fill='${tint(i, 0.34)}'/>`,
          ),
        ],
        480,
        480,
        `${px(480)} ${px(480)}`,
      );
    }
    case "fireworks": {
      const bursts: Array<[number, number, number, number]> = [
        [150, 150, 110, 20],
        [470, 110, 74, 16],
        [340, 350, 92, 18],
        [100, 480, 66, 14],
        [528, 500, 104, 20],
      ];
      return svgTile(
        bursts.map(([x, y, r, n], i) => {
          const c1 = tint(i, 0.34);
          // Zero-length round-capped spokes draw the spark at the end of each trail.
          return `<g fill='none' stroke='${c1}' stroke-linecap='round'><path d='${spokes(x, y, n, r * 0.34, r * 0.84)}' stroke-width='1.6'/><path d='${spokes(x, y, n, r, r)}' stroke-width='5'/><path d='${spokes(x, y, n / 2, r * 0.12, r * 0.24)}' stroke='${tint(i + 1, 0.34)}' stroke-width='2'/></g>`;
        }),
        640,
        640,
        `${px(640)} ${px(640)}`,
      );
    }
    case "confetti": {
      const bits: Array<[number, number, number]> = [
        [40, 40, 20],
        [130, 24, -35],
        [220, 62, 60],
        [316, 34, -15],
        [84, 118, 75],
        [180, 140, 10],
        [276, 128, -50],
        [336, 176, 35],
        [30, 206, -25],
        [126, 224, 45],
        [222, 218, -70],
        [298, 262, 15],
        [70, 300, 55],
        [168, 312, -10],
        [250, 326, 30],
        [332, 330, -60],
      ];
      return svgTile(
        bits.map(([x, y, deg], i) => {
          const fill = tint(i, 0.36);
          const at = `transform='translate(${x} ${y}) rotate(${deg})'`;
          if (i % 4 === 1) return `<circle cx='${x}' cy='${y}' r='3.4' fill='${fill}'/>`;
          if (i % 4 === 3)
            return `<path ${at} d='M-9 0q3 -6 6 0t6 0t6 0' fill='none' stroke='${fill}' stroke-width='2' stroke-linecap='round'/>`;
          return `<rect ${at} x='-5.5' y='-2.5' width='11' height='5' rx='1' fill='${fill}'/>`;
        }),
        360,
        360,
        `${px(360)} ${px(360)}`,
      );
    }
    case "hearts":
    case "bats":
    case "leaves":
    case "clovers":
    case "stars":
      return svgTile(
        SCATTER.map(
          ([x, y, deg, size], i) =>
            // Bats and stars stay close to upright; the rest tumble.
            `<path d='${GLYPHS[kind]}' transform='translate(${x} ${y}) rotate(${kind === "bats" || kind === "stars" ? round(deg / 3, 1) : deg}) scale(${size})' fill='${tint(i, 0.3)}'/>`,
        ),
        360,
        360,
        `${px(360)} ${px(360)}`,
      );
    case "bubbles":
      return svgTile(
        SCATTER.map(([x, y, , size], i) => {
          const r = round(size * 14, 1);
          const shine = round(size * 9, 1);
          return `<g transform='translate(${x} ${y})' stroke='${tint(i, 0.34)}' stroke-width='1.5' stroke-linecap='round'><circle r='${r}' fill='${tint(i, 0.07)}'/><path d='M-${shine} 0A${shine} ${shine} 0 0 1 0 -${shine}' fill='none'/></g>`;
        }),
        360,
        360,
        `${px(360)} ${px(360)}`,
      );
    case "blizzard": {
      // Dense driven snow. A small fixed-seed generator scatters it, so it looks
      // random but compiles to the same CSS every time.
      let seed = 7;
      const next = (span: number) => {
        seed = (seed * 16807) % 2147483647;
        return seed % span;
      };
      const flecks: string[] = [];
      for (let i = 0; i < 110; i++) {
        const x = 8 + next(344);
        const y = 12 + next(336);
        const r = [0.9, 1.6, 1.2, 2.4][i % 4]!;
        flecks.push(
          i % 5 === 0
            ? `<path d='M${x} ${y - 9}l-3 18' stroke='${tint(i, 0.2)}' stroke-width='1.4' stroke-linecap='round'/>`
            : `<circle cx='${x}' cy='${y}' r='${r}' fill='${tint(i, 0.34)}'/>`,
        );
      }
      return svgTile(flecks, 360, 360, `${px(360)} ${px(360)}`);
    }
    case "pines": {
      // First colour is the tree, second the snow on its boughs and in the air.
      const trees = SCATTER.filter((_, i) => i % 2 === 0);
      const flakes = SCATTER.filter((_, i) => i % 2 === 1);
      return svgTile(
        [
          ...trees.map(
            ([x, y, , size]) =>
              `<g transform='translate(${x} ${y}) scale(${round(size * 1.3, 2)})'><path d='M0 -22L8 -9H5L12 3H8L16 16H2V22H-2V16H-16L-8 3H-12L-5 -9H-8Z' fill='${tint(0, 0.3)}'/><path d='M0 -22L5 -14Q2 -11 0 -14Q-2 -11 -5 -14ZM-7 -5L-10 0Q-6 2 -4 -1Q0 3 4 -1Q6 2 10 0L7 -5Q0 -2 -7 -5ZM-10 7L-14 13Q-9 15 -6 11Q0 16 6 11Q9 15 14 13L10 7Q0 11 -10 7Z' fill='${tint(1, 0.4)}'/></g>`,
          ),
          ...flakes.map(
            ([x, y, , size]) =>
              `<circle cx='${x}' cy='${y}' r='${round(size * 3.2, 1)}' fill='${tint(1, 0.4)}'/>`,
          ),
        ],
        360,
        360,
        `${px(360)} ${px(360)}`,
      );
    }
    case "snowmen": {
      // Colours in order: snow, hat and coal, scarf, carrot. Each figure is drawn
      // solid and faded as a group, so its overlapping parts do not show through.
      const [snow, coal, scarf, carrot] = [0, 1, 2, 3].map(solid);
      const figure = `<path d='M-11 3L-24 -5M-20 -3L-22 -10M11 3L24 -5M20 -3L22 -10' fill='none' stroke='${coal}' stroke-width='1.8' stroke-linecap='round'/><g fill='${snow}' stroke='${coal}' stroke-opacity='0.35'><circle cy='19' r='15'/><circle cy='1' r='11.5'/><circle cy='-14' r='9'/></g><path d='M-12 -20H12V-22.5H7V-35H-7V-22.5H-12Z' fill='${coal}'/><path d='M-7 -26H7V-22.5H-7ZM-9 -8Q0 -3 9 -8L10 -4Q7 -2 5 -1.5L7 9L2 10L0.5 -0.5Q-6 -0.5 -10 -4Z' fill='${scarf}'/><path d='M0 -15L12 -12L0 -11Z' fill='${carrot}'/><g fill='${coal}'><circle cx='-3.5' cy='-16' r='1.4'/><circle cx='3.5' cy='-16' r='1.4'/><circle cx='-2' cy='4' r='1.4'/><circle cy='13' r='1.6'/><circle cy='20' r='1.6'/></g>`;
      return figureTile(
        figure,
        ([x, y, , size]) =>
          `<circle cx='${x}' cy='${y}' r='${round(size * 6, 1)}' fill='${tint(0, 0.6)}'/>`,
      );
    }
    case "santa": {
      // Colours in order: suit, fur and beard, skin, gold. Presents fill the gaps.
      const [suit, fur, skin, gold] = [0, 1, 2, 3].map(solid);
      const figure = `<path d='M-15 -8Q-14 -31 5 -31Q20 -30 23 -12L18 -11Q15 -19 11 -19Q14 -14 15 -8Z' fill='${suit}'/><circle cx='21' cy='-9' r='5' fill='${fur}'/><path d='M-14 -5H14V8H-14Z' fill='${skin}'/><path d='M-16 1Q-13 4 -10 3Q-5 7 0 5Q5 7 10 3Q13 4 16 1Q19 18 9 25Q4 28 0 33Q-4 28 -9 25Q-19 18 -16 1Z' fill='${fur}'/><rect x='-18' y='-11' width='36' height='8' rx='4' fill='${fur}'/><path d='M0 7Q-6 3 -11 9Q-5 13 0 9Q5 13 11 9Q6 3 0 7Z' fill='${skin}' fill-opacity='0.45'/><circle cy='4' r='2.8' fill='${suit}'/><path d='M-3.5 13Q0 17 3.5 13Z' fill='${suit}'/><g fill='#26181a'><circle cx='-5.5' cy='0' r='1.5'/><circle cx='5.5' cy='0' r='1.5'/></g>`;
      return figureTile(
        figure,
        ([x, y, deg, size]) =>
          `<g transform='translate(${x} ${y}) rotate(${round(deg / 2, 1)}) scale(${size})' opacity='${fade}'><rect x='-13' y='-9' width='26' height='22' rx='2' fill='${suit}'/><path d='M-2.5 -9H2.5V13H-2.5ZM-13 -1H13V3H-13Z' fill='${gold}'/><path d='M0 -9Q-12 -10 -8 -16Q-3 -18 0 -9Q3 -18 8 -16Q12 -10 0 -9Z' fill='none' stroke='${gold}' stroke-width='2.4'/></g>`,
      );
    }
    case "lights": {
      // Two swags of wire per tile, the second row offset by half a swag.
      const wire = `rgba(${rgbList(c.text)}, ${round(0.13 * strength, 3)})`;
      const swag = (x: number, y: number) => `M${x} ${y}q160 90 320 0`;
      const bulbs: string[] = [];
      for (const [row, y0, shift] of [
        [0, 30, 0],
        [1, 250, 160],
      ] as const)
        for (let i = 0; i < 6; i++) {
          const t = (i + 0.5) / 6;
          const x = round((320 * t + shift) % 320, 1);
          const y = y0 + 180 * t * (1 - t);
          const at = (dy: number) => round(y + dy, 1);
          const n = i + row;
          bulbs.push(
            `<circle cx='${x}' cy='${at(11)}' r='15' fill='${tint(n, 0.09)}'/><rect x='${round(Number(x) - 2, 1)}' y='${at(0)}' width='4' height='5' fill='${wire}'/><ellipse cx='${x}' cy='${at(11)}' rx='4.6' ry='7' fill='${tint(n, 0.46)}'/>`,
          );
        }
      return svgTile(
        [
          `<path d='${swag(0, 30)}${swag(-160, 250)}${swag(160, 250)}' fill='none' stroke='${wire}' stroke-width='1.5'/>`,
          ...bulbs,
        ],
        320,
        440,
        `${px(320)} ${px(440)}`,
      );
    }
  }
}

const SPACE_TOKENS: Array<[string, number]> = [
  ["--space-0-5", 2],
  ["--space-1", 4],
  ["--space-1-5", 6],
  ["--space-2", 8],
  ["--space-2-5", 10],
  ["--space-3", 12],
  ["--space-3-5", 14],
  ["--space-4", 16],
  ["--space-5", 20],
  ["--space-6", 24],
  ["--space-7", 28],
  ["--space-8", 32],
  ["--space-10", 40],
  ["--space-12", 48],
];

const TYPE_TOKENS: Array<[string, number]> = [
  ["--type-2xs", 12],
  ["--type-xs", 12],
  ["--type-sm", 13],
  ["--type-md", 14],
  ["--type-body", 14],
  ["--type-lg", 16],
  ["--type-xl", 18],
  ["--type-2xl", 22],
  ["--type-3xl", 28],
];

const DENSITY_SCALE: Record<CustomThemeDensity, number> = {
  compact: 0.8,
  cozy: 1,
  spacious: 1.25,
};

const SPEED_SCALE: Record<CustomThemeSpeed, number> = {
  instant: 0,
  fast: 0.6,
  normal: 1,
  relaxed: 1.5,
  slow: 2.2,
};

const EASINGS: Record<CustomThemeEasing, [string, string]> = {
  standard: ["cubic-bezier(0.2, 0, 0, 1)", "cubic-bezier(0.4, 0, 0.2, 1)"],
  smooth: ["cubic-bezier(0.45, 0, 0.55, 1)", "cubic-bezier(0.65, 0, 0.35, 1)"],
  snappy: ["cubic-bezier(0.2, 0.9, 0.1, 1)", "cubic-bezier(0.3, 1, 0.2, 1)"],
  bouncy: ["cubic-bezier(0.34, 1.56, 0.64, 1)", "cubic-bezier(0.68, -0.4, 0.27, 1.4)"],
  linear: ["linear", "linear"],
};

const ENTRANCE_FRAMES: Record<Exclude<CustomThemeEntrance, "none">, string> = {
  fade: "from { opacity: 0; }",
  rise: "from { opacity: 0; transform: translateY(10px); }",
  slide: "from { opacity: 0; transform: translateX(-14px); }",
  pop: "from { opacity: 0; transform: scale(0.94); }",
  blur: "from { opacity: 0; filter: blur(6px); }",
  drop: "from { opacity: 0; transform: translateY(-12px); }",
  unfold: "from { opacity: 0; clip-path: inset(0 0 100% 0); }",
  flip: "from { opacity: 0; transform: perspective(700px) rotateX(-22deg); transform-origin: 50% 0; }",
};

/** Turbulence noise as a data URI (constant; no spec data in it). */
const NOISE_SVG =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

/** Web fonts one theme needs loaded (named families plus preset fonts not bundled). */
export function customThemeWebFonts(theme: CustomTheme): string[] {
  const t = theme.type;
  const out = new Set<string>();
  for (const family of [t.fontFamily, t.headingFontFamily, t.monoFontFamily]) {
    const name = normalizeFontFamily(family);
    if (name) out.add(name);
  }
  for (const preset of [t.font, t.headingFont, t.monoFont]) {
    const name = preset ? PRESET_WEB_FONTS[preset] : undefined;
    if (name) out.add(name);
  }
  return [...out];
}

/**
 * CSS for one generated theme. Tokens go on [data-theme="<id>"]; component
 * rules sit in @scope so they only touch that theme's surface (the app, its
 * card, or its preview), like the built-in style groups.
 */
export function customThemeCss(theme: CustomTheme, draft = false): string {
  if (!isCustomThemeId(theme.id)) return "";
  return themeSpecCss(theme, theme.id, draft);
}

const SPEC_SELECTOR_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * The engine behind generated and crafted built-in themes: CSS for a spec,
 * keyed to `[data-theme="<selectorId>"]`. Ids are restricted to lowercase
 * letters, digits and dashes so they can never break out of the selector.
 */
export function themeSpecCss(theme: CustomTheme, selectorId: string, draft = false): string {
  if (!SPEC_SELECTOR_ID_RE.test(selectorId)) return "";
  const css = themeSchemeCss(theme, selectorId, draft);
  if (!theme.adaptive) return css;
  // The other scheme compiles from mirrored colours and takes over with the system setting.
  const other = theme.scheme === "light" ? "dark" : "light";
  const alt = themeSchemeCss(themeForScheme(theme, other), selectorId, draft)
    .split("\n")
    .map((line) => (line ? `  ${line}` : line))
    .join("\n");
  return `${css}\n@media (prefers-color-scheme: ${other}) {\n${alt}\n}`;
}

function adjustLightness(hex: string, delta: number): string {
  const [L, C, h] = hexToOklch(hex);
  return oklchToHex(L + delta, C, h);
}

/** The core colour tokens for one set of colours (used by the contrast-boost block). */
function coreColorVars(theme: CustomTheme, policy: ContrastPolicy): string[] {
  const c = theme.colors;
  const ink = rgbList(c.text);
  const light = theme.scheme === "light";
  return [
    `--bg: ${c.bg}`,
    `--bg-1: ${c.surface}`,
    `--bg-2: ${c.raised}`,
    `--bg-3: ${c.overlay}`,
    `--text: ${c.text}`,
    `--muted: ${c.muted}`,
    `--faint: ${c.faint}`,
    `--accent: ${c.accent}`,
    `--accent-2: ${c.accent2}`,
    `--accent-ink: ${c.accentInk}`,
    `--accent-text: ${theme.extraColors?.link ?? customAccentText(c, policy)}`,
    `--danger: ${c.danger}`,
    `--ok: ${c.ok}`,
    `--warn: ${c.warn}`,
    `--info: ${c.info}`,
    `--line: rgba(${ink}, ${light ? 0.3 : 0.32})`,
    `--line-strong: ${c.text}`,
  ];
}

/**
 * Media blocks every engine theme gets: a stronger palette when the system
 * asks for more contrast, and a clean fallback for forced colours (Windows
 * High Contrast), where decoration that carries meaning would otherwise vanish.
 */
function accessibilityMediaCss(theme: CustomTheme, sel: string): string[] {
  const out: string[] = [];
  const level = theme.accessibility?.contrast ?? "standard";
  if (level !== "max") {
    const boosted = fixThemeReadability({
      ...theme,
      accessibility: { ...theme.accessibility, contrast: level === "standard" ? "more" : "max" },
    });
    const policy = themeContrastPolicy(boosted);
    const decls = coreColorVars(boosted, policy).map((d) => `    ${d};`);
    out.push(
      `@media (prefers-contrast: more) {\n  ${sel} {\n${decls.join("\n")}\n  }\n  ${sel} :is(.composer, .empty-composer, .modal, .menu-pop, .btn) {\n    border-color: var(--line-strong);\n  }\n}`,
    );
  }
  out.push(
    [
      "@media (forced-colors: active) {",
      `  html${sel}::before,`,
      `  html${sel}::after,`,
      `  html${sel} body::before,`,
      `  html${sel} body::after,`,
      `  html${sel} #root::after {`,
      "    display: none;",
      "  }",
      `  ${sel} :is(h1, h2, h3, .btn, .composer, .modal, .menu-pop, .msg .bubble) {`,
      "    background-image: none;",
      "    text-shadow: none;",
      "    filter: none;",
      "    -webkit-text-fill-color: currentColor;",
      "    -webkit-text-stroke: 0;",
      "  }",
      `  ${sel} :focus-visible {`,
      "    outline: 2px solid Highlight;",
      "    outline-offset: 2px;",
      "  }",
      "}",
    ].join("\n"),
  );
  return out;
}

/** Rail buttons plus the closed "More" toggle, which is a summary; open, it has its own fill. */
const RAIL_ITEMS = ".side-rail button,\n  .side-rail .rail-more:not([open]) > summary";

const COMPONENT_SELECTORS: Record<CustomThemeComponentKey, string> = {
  modal: ".modal",
  composer: ".composer,\n  .empty-composer",
  menu: ".menu-pop",
  button: ".btn:not(.icon):not(.chip)",
  input:
    'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]),\n  textarea,\n  select',
  bubble: ".msg .bubble",
  sidebar: ".sidebar",
  topbar: ".topbar",
  rail: ".side-rail",
};

function themeSchemeCss(theme: CustomTheme, selectorId: string, draft: boolean): string {
  const c = theme.colors;
  const x = theme.extraColors ?? {};
  const m = theme.quietEffects ? {} : (theme.motion ?? {});
  const sel = `[data-theme="${selectorId}"]${draft ? "[data-theme-draft]" : ""}`;
  const scope = `@scope (${sel}) to ([data-theme]:not(${sel}))`;
  const light = theme.scheme === "light";
  const ink = rgbList(c.text);
  const { layout: l, type: t } = theme;
  const e = theme.quietEffects ? {} : theme.effects;
  const terminal = x.terminal ?? (light ? "#1d1f22" : mixHex(c.bg, "#000000", 0.3));
  const terminalText =
    x.terminalText ?? (x.terminal ? inkOn(terminal, c.text) : light ? "#e6e6e2" : c.text);
  const lineColor = x.border ?? undefined;
  const policy = themeContrastPolicy(theme);
  const vars: Array<[string, string]> = [
    ["color-scheme", theme.scheme],
    ["--bg", c.bg],
    ["--bg-1", c.surface],
    ["--bg-2", c.raised],
    ["--bg-3", c.overlay],
    [
      "--line",
      lineColor ? `rgba(${rgbList(lineColor)}, 0.45)` : `rgba(${ink}, ${light ? 0.12 : 0.1})`,
    ],
    ["--line-strong", lineColor ? lineColor : `rgba(${ink}, ${light ? 0.22 : 0.18})`],
    ["--text", c.text],
    ["--muted", c.muted],
    ["--faint", c.faint],
    ["--accent", c.accent],
    ["--accent-2", c.accent2],
    ["--accent-ink", c.accentInk],
    ["--accent-text", x.link ?? customAccentText(c, policy)],
    ["--accent-deep", mixHex(c.accent, "#000000", 0.14)],
    // Hover and pressed accents step lightness in OKLCH, so every hue moves the same amount.
    ["--accent-hover", adjustLightness(c.accent, light ? -0.05 : 0.05)],
    ["--accent-active", adjustLightness(c.accent, light ? -0.1 : -0.04)],
    ["--danger", c.danger],
    ["--ok", c.ok],
    ["--warn", c.warn],
    ["--info", c.info],
    ["--hover", `rgba(${ink}, ${light ? 0.05 : 0.04})`],
    ["--pill", `rgba(${ink}, ${light ? 0.04 : 0.03})`],
    ["--brand-hi", mixHex(c.accent, "#ffffff", 0.45)],
    ["--brand-mid", c.accent],
    ["--brand-lo", c.accent2],
    ["--desktop", mixHex(c.bg, "#000000", 0.08)],
    ["--term", terminal],
    ["--term-fg", terminalText],
    ["--terminal-cursor", x.terminalCursor ?? "var(--accent)"],
    ["--chrome", `rgba(${rgbList(x.topbar ?? c.surface)}, 0.86)`],
  ];
  // Status colours: a quiet fill for banners and badges, text that reads on it, and ink on the solid.
  for (const key of CUSTOM_THEME_STATUS_KEYS) {
    const tokens = statusTokens(c[key], c, x[`${key}Subtle`], policy);
    vars.push(
      [`--${key}-subtle`, tokens.subtle],
      [`--${key}-text`, tokens.text],
      [`--on-${key}`, tokens.on],
    );
  }
  // Terminals always get a palette that matches; syntax and diffs only when the spec asks.
  const codeColors = resolveCodeColors(c, x, theme.scheme, theme.code, policy);
  for (const key of CUSTOM_THEME_ANSI_KEYS) vars.push([ansiToken(key), codeColors.ansi[key]]);
  if (theme.code) {
    for (const key of CUSTOM_THEME_SYNTAX_KEYS)
      vars.push([`--syn-${SYNTAX_TOKEN[key]}`, codeColors.syntax[key]]);
    vars.push(["--diff-add", codeColors.diffAdd], ["--diff-del", codeColors.diffDel]);
  }
  if (t.font || t.fontFamily) vars.push(["--font", fontStack(t.fontFamily, t.font)]);
  if (t.monoFont || t.monoFontFamily) {
    vars.push(["--mono", fontStack(t.monoFontFamily, t.monoFont ?? "mono")]);
  }
  if (l.radius !== undefined) {
    const r = l.radius;
    vars.push(
      ["--radius-xs", `${Math.round(r * 0.35)}px`],
      ["--radius-sm", `${Math.round(r * 0.55)}px`],
      ["--radius-md", `${Math.round(r * 0.75)}px`],
      ["--radius", `${r}px`],
      ["--radius-lg", `${Math.round(r * 1.2)}px`],
      ["--radius-xl", `${Math.round(r * 1.5)}px`],
      ["--radius-pane", `${r}px`],
    );
  }
  if (l.controls === "pill") vars.push(["--radius-control", "999px"], ["--radius-pill", "999px"]);
  else if (l.controls === "square")
    vars.push(["--radius-control", "0px"], ["--radius-pill", "0px"]);
  else if (l.radius !== undefined)
    vars.push(["--radius-control", `${Math.round(l.radius * 0.55)}px`]);
  if (l.shadow) {
    const [e1, e2] = SHADOWS[l.shadow](c);
    vars.push(["--elev-1", e1], ["--elev-2", e2], ["--shadow", e2]);
  }
  if (l.density && l.density !== "cozy") {
    const k = DENSITY_SCALE[l.density];
    for (const [name, px] of SPACE_TOKENS)
      vars.push([name, `calc(${round(px * k, 1)}px * var(--density-space, 1))`]);
  }
  if (t.scale !== undefined && t.scale !== 1) {
    for (const [name, px] of TYPE_TOKENS)
      vars.push([name, `calc(${round(px * t.scale, 1)}px * var(--density-type, 1))`]);
  }
  if (m.speed) {
    const k = SPEED_SCALE[m.speed];
    vars.push(
      ["--dur-fast", `${Math.round(120 * k)}ms`],
      ["--dur-base", `${Math.round(200 * k)}ms`],
      ["--dur-slow", `${Math.round(400 * k)}ms`],
    );
  }
  if (m.easing) {
    const [std, emph] = EASINGS[m.easing];
    vars.push(["--ease-standard", std], ["--ease-emphasized", emph]);
  }
  const focus = x.focus ?? c.accent;
  if (x.focus || l.focusRing) vars.push(["--focus-color", focus]);
  switch (l.focusRing) {
    case "thick":
      vars.push(["--focus-ring", `3px solid ${focus}`], ["--focus-offset", "3px"]);
      break;
    case "dashed":
      vars.push(["--focus-ring", `2px dashed ${focus}`]);
      break;
    case "glow":
    case "accent":
      vars.push(["--focus-ring", `2px solid ${focus}`]);
      break;
    default:
      if (x.focus) vars.push(["--focus-ring", `2px solid ${focus}`]);
      break;
  }
  const bw = l.borderWidth;
  const bs = l.borderStyle ?? "solid";
  const edge = bw !== undefined ? `${bs === "double" ? Math.max(3, bw) : bw}px ${bs}` : undefined;
  const borderPaint =
    l.borderColor === "text"
      ? c.text
      : l.borderColor === "accent"
        ? c.accent
        : l.borderColor === "accent2"
          ? c.accent2
          : "var(--line-strong)";

  const rootDecls = vars.map(([k, v]) => `  ${k}: ${v};`);
  rootDecls.push("  font-family: var(--font);");
  if (t.bodyWeight) rootDecls.push(`  font-weight: ${t.bodyWeight};`);
  if (t.numerals && t.numerals !== "default") {
    const variant = { tabular: "tabular-nums", oldstyle: "oldstyle-nums", slashed: "slashed-zero" };
    rootDecls.push(`  font-variant-numeric: ${variant[t.numerals]};`);
  }
  if (x.caret) rootDecls.push(`  caret-color: ${x.caret};`);
  const out: string[] = [];
  out.push(`${sel} {\n${rootDecls.join("\n")}\n}`);

  const backdrop = normalizeThemeBackdrop(theme.backdrop);
  const bg = theme.quietEffects
    ? undefined
    : backdrop
      ? `linear-gradient(color-mix(in srgb, ${c.bg} 88%, transparent), color-mix(in srgb, ${c.bg} 88%, transparent)), url("${backdrop}") center / cover no-repeat`
      : l.background
        ? backgroundLayers(l.background, c, l)
        : undefined;
  const reduce: string[] = [];
  const fallPeriod =
    !backdrop && l.background && FALL_PERIOD[l.background]
      ? FALL_PERIOD[l.background]! * (l.patternScale ?? 1)
      : undefined;
  const wantedMotion = bg && m.backdrop && m.backdrop !== "none" ? m.backdrop : undefined;
  const backdropMotion = wantedMotion === "fall" && !fallPeriod ? "drift" : wantedMotion;
  if (bg && !backdropMotion && !draft) {
    out.push(
      `html${sel},\nhtml${sel} body {\n  background: ${bg}, ${c.bg};\n  background-attachment: fixed;\n}`,
    );
  }
  if (bg && backdropMotion && !draft) {
    // The pattern lives on its own fixed layer so it can move on the compositor.
    const anim = `locus-${selectorId}-backdrop`;
    const frames: Record<Exclude<CustomThemeBackdropMotion, "none">, [string, string]> = {
      drift: [
        "0% { transform: translate3d(0, 0, 0) rotate(0deg); } 50% { transform: translate3d(-3%, 2%, 0) rotate(2deg); } 100% { transform: translate3d(0, 0, 0) rotate(0deg); }",
        "38s ease-in-out infinite",
      ],
      pulse: ["0%, 100% { opacity: 0.55; } 50% { opacity: 1; }", "9s ease-in-out infinite"],
      hue: [
        "from { filter: hue-rotate(0deg); } to { filter: hue-rotate(360deg); }",
        "48s linear infinite",
      ],
      pan: [
        "from { transform: translate3d(0, 0, 0); } to { transform: translate3d(-12%, -12%, 0); }",
        "60s linear infinite alternate",
      ],
      breathe: [
        "0%, 100% { transform: scale(1); opacity: 0.8; } 50% { transform: scale(1.06); opacity: 1; }",
        "14s ease-in-out infinite",
      ],
      sway: [
        "0%, 100% { transform: translate3d(0, 0, 0) rotate(-1.5deg); } 50% { transform: translate3d(2%, -1%, 0) rotate(1.5deg); }",
        "26s ease-in-out infinite",
      ],
      // Exactly one pattern repeat, with a slight flutter, at about 20px a second.
      fall: [
        [0, 25, 50, 75, 100]
          .map((pct) => {
            const x = pct === 25 ? 14 : pct === 75 ? -14 : 0;
            return `${pct}% { transform: translate3d(${x}px, ${round(((fallPeriod ?? 0) * pct) / 100, 1)}px, 0); }`;
          })
          .join(" "),
        `${Math.round((fallPeriod ?? 0) / 20)}s linear infinite`,
      ],
    };
    const inset =
      backdropMotion === "fall" ? `-${round(fallPeriod ?? 0, 1)}px -14px 0 -14px` : "-25%";
    const [kf, timing] = frames[backdropMotion];
    out.push(
      `html${sel} {\n  background: ${c.bg};\n}\nhtml${sel} body {\n  background: transparent;\n}`,
    );
    out.push(
      `html${sel}::before {\n  content: "";\n  position: fixed;\n  inset: ${inset};\n  z-index: -1;\n  pointer-events: none;\n  background: ${bg};\n  will-change: transform, opacity;\n  animation: ${anim} ${timing};\n}`,
    );
    out.push(`@keyframes ${anim} {\n  ${kf}\n}`);
    reduce.push(`html${sel}::before {\n    animation: none;\n  }`);
  }
  if (e.vignette) {
    out.push(
      `${draft ? `.theme-preview${sel}::before` : `html${sel} body::before`} {\n  content: "";\n  position: ${draft ? "absolute" : "fixed"};\n  inset: 0;\n  z-index: var(--z-chrome);\n  pointer-events: none;\n  background: radial-gradient(120% 90% at 50% 45%, transparent 55%, rgba(0, 0, 0, ${light ? 0.18 : 0.5}));\n}`,
    );
  }
  if (e.scanlines || e.noise) {
    const layers: string[] = [];
    if (e.scanlines)
      layers.push(
        `repeating-linear-gradient(to bottom, rgba(0, 0, 0, ${light ? 0.04 : 0.14}) 0 1px, transparent 1px 3px)`,
      );
    if (e.noise) layers.push(`${NOISE_SVG} 0 0 / 160px 160px`);
    out.push(
      `${draft ? `.theme-preview${sel}::after` : `html${sel} body::after`} {\n  content: "";\n  position: ${draft ? "absolute" : "fixed"};\n  inset: 0;\n  z-index: var(--z-chrome);\n  pointer-events: none;\n  background: ${layers.join(", ")};${e.noise ? `\n  opacity: ${light ? 0.35 : 0.22};\n  mix-blend-mode: ${light ? "multiply" : "screen"};` : ""}\n}`,
    );
  }

  if (e.frame && !draft) {
    out.push(
      `html${sel} #root::after {\n  content: "";\n  position: fixed;\n  inset: 0;\n  z-index: var(--z-chrome);\n  pointer-events: none;\n  border: 3px solid ${c.accent};\n  box-shadow: inset 0 0 0 1px rgba(${rgbList(c.accent2)}, 0.6), inset 0 0 24px rgba(${rgbList(c.accent)}, 0.18);\n}`,
    );
  }

  const rules: string[] = [];
  const rule = (selector: string, decls: string[]) => {
    if (decls.length)
      rules.push(`  ${selector} {\n${decls.map((d) => `    ${d};`).join("\n")}\n  }`);
  };
  if (bg)
    rule(".empty,\n  .chat,\n  .settings-page,\n  .workspace-stage,\n  .theme-preview-stage", [
      "background: transparent",
    ]);
  if (bg) {
    // The backdrop is painted behind the whole window, so the main area has to
    // let it through. A thin veil keeps loose text legible; the chat pane, where
    // people read the most, keeps a thicker one.
    rule(".workspace", ["background: color-mix(in srgb, var(--bg) 30%, transparent)"]);
    rule("#chat-pane.chat.chat", [
      "background-color: color-mix(in srgb, var(--bg) 60%, transparent)",
    ]);
  }
  if (theme.quietEffects) {
    rule(".empty,\n  .chat,\n  .theme-preview-stage,\n  .theme-thumb-stage", [
      "background: var(--bg)",
    ]);
    rule(".empty,\n  .theme-preview-stage,\n  .msg,\n  .btn,\n  .btn::before,\n  .btn::after", [
      "animation: none !important",
    ]);
    // Family chrome uses these layers for ambient decoration outside component scopes.
    if (!draft) {
      out.push(
        `html${sel}, html${sel} body, html${sel} .mobile-shell { background-image: none; }\nhtml${sel}::before, html${sel}::after, html${sel} body::before, html${sel} body::after { display: none; }`,
      );
    }
  }

  const blur = l.blur ?? 16;
  const panes = ".composer,\n  .empty-composer,\n  .modal,\n  .menu-pop";
  const paneDecls: string[] = [];
  if (edge) paneDecls.push(`border: ${edge} ${bw === 0 ? "transparent" : borderPaint}`);
  else if (l.borderColor && l.borderColor !== "line")
    paneDecls.push(`border-color: ${borderPaint}`);
  switch (l.pane) {
    case "glass":
      paneDecls.push(
        `background: rgba(${rgbList(c.surface)}, ${light ? 0.62 : 0.55})`,
        `backdrop-filter: blur(${blur}px) saturate(1.4)`,
      );
      break;
    case "outline":
      paneDecls.push("background: transparent");
      if (!edge) paneDecls.push(`border: 1px solid ${borderPaint}`);
      break;
    case "raised":
      paneDecls.push("background: var(--bg-1)", "box-shadow: var(--elev-2)");
      break;
    case "flat":
      paneDecls.push("background: var(--bg-2)", "box-shadow: none");
      if (!edge) paneDecls.push("border-color: transparent");
      break;
    case "solid":
      paneDecls.push("background: var(--bg-1)");
      break;
    default:
      break;
  }
  if (l.shadow && l.pane !== "flat" && l.pane !== "raised")
    paneDecls.push("box-shadow: var(--elev-2)");
  switch (l.paneAccent) {
    case "top":
      paneDecls.push(`border-top: 3px solid ${c.accent}`);
      break;
    case "left":
      paneDecls.push(`border-left: 3px solid ${c.accent}`);
      break;
    default:
      break;
  }
  // Painted layers sit over the pane colour, so they work with every pane style.
  const paneLayers: Array<[string, string, string]> = [];
  if (l.paneAccent === "gradient") {
    paneLayers.push([`linear-gradient(90deg, ${c.accent}, ${c.accent2})`, "100% 3px", "0 0"]);
  }
  if (e.sheen) {
    paneLayers.push([
      `linear-gradient(135deg, rgba(255, 255, 255, ${light ? 0.55 : 0.07}), transparent 42%)`,
      "100% 100%",
      "0 0",
    ]);
  }
  if (paneLayers.length) {
    paneDecls.push(
      `background-image: ${paneLayers.map(([img]) => img).join(", ")}`,
      `background-size: ${paneLayers.map(([, size]) => size).join(", ")}`,
      `background-position: ${paneLayers.map(([, , pos]) => pos).join(", ")}`,
      "background-repeat: no-repeat",
    );
  }
  rule(panes, paneDecls);
  if (l.pane === "glass") {
    // Modals sit on a dark scrim, where a see-through pane turns muddy; keep them nearly solid.
    rule(".modal", [`background-color: rgba(${rgbList(c.surface)}, ${light ? 0.94 : 0.86})`]);
  }
  if (l.shadow === "hard" || l.shadow === "glow") {
    rule(".composer:has(textarea:focus-visible),\n  .empty-composer:has(textarea:focus-visible)", [
      l.shadow === "hard"
        ? `box-shadow: 5px 5px 0 ${c.accent}`
        : `box-shadow: 0 0 0 1px ${c.accent}, 0 0 26px rgba(${rgbList(c.accent)}, 0.45)`,
    ]);
  }

  if (edge) {
    const divider = `${edge} ${bw === 0 ? "transparent" : borderPaint}`;
    rule(".sidebar,\n  .side-rail,\n  .chat", [`border-right: ${divider}`]);
    rule(".topbar", [`border-bottom: ${divider}`]);
  }

  /** Scoped text tokens for a filled surface, so labels inside stay readable. */
  const surfaceInk = (fill: string, override?: string): string[] => {
    const fg = override ?? inkOn(fill, c.text, policy.body);
    return [
      `background: ${fill}`,
      `--text: ${fg}`,
      `--muted: ${pushContrast(mixHex(fg, fill, 0.25), fill, policy.secondary)}`,
      `--faint: ${pushContrast(mixHex(fg, fill, 0.4), fill, policy.secondary)}`,
      `--text-muted: var(--muted)`,
      `color: ${fg}`,
    ];
  };

  switch (l.sidebar) {
    case "tinted":
      rule(".sidebar,\n  .side-rail", [
        `background: ${mixHex(c.surface, c.accent, light ? 0.08 : 0.1)}`,
      ]);
      break;
    case "accent": {
      const railInk =
        hexContrast("#ffffff", c.accent) >= hexContrast("#111111", c.accent)
          ? "#ffffff"
          : "#111111";
      rule(".side-rail", [`background: ${c.accent}`, `color: ${railInk}`]);
      rule(RAIL_ITEMS, [`color: ${railInk}`]);
      rule('.side-rail button.on,\n  .side-rail button[aria-current="page"]', [
        `background: rgba(${rgbList(railInk)}, 0.18)`,
        `color: ${railInk}`,
      ]);
      rule(".sidebar", [`background: ${mixHex(c.surface, c.accent, 0.06)}`]);
      break;
    }
    case "glass":
      rule(".sidebar,\n  .side-rail", [
        `background: rgba(${rgbList(c.surface)}, ${light ? 0.6 : 0.5})`,
        `backdrop-filter: blur(${l.blur ?? 16}px) saturate(1.4)`,
      ]);
      break;
    case "gradient": {
      const railInk = inkAcross([c.accent, c.accent2, mixHex(c.accent, c.accent2, 0.5)]);
      rule(".side-rail", [
        `background: linear-gradient(180deg, ${c.accent}, ${c.accent2})`,
        `color: ${railInk}`,
      ]);
      rule(RAIL_ITEMS, [`color: ${railInk}`]);
      rule('.side-rail button.on,\n  .side-rail button[aria-current="page"]', [
        `background: rgba(${rgbList(railInk)}, 0.2)`,
        `color: ${railInk}`,
      ]);
      rule(".sidebar", [
        `background: linear-gradient(180deg, ${mixHex(c.surface, c.accent, 0.07)}, ${mixHex(c.surface, c.accent2, 0.07)})`,
      ]);
      break;
    }
    case "inverted": {
      const inv = c.text;
      const invInk = c.bg;
      rule(".side-rail", [`background: ${inv}`, `color: ${invInk}`]);
      rule(RAIL_ITEMS, [`color: ${invInk}`]);
      rule('.side-rail button.on,\n  .side-rail button[aria-current="page"]', [
        `background: ${c.accent}`,
        `color: ${c.accentInk}`,
      ]);
      break;
    }
    default:
      break;
  }
  if (x.sidebar || x.sidebarText) {
    rule(".sidebar", surfaceInk(x.sidebar ?? c.surface, x.sidebarText));
  }
  if (x.rail) {
    const railInk = inkOn(x.rail, c.text);
    rule(".side-rail", [`background: ${x.rail}`, `color: ${railInk}`]);
    rule(RAIL_ITEMS, [`color: ${railInk}`]);
  }

  const topbarFill = x.topbar ?? (l.topbar === "accent" ? c.accent : undefined);
  switch (l.topbar) {
    case "transparent":
      rule(".topbar", ["background: transparent", "box-shadow: none"]);
      break;
    case "glass":
      rule(".topbar", [
        `background: rgba(${rgbList(x.topbar ?? c.surface)}, ${light ? 0.6 : 0.5})`,
        `backdrop-filter: blur(${blur}px) saturate(1.4)`,
      ]);
      break;
    case "gradient": {
      // Kept close to the surface so every label in the bar stays readable.
      const from = mixHex(x.topbar ?? c.surface, c.accent, 0.16);
      const to = mixHex(x.topbar ?? c.surface, c.accent2, 0.16);
      rule(".topbar", [
        ...surfaceInk(mixHex(from, to, 0.5)),
        `background: linear-gradient(90deg, ${from}, ${to})`,
      ]);
      break;
    }
    case "underline":
      if (topbarFill) rule(".topbar", surfaceInk(topbarFill));
      rule(".topbar", [
        `border-bottom: 2px solid ${c.accent}`,
        `box-shadow: 0 1px 0 rgba(${rgbList(c.accent)}, 0.25)`,
      ]);
      break;
    default:
      if (topbarFill) rule(".topbar", surfaceInk(topbarFill));
      break;
  }

  const bubbleWidth = l.messageWidth;
  if (bubbleWidth) rule(".msg,\n  .chat-new-divider", [`max-width: ${bubbleWidth}px`]);

  // The desktop chat pane paints the user bubble through an id selector. When a
  // theme picks ink for its own fill, that fill has to win there as well, or
  // the ink lands on the pane's colour and cannot be read.
  const paneBubbleFill = (fill: string) =>
    rule("#chat-pane .msg.user.user .bubble", [`background: ${fill}`]);
  switch (l.bubble) {
    case "outline":
      rule(".msg.user .bubble", [
        "background: transparent",
        "border: 1px solid var(--line-strong)",
      ]);
      break;
    case "accent":
      rule(".msg.user .bubble", [
        `background: ${c.accent}`,
        `color: ${c.accentInk}`,
        "border-color: transparent",
      ]);
      paneBubbleFill(c.accent);
      break;
    case "quote":
      rule(".msg.user .bubble", [
        "background: transparent",
        "border: 0",
        `border-left: 3px solid ${c.accent}`,
        "border-radius: 0",
        "font-style: italic",
      ]);
      break;
    case "plain":
      rule(".msg.user .bubble", ["background: transparent", "border-color: transparent"]);
      break;
    case "filled":
      rule(".msg.user .bubble", ["background: var(--bg-2)"]);
      break;
    case "tail":
      rule(".msg.user .bubble", [
        "background: var(--bg-2)",
        "border-bottom-right-radius: var(--radius-xs, 4px)",
      ]);
      rule(".msg.assistant .bubble", ["border-bottom-left-radius: var(--radius-xs, 4px)"]);
      break;
    case "gradient": {
      const fg = inkAcross([c.accent, c.accent2, mixHex(c.accent, c.accent2, 0.5)]);
      rule(".msg.user .bubble", [
        `background: linear-gradient(135deg, ${c.accent}, ${c.accent2})`,
        `--text: ${fg}`,
        `--muted: ${mixHex(fg, c.accent, 0.2)}`,
        `--faint: ${mixHex(fg, c.accent, 0.3)}`,
        "--text-muted: var(--muted)",
        `color: ${fg}`,
        "border-color: transparent",
      ]);
      paneBubbleFill(`linear-gradient(135deg, ${c.accent}, ${c.accent2})`);
      break;
    }
    case "glass":
      rule(".msg.user .bubble", [
        `background: rgba(${rgbList(c.raised)}, ${light ? 0.55 : 0.45})`,
        `backdrop-filter: blur(${l.blur ?? 16}px) saturate(1.3)`,
        `border: 1px solid rgba(${ink}, ${light ? 0.14 : 0.12})`,
      ]);
      break;
    default:
      break;
  }
  if (
    (x.userBubble && l.bubble !== "accent" && l.bubble !== "plain" && l.bubble !== "gradient") ||
    x.userBubbleText
  ) {
    const fill = x.userBubble ?? (l.bubble === "accent" ? c.accent : c.raised);
    rule(".msg.user .bubble", surfaceInk(fill, x.userBubbleText));
    paneBubbleFill(fill);
  }
  if (x.assistantBubble || x.assistantBubbleText) {
    rule(
      ".msg.assistant .bubble",
      surfaceInk(x.assistantBubble ?? c.surface, x.assistantBubbleText),
    );
  }
  if (x.codeBlock || x.codeText) {
    const fill = x.codeBlock ?? c.raised;
    rule(".md-code", [`background: ${fill}`, `color: ${x.codeText ?? inkOn(fill, c.text)}`]);
  }
  if (edge && l.bubble !== "quote" && l.bubble !== "plain") {
    rule(".msg.user .bubble", [`border: ${edge} ${borderPaint}`]);
  }

  const bubbleType: string[] = [];
  if (t.lineHeight) bubbleType.push(`line-height: ${t.lineHeight}`);
  if (t.scale !== undefined && t.scale !== 1)
    bubbleType.push(`font-size: calc(var(--chat-font) * ${t.scale})`);
  rule(".msg .bubble", bubbleType);
  if (t.bodyTracking !== undefined)
    rule(":scope,\n  body", [`letter-spacing: ${t.bodyTracking}em`]);

  switch (t.links) {
    case "underline":
      rule(".bubble a", ["text-decoration: underline", "text-underline-offset: 0.18em"]);
      break;
    case "dotted":
      rule(".bubble a", [
        "text-decoration: underline dotted",
        "text-decoration-thickness: 2px",
        "text-underline-offset: 0.2em",
      ]);
      break;
    case "plain":
      rule(".bubble a", ["text-decoration: none"]);
      rule(".bubble a:hover", ["text-decoration: underline"]);
      break;
    case "highlight":
      rule(".bubble a", [
        "text-decoration: none",
        `background: linear-gradient(transparent 60%, rgba(${rgbList(c.accent)}, 0.35) 0)`,
        "color: var(--text)",
      ]);
      break;
    default:
      break;
  }
  if (x.link) rule(".bubble a", [`color: ${x.link}`]);
  if (x.selection) {
    rule("::selection", [`background: ${x.selection}`, `color: ${inkOn(x.selection, c.text)}`]);
  }

  // Buttons: border, shape and hover/press feel.
  const hover: CustomThemeHover | undefined = m.hover ?? (e.lift ? "lift" : undefined);
  const btn: string[] = [];
  if (edge) btn.push(`border: ${edge} ${borderPaint}`);
  if (hover && hover !== "none")
    btn.push(
      "transition: transform var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard), background var(--dur-fast), border-color var(--dur-fast), filter var(--dur-fast)",
    );
  if (l.shadow === "hard") btn.push(`box-shadow: 2px 2px 0 ${c.text}`);
  rule(".btn", btn);
  switch (hover) {
    case "lift":
      rule(".btn:hover", ["transform: translateY(-1px)"]);
      reduce.push(`.btn:hover {\n      transform: none;\n    }`);
      break;
    case "grow":
      rule(".btn:hover", ["transform: scale(1.04)"]);
      reduce.push(`.btn:hover {\n      transform: none;\n    }`);
      break;
    case "press":
      rule(".btn:hover", ["transform: translateY(1px)"]);
      rule(".btn:active", ["transform: translateY(2px) scale(0.98)"]);
      reduce.push(`.btn:hover,\n    .btn:active {\n      transform: none;\n    }`);
      break;
    case "glow":
      rule(".btn:hover", [
        `box-shadow: 0 0 0 1px ${c.accent}, 0 0 14px rgba(${rgbList(c.accent)}, 0.45)`,
      ]);
      break;
    case "shine":
      // The highlight replaces any background-image a base style paints the
      // button with (Art Deco's gradient), so give it a fill to sit on.
      rule(".btn.primary", [
        `background-color: ${c.accent}`,
        `background-image: linear-gradient(110deg, transparent 35%, rgba(255, 255, 255, 0.35) 50%, transparent 65%)`,
        "background-size: 250% 100%",
        "background-position: 120% 0",
        "background-repeat: no-repeat",
        "transition: background-position var(--dur-slow) var(--ease-standard)",
      ]);
      rule(".btn.primary:is(:hover, [data-theme-audit-hover])", ["background-position: -20% 0"]);
      break;
    default:
      break;
  }
  switch (l.button) {
    case "outline":
      rule(".btn.primary", [
        "background-color: transparent",
        `color: ${c.accent}`,
        `border: ${bw && bw > 1 ? bw : 1.5}px solid ${c.accent}`,
      ]);
      rule(".btn.primary:is(:hover, [data-theme-audit-hover])", [
        `background-color: rgba(${rgbList(c.accent)}, 0.12)`,
      ]);
      break;
    case "gradient":
      rule(".btn.primary", [
        `background: linear-gradient(135deg, ${c.accent}, ${mixHex(c.accent, c.accent2, 0.55)})`,
        `color: ${c.accentInk}`,
        "border-color: transparent",
      ]);
      break;
    case "glow":
      rule(".btn.primary", [
        `background: ${c.accent}`,
        `color: ${c.accentInk}`,
        `box-shadow: 0 0 16px rgba(${rgbList(c.accent)}, 0.55)`,
      ]);
      break;
    case "soft": {
      const fill = mixHex(c.bg, c.accent, light ? 0.14 : 0.2);
      const fillHover = mixHex(c.bg, c.accent, light ? 0.22 : 0.3);
      rule(".btn.primary", [
        `background: ${fill}`,
        `color: ${pushContrast(customAccentText(c, policy), fillHover, policy.body)}`,
        "border-color: transparent",
        "box-shadow: none",
      ]);
      rule(".btn.primary:is(:hover, [data-theme-audit-hover])", [`background: ${fillHover}`]);
      break;
    }
    case "depth": {
      const ledge = mixHex(c.accent, "#000000", 0.38);
      rule(".btn.primary", [
        `background: ${c.accent}`,
        `color: ${c.accentInk}`,
        "border-color: transparent",
        `box-shadow: 0 3px 0 ${ledge}`,
      ]);
      rule(".btn.primary:active", [`box-shadow: 0 1px 0 ${ledge}`, "transform: translateY(2px)"]);
      reduce.push(`.btn.primary:active {\n      transform: none;\n    }`);
      break;
    }
    case "brutal":
      rule(".btn.primary", [
        `background: ${c.accent}`,
        `color: ${c.accentInk}`,
        `border: 2px solid ${c.text}`,
        `box-shadow: 3px 3px 0 ${c.text}`,
      ]);
      rule(".btn.primary:is(:hover, [data-theme-audit-hover])", [
        `box-shadow: 1px 1px 0 ${c.text}`,
        "transform: translate(2px, 2px)",
      ]);
      reduce.push(`.btn.primary:hover {\n      transform: none;\n    }`);
      break;
    default:
      break;
  }
  rule(
    ".btn.icon,\n  .btn.chip,\n  .side-rail button",
    edge || l.shadow === "hard" ? ["border-color: transparent", "box-shadow: none"] : [],
  );

  if (l.focusRing === "glow") {
    rule(":focus-visible", [`box-shadow: 0 0 0 4px rgba(${rgbList(focus)}, 0.35)`]);
  }
  switch (l.scrollbar) {
    case "thin":
      rule("*", [
        "scrollbar-width: thin",
        `scrollbar-color: ${x.scrollbar ?? "var(--line-strong)"} transparent`,
      ]);
      break;
    case "accent":
      rule("*", [`scrollbar-color: ${x.scrollbar ?? "var(--accent)"} transparent`]);
      break;
    default:
      if (x.scrollbar) rule("*", [`scrollbar-color: ${x.scrollbar} transparent`]);
      break;
  }

  const heading: string[] = [];
  if (t.headingFont || t.headingFontFamily)
    heading.push(`font-family: ${fontStack(t.headingFontFamily, t.headingFont)}`);
  if (t.headingWeight) heading.push(`font-weight: ${t.headingWeight}`);
  if (t.headingTracking !== undefined) heading.push(`letter-spacing: ${t.headingTracking}em`);
  if (t.headingCase === "upper") heading.push("text-transform: uppercase");
  if (t.headingCase === "lower") heading.push("text-transform: lowercase");
  if (t.headingItalic) heading.push("font-style: italic");
  if (x.heading) heading.push(`color: ${x.heading}`);
  switch (t.headingStyle) {
    case "gradient":
      heading.push(
        `background: linear-gradient(90deg, ${c.accent}, ${c.accent2})`,
        // Size the box to the text so short headings show the whole gradient.
        "width: fit-content",
        "max-width: 100%",
        "-webkit-background-clip: text",
        "background-clip: text",
        "-webkit-text-fill-color: transparent",
      );
      break;
    case "underline":
      heading.push(
        "text-decoration: underline",
        `text-decoration-color: ${c.accent}`,
        "text-decoration-thickness: 0.12em",
        "text-underline-offset: 0.22em",
      );
      break;
    case "highlight":
      heading.push(
        `background: linear-gradient(transparent 58%, rgba(${rgbList(c.accent)}, 0.4) 0)`,
        "box-decoration-break: clone",
        "-webkit-box-decoration-break: clone",
      );
      break;
    case "outline":
      heading.push(
        `-webkit-text-stroke: 1px ${x.heading ?? c.text}`,
        "-webkit-text-fill-color: transparent",
      );
      break;
    case "boxed":
      heading.push(
        `background: ${c.accent}`,
        `color: ${c.accentInk}`,
        "padding: 0.04em 0.36em",
        "border-radius: var(--radius-xs, 3px)",
        "width: fit-content",
        "max-width: 100%",
        "box-decoration-break: clone",
        "-webkit-box-decoration-break: clone",
      );
      break;
    default:
      break;
  }
  // Heading shadows stack: an offset echo, a chromatic split, then a glow.
  const headingShadows: string[] = [];
  if (t.headingStyle === "shadow") {
    headingShadows.push(`0.06em 0.06em 0 rgba(${rgbList(c.accent)}, 0.6)`);
  }
  if (e.chromatic) {
    headingShadows.push(
      "-0.045em 0 0 rgba(255, 0, 90, 0.55)",
      "0.045em 0 0 rgba(0, 210, 255, 0.55)",
    );
  }
  if (e.glow) headingShadows.push(`0 0 10px rgba(${rgbList(c.accent)}, 0.65)`);
  if (headingShadows.length) {
    // text-shadow paints over clipped or stroked text, so those styles use a filter.
    const clipped = t.headingStyle === "gradient" || t.headingStyle === "outline";
    heading.push(
      clipped
        ? `filter: ${headingShadows.map((sh) => `drop-shadow(${sh})`).join(" ")}`
        : `text-shadow: ${headingShadows.join(", ")}`,
    );
  }
  rule("h1,\n  h2,\n  h3,\n  .empty-card h2,\n  .modal h2", heading);
  if (e.glow && l.button !== "glow") {
    rule(".btn.primary", [`box-shadow: 0 0 14px rgba(${rgbList(c.accent)}, 0.5)`]);
  }

  // Messages animate once when they mount; streaming updates keep the same node.
  if (m.enter && m.enter !== "none") {
    const anim = `locus-${selectorId}-enter`;
    out.push(`@keyframes ${anim} {\n  ${ENTRANCE_FRAMES[m.enter]}\n}`);
    rule(".msg", [`animation: ${anim} var(--dur-slow) var(--ease-emphasized) backwards`]);
    reduce.push(`.msg {\n      animation: none;\n    }`);
  }

  // Per-component overrides come last so they win over the global layout.
  for (const key of CUSTOM_THEME_COMPONENTS) {
    const part = theme.components?.[key];
    if (!part) continue;
    const small = key === "button" || key === "input";
    const decls: string[] = [];
    if (part.fill) decls.push(...surfaceInk(part.fill, part.text));
    else if (part.text) decls.push(`color: ${part.text}`, `--text: ${part.text}`);
    if (part.border) decls.push(`border-color: ${part.border}`);
    if (part.radius !== undefined) decls.push(`border-radius: ${part.radius}px`);
    if (part.borderWidth !== undefined) {
      decls.push(`border-width: ${part.borderWidth}px`);
      if (part.borderWidth > 0) decls.push("border-style: solid");
    }
    if (part.shadow) {
      const [sm, lg] = SHADOWS[part.shadow](c);
      decls.push(`box-shadow: ${small ? sm : lg}`);
    }
    const sel = COMPONENT_SELECTORS[key];
    rule(sel, decls);
    // Interaction states: each fill gets readable ink unless the spec names one.
    const base = `:is(${sel.replace(/\n\s*/g, " ")})`;
    const containers = key !== "button" && key !== "input";
    const stateSelectors: Record<CustomThemeComponentState, string> = {
      hover: `${base}:is(:hover, [data-theme-audit-hover]):not(:disabled, [aria-disabled="true"])`,
      active: `${base}:is(:active, [aria-pressed="true"]):not(:disabled, [aria-disabled="true"])`,
      focus: containers ? `${base}:focus-within` : `${base}:focus-visible`,
      disabled: `${base}:is(:disabled, [aria-disabled="true"])`,
    };
    for (const state of CUSTOM_THEME_COMPONENT_STATES) {
      const st = part[state];
      if (!st) continue;
      const out: string[] = [];
      if (st.fill) out.push(...surfaceInk(st.fill, st.text));
      else if (st.text) out.push(`color: ${st.text}`, `--text: ${st.text}`);
      if (st.border) out.push(`border-color: ${st.border}`);
      if (st.shadow) {
        const [sm, lg] = SHADOWS[st.shadow](c);
        out.push(`box-shadow: ${small ? sm : lg}`);
      }
      if (st.opacity !== undefined) out.push(`opacity: ${st.opacity}`);
      rule(stateSelectors[state], out);
    }
  }

  if (rules.length) out.push(`${scope} {\n${rules.join("\n")}\n}`);
  if (reduce.length) {
    const scoped = reduce.filter((r) => !r.startsWith("html"));
    const global = reduce.filter((r) => r.startsWith("html"));
    const parts: string[] = [];
    if (scoped.length) parts.push(`  ${scope} {\n    ${scoped.join("\n    ")}\n  }`);
    if (global.length) parts.push(`  ${global.join("\n  ")}`);
    out.push(`@media (prefers-reduced-motion: reduce) {\n${parts.join("\n")}\n}`);
  }
  if (!draft) out.push(...accessibilityMediaCss(theme, sel));
  // Cards and previews: show the backdrop and the corner shape.
  const thumb = [
    `.theme-thumb${sel},\n.theme-preview${sel} {`,
    `  background: ${bg ? `${bg}, ` : ""}${c.bg};`,
  ];
  if (edge) thumb.push(`  border: ${edge} ${borderPaint};`);
  if (l.radius !== undefined) thumb.push(`  border-radius: ${Math.min(16, l.radius)}px;`);
  if (e.frame) thumb.push(`  outline: 2px solid ${c.accent};`, "  outline-offset: -2px;");
  thumb.push("}");
  out.push(thumb.join("\n"));
  out.push(`.theme-thumb${sel} .theme-thumb-stage {\n  background: transparent;\n}`);
  return out.join("\n");
}

export function customThemesCss(themes: readonly CustomTheme[] | undefined): string {
  return (themes ?? [])
    .map((theme) => customThemeCss(theme))
    .filter(Boolean)
    .join("\n\n");
}

// ─────────────────────────── Generation prompt ───────────────────────────

const q = (list: readonly string[]) => list.map((s) => `"${s}"`).join("|");

/** JSON shape the model is asked for, shared by the Generate button and the agent tool. */
export const CUSTOM_THEME_SPEC_GUIDE = `Theme JSON fields (all optional except name, and colors.bg/text/accent or a palette.seed):
{
  "name": "2-3 words",
  "summary": "one short sentence",
  "scheme": "light" | "dark",
  "base": null | ${THEME_STYLES.map((s) => `"${s}"`).join(" | ")}   // optional structural group to build on
  "palette": { "seed": "#hex", "harmony": ${q(CUSTOM_THEME_HARMONIES)} },   // optional: grows a full readable palette from one colour; any "colors" you give override it
  "colors": { ${CUSTOM_THEME_COLOR_KEYS.map((k) => `"${k}"`).join(", ")} },   // 6-digit hex or a colour expression (below)
  "extraColors": { ${CUSTOM_THEME_EXTRA_COLOR_KEYS.map((k) => `"${k}"`).join(", ")} },   // optional per-surface colours; text on rail/sidebar/topbar/userBubble is picked for contrast; *Subtle are quiet status fills for banners
  "layout": {
    "radius": 0-32, "controls": "match"|"pill"|"square",
    "borderWidth": 0-4, "borderStyle": ${q(CUSTOM_THEME_BORDER_STYLES)}, "borderColor": ${q(CUSTOM_THEME_BORDER_COLORS)},
    "shadow": ${q(CUSTOM_THEME_SHADOWS)},
    "pane": ${q(CUSTOM_THEME_PANES)}, "blur": 0-40,
    "background": ${q(CUSTOM_THEME_BACKGROUNDS)},
    "backgroundColors": ["#hex", …up to 4], "backgroundAngle": 0-360, "backgroundIntensity": 0-1, "patternScale": 0.5-4,
    "sidebar": ${q(CUSTOM_THEME_SIDEBARS)}, "topbar": ${q(CUSTOM_THEME_TOPBARS)},
    "bubble": ${q(CUSTOM_THEME_BUBBLES)}, "messageWidth": 560-1200,
    "button": ${q(CUSTOM_THEME_BUTTONS)}, "paneAccent": ${q(CUSTOM_THEME_PANE_ACCENTS)},
    "density": ${q(CUSTOM_THEME_DENSITIES)}, "focusRing": ${q(CUSTOM_THEME_FOCUS_RINGS)}, "scrollbar": ${q(CUSTOM_THEME_SCROLLBARS)}
  },
  "type": {
    "font": ${q(CUSTOM_THEME_FONTS)},
    "headingFont": (same list), "monoFont": (same list),
    "fontFamily": "any Google Fonts family name, e.g. Space Grotesk", "headingFontFamily": "…", "monoFontFamily": "…",   // overrides the preset; the preset stays as fallback
    "scale": 0.85-1.3, "bodyWeight": 300-700, "bodyTracking": -0.03-0.1, "lineHeight": 1.2-2,
    "headingCase": ${q(CUSTOM_THEME_CASES)}, "headingWeight": 300-900, "headingTracking": -0.05-0.3, "headingItalic": boolean,
    "headingStyle": ${q(CUSTOM_THEME_HEADING_STYLES)}, "links": ${q(CUSTOM_THEME_LINK_STYLES)}, "numerals": ${q(CUSTOM_THEME_NUMERALS)}
  },
  "motion": {
    "speed": ${q(CUSTOM_THEME_SPEEDS)}, "easing": ${q(CUSTOM_THEME_EASINGS)},
    "enter": ${q(CUSTOM_THEME_ENTRANCES)},   // how new chat messages appear
    "hover": ${q(CUSTOM_THEME_HOVERS)},   // button hover feel
    "backdrop": ${q(CUSTOM_THEME_BACKDROP_MOTIONS)}   // slow ambient animation of a patterned background
  },
  "effects": { "scanlines": boolean, "vignette": boolean, "noise": boolean, "glow": boolean, "lift": boolean, "chromatic": boolean, "frame": boolean, "sheen": boolean },
  "code": {   // optional; give it (even {}) to theme syntax and diffs. Missing colours are derived from the palette; terminals always get a matching 16-colour palette
    "syntax": { ${CUSTOM_THEME_SYNTAX_KEYS.map((k) => `"${k}"`).join(", ")} },   // hex, readable on the code block
    "ansi": { ${CUSTOM_THEME_ANSI_KEYS.map((k) => `"${k}"`).join(", ")} },   // hex terminal colours
    "diffAdd": "#hex", "diffDel": "#hex"
  },
  "components": { ${CUSTOM_THEME_COMPONENTS.map((k) => `"${k}"`).join(", ")} },   // each optional: { "radius": 0-40 or 999 (pill), "borderWidth": 0-4, "shadow": ${q(CUSTOM_THEME_SHADOWS)}, "fill", "text", "border": colour, and states ${q(CUSTOM_THEME_COMPONENT_STATES)} each { "fill", "text", "border", "shadow", "opacity": 0.3-1 } }; wins over layout
  "accessibility": { "contrast": ${q(CUSTOM_THEME_CONTRAST_LEVELS)}, "colorBlindSafe": boolean, "apca": boolean },   // standard = WCAG AA; more = AAA; colorBlindSafe keeps ok/danger, diffs and terminal red/green apart; apca also holds text to APCA Lc
  "adaptive": boolean,   // follow the system light/dark setting; the other scheme is derived (regrown from palette.seed when given)
  "variants": { "light": { "colors": {…}, "extraColors": {…}, "code": {…} }, "dark": {…} },   // optional hand-tuned colours per scheme for adaptive themes
  "extends": "theme id"   // optional: build on a built-in (e.g. velvet, nord) or generated theme; then give only the fields that change
}
Colour expressions (any colour field, instead of hex; they stay linked when the colours they name change):
  "$accent2"  "mix($text, $bg, 0.12)"  "alpha($accent, 30%)"  "lighten($accent, 0.08)"  "darken(…)"  "saturate($accent, 20%)"  "desaturate(…)"
  "rotate($accent, 150)"  "complement($accent)"  "lightness($accent, 0.6)"  "chroma(…, 0.1)"  "hue(…, 200)"  "ink($accent)"  "readable($accent2, $bg, 4.5)"
  $names are any key of colors or extraColors. Maths is in OKLCH/OKLab, so equal steps look equal.
All motion turns off for people who ask for reduced motion. Every theme also gets a stronger palette under the system "more contrast" setting and a clean forced-colours fallback.
Colours: give "colors" (bg, text, accent at least) or a "palette" seed — or both, to pin a few colours on top of a seeded palette.
Body text must stay readable: text and muted on bg and surface need 4.5:1 contrast, accentInk on accent 4.5:1. Unreadable pairs are corrected automatically.`;

export const CUSTOM_THEME_SYSTEM_PROMPT = `You design visual themes for Locus, a desktop app with a left icon rail, a sidebar list, a top bar, a chat thread with user bubbles, a composer box, buttons, and modals.
Reply with ONE JSON object and nothing else — no prose, no code fences.
Make bold, cohesive choices that match the request: pick colours, structure, type, motion and effects together so the result feels distinct, not a recolour. Use the full vocabulary — per-surface extraColors, backdrop colours and angle, a fitting Google font by name, density, heading style, and motion that suits the mood (calm themes move slowly and smoothly; playful ones can bounce). Leave a field out rather than guess when the request gives no reason for it. Use "base" only when one of those groups clearly fits the request.
${CUSTOM_THEME_SPEC_GUIDE}`;

/** Pulls the first JSON object out of model text (tolerates fences and chatter). */
export function parseCustomThemeJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model did not return a theme");
  return JSON.parse(body.slice(start, end + 1));
}

// ─────────────────────────── Agent tool ───────────────────────────

export const MANAGE_THEME_NAME = "manage_theme";

export const MANAGE_THEME_TOOL: ExtraToolDef = {
  name: MANAGE_THEME_NAME,
  description: `Create, update, apply, list, or delete the operator's generated app themes (Settings → Appearance → Generated). Host-side; changes the Locus UI itself, not a project. Use when the operator asks to make, tweak, or switch the app's look. Prefer action "create" with apply true unless they say otherwise. Create and update report what was adjusted for readability. "variations" makes 2-6 alternatives (different harmonies and layouts) from a spec or theme for the operator to pick from. "explain" says in plain words how a theme differs from what it extends (or from "against"). "export" writes a theme as css, tailwind, tokens, vscode or pack; "import" reads a VS Code, TextMate, iTerm2, Alacritty, Windows Terminal or base16 theme, or a Locus theme or pack, from "text".\n${CUSTOM_THEME_SPEC_GUIDE}`,
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "create",
          "update",
          "variations",
          "explain",
          "export",
          "import",
          "apply",
          "delete",
          "list",
        ],
        description:
          "create / update / variations / explain / export / import / apply / delete / list",
      },
      id: {
        type: "string",
        description:
          "Theme id for update/apply/delete (custom-…). apply also accepts a built-in theme id such as ember or nord.",
      },
      theme: {
        type: "string",
        description:
          "create/update: theme JSON as described above. update merges these fields into the existing theme.",
      },
      apply: {
        type: "string",
        enum: ["true", "false"],
        description:
          "create/update/import: switch the app to this theme (default true). variations: apply the first (default false).",
      },
      count: {
        type: "string",
        description: "variations: how many to make, 2-6 (default 4).",
      },
      against: {
        type: "string",
        description:
          "explain: a theme id to compare with (default: what it extends, or the default colours).",
      },
      format: {
        type: "string",
        enum: ["css", "tailwind", "tokens", "vscode", "pack"],
        description: "export: output format.",
      },
      text: {
        type: "string",
        description: "import: the theme file's text.",
      },
    },
    required: ["action"],
  },
};

export function isManageThemeName(name: string): boolean {
  return name === MANAGE_THEME_NAME;
}

export interface ThemeManageResult {
  ok: boolean;
  output: string;
  themes: CustomTheme[];
  /** New config.theme when the action switches themes. */
  theme?: ThemeRef;
}

export function mergeDeep(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const prev = out[key];
    out[key] =
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      prev &&
      typeof prev === "object"
        ? mergeDeep(prev as Record<string, unknown>, value as Record<string, unknown>)
        : value;
  }
  return out;
}

function describeTheme(theme: CustomTheme): string {
  const bits = [theme.scheme, theme.base ? `on ${theme.base}` : "", theme.layout.background ?? ""]
    .filter(Boolean)
    .join(", ");
  return `${theme.name} (${theme.id}; ${bits})`;
}

/** Every colour leaf of a theme, by path, for comparing two builds. */
function colorLeaves(theme: CustomTheme): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (value: unknown, path: string) => {
    if (typeof value === "string") {
      if (HEX_RE.test(value)) out.set(path, value);
      return;
    }
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}.${i}`));
    else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k);
    }
  };
  for (const key of ["colors", "extraColors", "code", "components", "layout"] as const) {
    walk(theme[key], key);
  }
  return out;
}

/**
 * What the engine did to make a spec readable, and what is still worth
 * knowing, in short lines for the agent (so it can adjust its next attempt).
 */
export function themeReadabilityReport(spec: Record<string, unknown>, theme: CustomTheme): string {
  const lines: string[] = [];
  const raw = customThemeFromInput({ ...spec, id: theme.id }, { fixContrast: false });
  const before = colorLeaves(raw);
  const repaired: string[] = [];
  for (const [path, value] of colorLeaves(theme)) {
    const was = before.get(path);
    if (was && was !== value) repaired.push(`${path} ${was} → ${value}`);
  }
  if (repaired.length) {
    const shown = repaired.slice(0, 8).join("; ");
    lines.push(
      `Adjusted for readability: ${shown}${repaired.length > 8 ? `; and ${repaired.length - 8} more` : ""}.`,
    );
  }
  const left = themeReadabilityIssues(theme);
  if (left.length) {
    lines.push(
      `Still short: ${left
        .slice(0, 5)
        .map((i) => `${i.where} ${i.ratio.toFixed(2)} < ${i.minimum}`)
        .join("; ")}.`,
    );
  } else {
    lines.push(
      `Contrast checks pass (${themeContrastPolicy(theme).level}${theme.accessibility?.apca ? ", APCA" : ""}).`,
    );
  }
  if (!theme.accessibility?.colorBlindSafe) {
    const cvd = themeColorVisionIssues(theme);
    if (cvd.length) {
      lines.push(
        `Hard to tell apart with colour blindness: ${cvd.map((i) => i.where).join("; ")}. Set accessibility.colorBlindSafe to fix.`,
      );
    }
  }
  const refs = Object.keys(theme.refs ?? {});
  if (refs.length) lines.push(`Linked colours: ${refs.join(", ")}.`);
  return lines.join(" ");
}

const VARIATION_LAYOUTS: Array<Partial<CustomThemeLayout>> = [
  { pane: "glass", background: "aurora", density: "cozy" },
  { pane: "outline", background: "grid", density: "compact", button: "outline" },
  { pane: "raised", background: "mesh", density: "spacious", button: "soft" },
  { pane: "flat", background: "dots", button: "depth" },
  { pane: "solid", background: "gradient", button: "gradient" },
  { pane: "glass", background: "waves", button: "glow" },
];

/**
 * Up to six distinct takes on one spec: each regrows the palette from the
 * same seed with a different harmony and changes the pane, backdrop and
 * button style, so the operator can pick a direction.
 */
export function themeVariationSpecs(
  spec: Record<string, unknown>,
  count = 4,
): Array<Record<string, unknown>> {
  const n = Math.min(6, Math.max(2, Math.round(count)));
  const base = customThemeFromInput(spec, { fixContrast: false });
  const seed = base.palette?.seed ?? base.colors.accent;
  const current = base.palette?.harmony ?? "analogous";
  const harmonies = [current, ...CUSTOM_THEME_HARMONIES.filter((h) => h !== current)];
  const {
    id: _id,
    refs: _refs,
    createdAt: _c,
    updatedAt: _u,
    extends: _e,
    overrides: _o,
    ...rest
  } = base;
  return Array.from({ length: n }, (_, i) => {
    const harmony = harmonies[i % harmonies.length]!;
    return {
      ...rest,
      // Regrow from the seed: drop the fixed colours so the harmony shows.
      colors: undefined,
      extraColors: undefined,
      palette: { seed, harmony },
      layout: { ...base.layout, ...VARIATION_LAYOUTS[i % VARIATION_LAYOUTS.length] },
      name: `${base.name} ${harmony}`.slice(0, 40),
      summary: `${harmony} take on ${base.name}`.slice(0, 160),
    };
  });
}

/** Pure reducer behind the manage_theme tool. */
/** The manage_theme reducer without inheritance; see applyThemeManageAction(). */
export function applyThemeManageActionRows(
  themes: readonly CustomTheme[],
  args: Record<string, unknown>,
  now = new Date().toISOString(),
): ThemeManageResult {
  const action = typeof args.action === "string" ? args.action : "";
  const list = [...themes];
  const applyFlag = args.apply !== "false" && args.apply !== false;
  const parseSpec = (): Record<string, unknown> | string => {
    const raw = args.theme;
    if (raw && typeof raw === "object") return raw as Record<string, unknown>;
    if (typeof raw !== "string" || !raw.trim()) return "Pass the theme as JSON in `theme`.";
    try {
      const parsed = parseCustomThemeJson(raw);
      return parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : "Theme JSON must be an object.";
    } catch {
      return "Theme JSON did not parse.";
    }
  };
  switch (action) {
    case "list": {
      if (!list.length) return { ok: true, output: "No generated themes yet.", themes: list };
      return {
        ok: true,
        output: list.map((t) => `- ${describeTheme(t)}`).join("\n"),
        themes: list,
      };
    }
    case "create": {
      if (list.length >= MAX_CUSTOM_THEMES) {
        return {
          ok: false,
          output: `Limit of ${MAX_CUSTOM_THEMES} generated themes reached; delete one first.`,
          themes: list,
        };
      }
      const spec = parseSpec();
      if (typeof spec === "string") return { ok: false, output: spec, themes: list };
      const theme = customThemeFromInput(
        { ...spec, id: undefined },
        { taken: list.map((t) => t.id), origin: "ai", now },
      );
      list.push(theme);
      return {
        ok: true,
        output: `Created ${describeTheme(theme)}${applyFlag ? " and applied it" : ""}. ${themeReadabilityReport(spec, theme)}`,
        themes: list,
        ...(applyFlag ? { theme: theme.id } : {}),
      };
    }
    case "update": {
      const index = list.findIndex((t) => t.id === args.id || t.name === args.id);
      if (index < 0)
        return { ok: false, output: `No generated theme ${String(args.id ?? "")}.`, themes: list };
      const spec = parseSpec();
      if (typeof spec === "string") return { ok: false, output: spec, themes: list };
      const current = list[index]!;
      const merged = mergeDeep(current as unknown as Record<string, unknown>, spec);
      const theme = customThemeFromInput(merged, { id: current.id, origin: current.origin, now });
      theme.createdAt = current.createdAt;
      list[index] = theme;
      return {
        ok: true,
        output: `Updated ${describeTheme(theme)}${applyFlag ? " and applied it" : ""}. ${themeReadabilityReport(merged, theme)}`,
        themes: list,
        ...(applyFlag ? { theme: theme.id } : {}),
      };
    }
    case "variations": {
      let spec: Record<string, unknown> | string;
      if (args.theme !== undefined) spec = parseSpec();
      else {
        const found = list.find((t) => t.id === args.id || t.name === args.id);
        spec = found
          ? (JSON.parse(JSON.stringify(found)) as Record<string, unknown>)
          : `Give a theme spec in \`theme\` or an existing generated theme id in \`id\`.`;
      }
      if (typeof spec === "string") return { ok: false, output: spec, themes: list };
      const specs = themeVariationSpecs(spec, Number(args.count ?? 4) || 4);
      const room = MAX_CUSTOM_THEMES - list.length;
      if (room <= 0) {
        return {
          ok: false,
          output: `Limit of ${MAX_CUSTOM_THEMES} generated themes reached; delete one first.`,
          themes: list,
        };
      }
      const made = specs.slice(0, room).map((variant) => {
        const theme = customThemeFromInput(variant, {
          taken: list.map((t) => t.id),
          origin: "ai",
          now,
        });
        list.push(theme);
        return theme;
      });
      return {
        ok: true,
        output: `Made ${made.length} variations to choose from:\n${made.map((t) => `- ${describeTheme(t)}: ${t.summary}`).join("\n")}\nApply one with action "apply"; delete the rest when the operator has picked.`,
        themes: list,
        ...(args.apply === "true" || args.apply === true ? { theme: made[0]!.id } : {}),
      };
    }
    case "apply": {
      const id = args.id;
      if (typeof id === "string" && isThemeId(id))
        return { ok: true, output: `Applied ${id}.`, themes: list, theme: id };
      const found = list.find((t) => t.id === id || t.name === id);
      if (!found) return { ok: false, output: `No theme ${String(id ?? "")}.`, themes: list };
      return { ok: true, output: `Applied ${found.name}.`, themes: list, theme: found.id };
    }
    case "delete": {
      const index = list.findIndex((t) => t.id === args.id || t.name === args.id);
      if (index < 0)
        return { ok: false, output: `No generated theme ${String(args.id ?? "")}.`, themes: list };
      const [gone] = list.splice(index, 1);
      return { ok: true, output: `Deleted ${gone!.name}.`, themes: list };
    }
    default:
      return {
        ok: false,
        output: "action must be create, update, variations, explain, apply, delete, or list.",
        themes: list,
      };
  }
}
