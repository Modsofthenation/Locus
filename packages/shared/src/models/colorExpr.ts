/**
 * Colour expressions: the small, fixed language a theme spec may use in place
 * of a literal hex, so colours can point at each other and stay linked.
 *
 *   "$accent2"                     another colour in the theme
 *   "mix($text, $bg, 0.12)"        blend in OKLab (third argument: weight of the second)
 *   "alpha($accent, 30%)"          the colour at that opacity over $bg (or a third colour)
 *   "lighten($accent, 0.1)"        OKLCH lightness up (darken: down)
 *   "saturate($accent, 20%)"       more chroma (desaturate: less)
 *   "rotate($accent, 150)"         turn the hue by degrees; complement(x) = rotate(x, 180)
 *   "lightness($accent, 0.6)"      set OKLCH lightness; chroma() and hue() set the others
 *   "ink($accent)"                 black or white, whichever reads on the colour
 *   "readable($accent2, $bg, 4.5)" nudged until it clears the ratio on the background
 *
 * It is parsed, never executed: only these functions, `$name` references,
 * hex colours and numbers exist, and everything resolves to a 6-digit hex
 * before it reaches CSS.
 */
import { ensureContrast, hexToOklch, mixOklab, oklchToHex, wcagContrast } from "./colorSpace.js";

export const MAX_COLOR_EXPR_LENGTH = 160;
const MAX_DEPTH = 6;

type Node =
  | { kind: "hex"; value: string }
  | { kind: "num"; value: number }
  | { kind: "ref"; name: string }
  | { kind: "call"; fn: string; args: Node[] };

type Value = { color: string } | { num: number };

/** Looks a `$name` up; undefined when the theme has no such colour. */
export type ColorLookup = (name: string) => string | undefined;

const FUNCTIONS: Record<string, { min: number; max: number }> = {
  mix: { min: 2, max: 3 },
  alpha: { min: 2, max: 3 },
  lighten: { min: 2, max: 2 },
  darken: { min: 2, max: 2 },
  saturate: { min: 2, max: 2 },
  desaturate: { min: 2, max: 2 },
  rotate: { min: 2, max: 2 },
  complement: { min: 1, max: 1 },
  lightness: { min: 2, max: 2 },
  chroma: { min: 2, max: 2 },
  hue: { min: 2, max: 2 },
  ink: { min: 1, max: 1 },
  readable: { min: 2, max: 3 },
};

export const COLOR_EXPR_FUNCTIONS = Object.keys(FUNCTIONS);

function expandHex(raw: string): string | undefined {
  const v = raw.toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return undefined;
}

