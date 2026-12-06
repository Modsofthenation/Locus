import { hexContrast, inkOn, mixHex, normalizeThemeHex } from "./customTheme.js";

/**
 * Context overlays: small partial theme patches laid over whatever theme is
 * active (hand-written, token, crafted or generated), switched on by context
 * such as the branch, the agent's state or the workspace. Overlays are
 * validated data; themeOverlayCss() is the only thing that turns them into CSS.
 */

export type ThemeOverlayAgentState = "running" | "waiting" | "error" | "idle";

export const THEME_OVERLAY_AGENT_STATES: readonly ThemeOverlayAgentState[] = [
  "running",
  "waiting",
  "error",
  "idle",
];

/** Every given condition must match. An empty `when` always matches. */
export interface ThemeOverlayWhen {
  /** `project:<id>` or `repo:<id>`, the same keys as workspaceThemes. */
  workspace?: string;
  /** Branch glob: `*` matches any run of characters (including `/`), `?` one character. */
  branch?: string;
  /** The selected agent's state is one of these. */
  agentState?: ThemeOverlayAgentState[];
  /** The selected agent runs on a remote worker (true) or on this machine (false). */
  remote?: boolean;
  scheme?: "light" | "dark";
}

/** Deliberately small: every value is a validated `#rrggbb`. */
export interface ThemeOverlayPatch {
  accent?: string;
  accent2?: string;
  /** Top bar fill; its text is re-inked to stay readable. */
  topbar?: string;
  /** Side rail fill; its text is re-inked to stay readable. */
  rail?: string;
  /** A thin frame around the window. */
  frame?: string;
  /** A 3px stripe along the top bar's bottom edge. */
  stripe?: string;
}

export interface ThemeOverlay {
  id: string;
  name: string;
  /** Missing means on. */
  enabled?: boolean;
  when: ThemeOverlayWhen;
  patch: ThemeOverlayPatch;
}

export interface ThemeOverlayContext {
  /** The open workspace's key, or every key that applies (project and repository). */
  workspaceKey?: string | readonly string[];
  branch?: string;
  agentState?: ThemeOverlayAgentState;
  remote?: boolean;
  scheme: "light" | "dark";
}

export const MAX_THEME_OVERLAYS = 32;
export const THEME_OVERLAY_PATCH_KEYS = [
  "accent",
  "accent2",
  "topbar",
  "rail",
  "frame",
  "stripe",
] as const satisfies readonly (keyof ThemeOverlayPatch)[];

const OVERLAY_ID = /^[a-z0-9-]{1,32}$/;
const WORKSPACE_KEY = /^(project|repo):[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const MAX_NAME = 40;
const MAX_BRANCH = 128;
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f<>]/g;
// eslint-disable-next-line no-control-regex
const UNSAFE_BRANCH = /[\u0000- \u007f-\u009f]/;

function normalizeName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(UNSAFE_NAME, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim();
}

function normalizeWhen(raw: unknown): ThemeOverlayWhen {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: ThemeOverlayWhen = {};
  if (typeof input.workspace === "string" && WORKSPACE_KEY.test(input.workspace)) {
    out.workspace = input.workspace;
  }
  if (typeof input.branch === "string") {
    const branch = input.branch.trim();
    if (branch && branch.length <= MAX_BRANCH && !UNSAFE_BRANCH.test(branch)) out.branch = branch;
  }
  if (Array.isArray(input.agentState)) {
    const states = THEME_OVERLAY_AGENT_STATES.filter((state) =>
      (input.agentState as unknown[]).includes(state),
    );
    if (states.length) out.agentState = [...states];
  }
  if (typeof input.remote === "boolean") out.remote = input.remote;
  if (input.scheme === "light" || input.scheme === "dark") out.scheme = input.scheme;
  return out;
}

function normalizePatch(raw: unknown): ThemeOverlayPatch {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: ThemeOverlayPatch = {};
  for (const key of THEME_OVERLAY_PATCH_KEYS) {
    const hex = normalizeThemeHex(input[key]);
    if (hex) out[key] = hex;
  }
  return out;
}

