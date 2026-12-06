/**
 * Perceptual colour maths for the theme engine: OKLab / OKLCH conversion with
 * sRGB gamut mapping, APCA lightness contrast, and colour-vision-deficiency
 * simulation. Everything works on 6-digit hex so it composes with the
 * validated spec data in customTheme.ts.
 */

export type Rgb = [number, number, number];
/** OKLab: L 0–1, a and b roughly ±0.4. */
export type Oklab = [number, number, number];
/** OKLCH: L 0–1, C 0–~0.37, h in degrees. */
export type Oklch = [number, number, number];

const HEX6 = /^#[0-9a-f]{6}$/i;

export function hexToRgb255(hex: string): Rgb {
  const h = HEX6.test(hex) ? hex.slice(1) : "000000";
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

export function rgb255ToHex(rgb: readonly number[]): string {
  return `#${rgb
    .slice(0, 3)
    .map((c) =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function toLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function fromLinear(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

export function hexToLinear(hex: string): Rgb {
  return hexToRgb255(hex).map((v) => toLinear(v / 255)) as Rgb;
}

function linearToOklab([r, g, b]: Rgb): Oklab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear([L, a, b]: Oklab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function hexToOklab(hex: string): Oklab {
  return linearToOklab(hexToLinear(hex));
}

function inGamut(rgb: Rgb, eps = 1e-4): boolean {
  return rgb.every((c) => c >= -eps && c <= 1 + eps);
}

function linearToHex(rgb: Rgb): string {
  return rgb255ToHex(rgb.map((c) => fromLinear(Math.min(1, Math.max(0, c))) * 255));
}

export function oklabToHex(lab: Oklab): string {
  return linearToHex(oklabToLinear(lab));
}

export function hexToOklch(hex: string): Oklch {
  const [L, a, b] = hexToOklab(hex);
  const C = Math.hypot(a, b);
  // Achromatic colours have no meaningful hue; report 0 so callers can test C.
  const h = C < 1e-4 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return [L, C, h];
}

/**
 * OKLCH to hex. Out-of-gamut colours keep their lightness and hue and lose
 * chroma until they fit (CSS Color 4 style), so the result is never a clipped,
 * hue-shifted surprise.
 */
export function oklchToHex(L: number, C: number, h: number): string {
  const lig = Math.min(1, Math.max(0, L));
  const rad = (h * Math.PI) / 180;
  const at = (c: number): Rgb => oklabToLinear([lig, c * Math.cos(rad), c * Math.sin(rad)]);
  let chroma = Math.max(0, C);
  if (!inGamut(at(chroma))) {
    let lo = 0;
    let hi = chroma;
    for (let i = 0; i < 24; i += 1) {
      const mid = (lo + hi) / 2;
      if (inGamut(at(mid))) lo = mid;
      else hi = mid;
    }
    chroma = lo;
  }
  return linearToHex(at(chroma));
}

/** Interpolates in OKLab, which keeps mid-points from going muddy or grey. */
export function mixOklab(a: string, b: string, weightOfB: number): string {
  const w = Math.min(1, Math.max(0, weightOfB));
  const x = hexToOklab(a);
  const y = hexToOklab(b);
  return oklabToHex([0, 1, 2].map((i) => x[i]! + (y[i]! - x[i]!) * w) as Oklab);
}

/** Perceptual distance (ΔE OK). About 0.02 is a just-noticeable difference. */
export function deltaEOk(a: string, b: string): number {
  const x = hexToOklab(a);
  const y = hexToOklab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** Sets OKLCH lightness, keeping hue and as much chroma as the gamut allows. */
export function withLightness(hex: string, L: number): string {
  const [, C, h] = hexToOklch(hex);
  return oklchToHex(L, C, h);
}

export function adjustOklch(
  hex: string,
  change: { l?: number; c?: number; cScale?: number; h?: number },
): string {
  const [L, C, h] = hexToOklch(hex);
  const chroma = (C + (change.c ?? 0)) * (change.cScale ?? 1);
  return oklchToHex(L + (change.l ?? 0), Math.max(0, chroma), h + (change.h ?? 0));
}

// ─────────────────────────── APCA ───────────────────────────

function apcaY(hex: string): number {
  const [r, g, b] = hexToRgb255(hex).map((v) => (v / 255) ** 2.4) as Rgb;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  return y < 0.022 ? y + (0.022 - y) ** 1.414 : y;
}

/**
 * APCA (0.0.98G-4g) lightness contrast Lc of text on a background. Positive
 * for dark text on light, negative for light text on dark; compare |Lc|.
 * Rough guide: 90 preferred body, 75 body minimum, 60 other content text,
 * 45 large or bold text, 30 non-text UI.
 */
export function apcaContrast(text: string, background: string): number {
  const yt = apcaY(text);
  const yb = apcaY(background);
  if (Math.abs(yb - yt) < 0.0005) return 0;
  if (yb > yt) {
    const sapc = (yb ** 0.56 - yt ** 0.57) * 1.14;
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
  }
  const sapc = (yb ** 0.65 - yt ** 0.62) * 1.14;
  return sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
}

// ─────────────────────── Colour vision deficiency ───────────────────────

export const COLOR_VISION_DEFICIENCIES = ["protanopia", "deuteranopia", "tritanopia"] as const;
export type ColorVisionDeficiency = (typeof COLOR_VISION_DEFICIENCIES)[number];

/** Machado, Oliveira & Fernandes (2009) matrices at full severity, in linear RGB. */
const CVD_MATRICES: Record<ColorVisionDeficiency, number[][]> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

/** How a colour looks to someone with the given colour vision deficiency. */
export function simulateColorVision(hex: string, kind: ColorVisionDeficiency): string {
  const rgb = hexToLinear(hex);
  const m = CVD_MATRICES[kind];
  return linearToHex(m.map((row) => row[0]! * rgb[0] + row[1]! * rgb[1] + row[2]! * rgb[2]) as Rgb);
}

/** The smallest perceptual distance between two colours across normal and CVD vision. */
export function cvdDistance(a: string, b: string): { distance: number; worst: string } {
  let distance = deltaEOk(a, b);
  let worst = "normal vision";
  for (const kind of COLOR_VISION_DEFICIENCIES) {
    const d = deltaEOk(simulateColorVision(a, kind), simulateColorVision(b, kind));
    if (d < distance) {
      distance = d;
      worst = kind;
    }
  }
  return { distance, worst };
}

// ─────────────────────────── WCAG contrast ───────────────────────────

/** WCAG 2 relative luminance. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToLinear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio (1–21). */
export function wcagContrast(a: string, b: string): number {
  const x = relativeLuminance(a);
  const y = relativeLuminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** A contrast requirement: a WCAG 2 ratio, optionally with an APCA |Lc| floor too. */
export interface ContrastNeed {
  wcag: number;
  apca?: number;
}

export function meetsContrast(fg: string, bg: string, need: number | ContrastNeed): boolean {
  const req = typeof need === "number" ? { wcag: need } : need;
  if (wcagContrast(fg, bg) + 1e-6 < req.wcag) return false;
  return req.apca === undefined || Math.abs(apcaContrast(fg, bg)) + 1e-6 >= req.apca;
}

/**
 * The smallest OKLCH lightness change that makes `fg` readable on `bg`,
 * keeping its hue and chroma (so a red stays the same red, only deeper or
 * paler). Tries the direction with more headroom first; falls back to black
 * or white.
 */
export function ensureContrast(fg: string, bg: string, need: number | ContrastNeed): string {
  if (meetsContrast(fg, bg, need)) return fg;
  const [L, C, h] = hexToOklch(fg);
  const towardDark = wcagContrast("#000000", bg) >= wcagContrast("#ffffff", bg);
  for (const end of towardDark ? [0, 1] : [1, 0]) {
    for (let step = 1; step <= 40; step += 1) {
      const next = oklchToHex(L + (end - L) * (step / 40), C, h);
      if (meetsContrast(next, bg, need)) return next;
    }
  }
  return towardDark ? "#000000" : "#ffffff";
}