function parse(text: string): Node | undefined {
  if (text.length > MAX_COLOR_EXPR_LENGTH) return undefined;
  let i = 0;
  const ws = () => {
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
  };
  const node = (depth: number): Node | undefined => {
    if (depth > MAX_DEPTH) return undefined;
    ws();
    const rest = text.slice(i);
    let m = /^\$([a-zA-Z][a-zA-Z0-9]{0,31})/.exec(rest);
    if (m) {
      i += m[0].length;
      return { kind: "ref", name: m[1]! };
    }
    m = /^#[0-9a-fA-F]{6}(?![0-9a-fA-F])|^#[0-9a-fA-F]{3}(?![0-9a-fA-F])/.exec(rest);
    if (m) {
      i += m[0].length;
      return { kind: "hex", value: expandHex(m[0])! };
    }
    m = /^(-?\d+(?:\.\d+)?|-?\.\d+)(%?)/.exec(rest);
    if (m) {
      i += m[0].length;
      const n = Number(m[1]);
      return { kind: "num", value: m[2] ? n / 100 : n };
    }
    m = /^([a-z]+)\s*\(/.exec(rest);
    if (m && FUNCTIONS[m[1]!]) {
      i += m[0].length;
      const args: Node[] = [];
      ws();
      if (text[i] !== ")") {
        for (;;) {
          const arg = node(depth + 1);
          if (!arg) return undefined;
          args.push(arg);
          ws();
          if (text[i] === ",") {
            i += 1;
            continue;
          }
          break;
        }
      }
      ws();
      if (text[i] !== ")") return undefined;
      i += 1;
      const spec = FUNCTIONS[m[1]!]!;
      if (args.length < spec.min || args.length > spec.max) return undefined;
      return { kind: "call", fn: m[1]!, args };
    }
    return undefined;
  };
  const root = node(0);
  ws();
  return root && i === text.length ? root : undefined;
}

/** Whether a value is a colour expression (not a plain hex) that parses. */
export function isColorExpr(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (!text || expandHex(text) || expandHex(`#${text}`)) return false;
  const root = parse(text);
  return Boolean(root && root.kind !== "num");
}

/** The `$names` an expression reads. */
export function colorExprRefs(value: string): string[] {
  const out = new Set<string>();
  const walk = (n: Node | undefined) => {
    if (!n) return;
    if (n.kind === "ref") out.add(n.name);
    if (n.kind === "call") n.args.forEach(walk);
  };
  walk(parse(value.trim()));
  return [...out];
}

/**
 * Evaluates an expression to a 6-digit hex, or undefined when it does not
 * parse, names a colour the theme lacks, or passes the wrong kind of argument.
 */
export function evalColorExpr(value: string, lookup: ColorLookup): string | undefined {
  const root = parse(value.trim());
  if (!root) return undefined;
  const evaluate = (n: Node): Value | undefined => {
    switch (n.kind) {
      case "hex":
        return { color: n.value };
      case "num":
        return { num: n.value };
      case "ref": {
        const hex = lookup(n.name);
        return hex ? { color: hex } : undefined;
      }
      case "call": {
        const args = n.args.map(evaluate);
        if (args.some((a) => !a)) return undefined;
        const color = (k: number) => {
          const a = args[k];
          return a && "color" in a ? a.color : undefined;
        };
        const num = (k: number, fallback?: number) => {
          const a = args[k];
          if (!a) return fallback;
          return "num" in a ? a.num : undefined;
        };
        const c0 = color(0);
        if (!c0) return undefined;
        const out = (hex: string | undefined): Value | undefined =>
          hex ? { color: hex } : undefined;
        const [L, C, h] = hexToOklch(c0);
        switch (n.fn) {
          case "mix": {
            const c1 = color(1);
            const w = num(2, 0.5);
            return c1 && w !== undefined ? out(mixOklab(c0, c1, w)) : undefined;
          }
          case "alpha": {
            const a = num(1);
            const over = args.length > 2 ? color(2) : lookup("bg");
            return a !== undefined && over ? out(mixOklab(over, c0, a)) : undefined;
          }
          case "lighten":
          case "darken": {
            const d = num(1);
            if (d === undefined) return undefined;
            return out(oklchToHex(L + (n.fn === "lighten" ? d : -d), C, h));
          }
          case "saturate":
          case "desaturate": {
            const d = num(1);
            if (d === undefined) return undefined;
            return out(oklchToHex(L, Math.max(0, C * (n.fn === "saturate" ? 1 + d : 1 - d)), h));
          }
          case "rotate": {
            const d = num(1);
            return d === undefined ? undefined : out(oklchToHex(L, C, h + d));
          }
          case "complement":
            return out(oklchToHex(L, C, h + 180));
          case "lightness": {
            const v = num(1);
            return v === undefined ? undefined : out(oklchToHex(v, C, h));
          }
          case "chroma": {
            const v = num(1);
            return v === undefined ? undefined : out(oklchToHex(L, Math.max(0, v), h));
          }
          case "hue": {
            const v = num(1);
            return v === undefined ? undefined : out(oklchToHex(L, C, v));
          }
          case "ink":
            return out(
              wcagContrast("#ffffff", c0) >= wcagContrast("#111111", c0) ? "#ffffff" : "#111111",
            );
          case "readable": {
            const bg = color(1);
            const ratio = num(2, 4.5);
            if (!bg || ratio === undefined) return undefined;
            return out(ensureContrast(c0, bg, Math.min(21, Math.max(1, ratio))));
          }
          default:
            return undefined;
        }
      }
    }
  };
  const result = evaluate(root);
  return result && "color" in result ? result.color : undefined;
}

/**
 * Resolves a set of named expressions that may refer to each other (and to
 * `base`). Chains resolve in dependency order; cycles and broken references
 * leave the name out.
 */
export function resolveColorExprs(
  exprs: Record<string, string>,
  base: ColorLookup,
): Record<string, string> {
  const out: Record<string, string> = {};
  const state = new Map<string, "busy" | "done">();
  const resolve = (name: string): string | undefined => {
    if (out[name]) return out[name];
    const expr = exprs[name];
    if (expr === undefined) return base(name);
    if (state.get(name) === "busy") return undefined;
    if (state.get(name) === "done") return out[name];
    state.set(name, "busy");
    const value = evalColorExpr(expr, (ref) => (ref === name ? base(ref) : resolve(ref)));
    state.set(name, "done");
    if (value) out[name] = value;
    return value;
  };
  for (const name of Object.keys(exprs)) resolve(name);
  return out;
}