/** Validates overlays: unique `[a-z0-9-]` ids, safe names, hex-only patches, at most 32. */
export function normalizeThemeOverlays(raw: unknown): ThemeOverlay[] {
  if (!Array.isArray(raw)) return [];
  const out: ThemeOverlay[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const input = row as Record<string, unknown>;
    const id = input.id;
    if (typeof id !== "string" || !OVERLAY_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const overlay: ThemeOverlay = {
      id,
      name: normalizeName(input.name) || "Overlay",
      when: normalizeWhen(input.when),
      patch: normalizePatch(input.patch),
    };
    if (input.enabled === false) overlay.enabled = false;
    out.push(overlay);
    if (out.length === MAX_THEME_OVERLAYS) break;
  }
  return out;
}

const globCache = new Map<string, RegExp>();

/** Whole-string glob match: `*` any run of characters, `?` exactly one. */
export function branchGlobMatches(pattern: string, branch: string): boolean {
  let re = globCache.get(pattern);
  if (!re) {
    const body = pattern
      .split("")
      .map((ch) => (ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
      .join("");
    re = new RegExp(`^${body}$`);
    if (globCache.size > 256) globCache.clear();
    globCache.set(pattern, re);
  }
  return re.test(branch);
}

function overlayMatches(when: ThemeOverlayWhen, ctx: ThemeOverlayContext): boolean {
  if (when.workspace) {
    const keys = ctx.workspaceKey;
    const hit = typeof keys === "string" ? keys === when.workspace : keys?.includes(when.workspace);
    if (!hit) return false;
  }
  if (when.branch && (!ctx.branch || !branchGlobMatches(when.branch, ctx.branch))) return false;
  if (when.agentState?.length && (!ctx.agentState || !when.agentState.includes(ctx.agentState))) {
    return false;
  }
  if (when.remote !== undefined && (ctx.remote ?? false) !== when.remote) return false;
  if (when.scheme && when.scheme !== ctx.scheme) return false;
  return true;
}

/** The enabled overlays whose conditions all hold, in list order (later ones win). */
export function matchThemeOverlays(
  overlays: readonly ThemeOverlay[] | undefined,
  ctx: ThemeOverlayContext,
): ThemeOverlay[] {
  return (overlays ?? []).filter(
    (overlay) => overlay.enabled !== false && overlayMatches(overlay.when, ctx),
  );
}

const WHITE = "#ffffff";
const DARK = "#111111";

/** Pulls `fg` back toward `ink` until it clears 4.5:1 on `fill`. */
function readableMix(ink: string, fill: string, weight: number): string {
  for (let w = weight; w > 0; w -= 0.05) {
    const next = mixHex(ink, fill, w);
    if (hexContrast(next, fill) >= 4.5) return next;
  }
  return ink;
}

/** Background plus scoped text tokens, so labels on a filled bar stay readable. */
function fillInk(fill: string): string[] {
  const fg = inkOn(fill, hexContrast(WHITE, fill) >= hexContrast(DARK, fill) ? WHITE : DARK);
  return [
    `background: ${fill}`,
    `--text: ${fg}`,
    `--muted: ${readableMix(fg, fill, 0.25)}`,
    `--faint: ${readableMix(fg, fill, 0.4)}`,
    "--text-muted: var(--muted)",
    `color: ${fg}`,
  ];
}

function overlayRules(overlay: ThemeOverlay): string[] {
  // Re-validate: this CSS is injected into the page, so only `#rrggbb` gets through.
  const p = normalizePatch(overlay.patch);
  if (!OVERLAY_ID.test(overlay.id)) return [];
  const root = `html[data-theme][data-theme-overlay~="${overlay.id}"]`;
  const rule = (sel: string, decls: string[]) =>
    decls.length ? [`${sel} {\n${decls.map((d) => `  ${d};`).join("\n")}\n}`] : [];
  const vars: string[] = [];
  if (p.accent) {
    vars.push(
      `--accent: ${p.accent}`,
      `--brand-mid: ${p.accent}`,
      `--accent-ink: ${inkOn(p.accent, hexContrast(WHITE, p.accent) >= hexContrast(DARK, p.accent) ? WHITE : DARK)}`,
      `--accent-text: color-mix(in oklch, ${p.accent} 70%, var(--text))`,
      `--accent-deep: color-mix(in oklch, ${p.accent}, black 14%)`,
    );
  }
  if (p.accent2) vars.push(`--accent-2: ${p.accent2}`, `--brand-lo: ${p.accent2}`);
  const topbar: string[] = p.topbar ? fillInk(p.topbar) : [];
  if (p.stripe) topbar.push(`box-shadow: inset 0 -3px 0 ${p.stripe}`);
  return [
    ...rule(root, vars),
    ...rule(`${root} .topbar`, topbar),
    ...rule(`${root} .side-rail`, p.rail ? fillInk(p.rail) : []),
    ...rule(
      `${root} #root::after`,
      p.frame
        ? [
            'content: ""',
            "position: fixed",
            "inset: 0",
            "z-index: var(--z-chrome)",
            "pointer-events: none",
            `border: 3px solid ${p.frame}`,
            `box-shadow: inset 0 0 24px ${p.frame}2e`,
          ]
        : [],
    ),
  ];
}

/**
 * CSS for every enabled overlay, keyed on `html[data-theme-overlay~="<id>"]` so
 * several can stack; later overlays win by source order.
 */
export function themeOverlayCss(overlays: readonly ThemeOverlay[] | undefined): string {
  return (overlays ?? [])
    .filter((overlay) => overlay.enabled !== false)
    .flatMap(overlayRules)
    .join("\n");
}
