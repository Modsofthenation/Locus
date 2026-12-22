import { parseDesignPalette, type DesignPalette } from "./designPalette.js";
import type { DesignTune } from "./designTune.js";

/** What produced a canvas history step. */
export const DESIGN_HISTORY_SOURCES = [
  "initial",
  "agent",
  "palette",
  "tune",
  "edit",
  "style",
  "tokens",
] as const;
export type DesignHistorySource = (typeof DESIGN_HISTORY_SOURCES)[number];

export interface DesignHistoryStep {
  html: string;
  palette: DesignPalette;
  tune?: DesignTune;
  /** Short label for the timeline, e.g. "After: make the hero calmer". */
  label: string;
  source: DesignHistorySource;
  /** ISO timestamp. */
  at: string;
}

export interface DesignHistory {
  steps: DesignHistoryStep[];
  /** Index of the step on the canvas now. */
  at: number;
}

export const DESIGN_HISTORY_MAX_STEPS = 40;
/** Total HTML bytes kept per session; the oldest steps drop first. */
export const DESIGN_HISTORY_MAX_BYTES = 4 * 1024 * 1024;
export const DESIGN_HISTORY_LABEL_MAX = 80;

export function emptyDesignHistory(): DesignHistory {
  return { steps: [], at: -1 };
}

function isSource(value: unknown): value is DesignHistorySource {
  return DESIGN_HISTORY_SOURCES.includes(value as DesignHistorySource);
}

function parseTune(value: unknown): DesignTune | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === "number" && Number.isFinite(raw)) out[key] = raw;
  }
  return Object.keys(out).length ? (out as DesignTune) : undefined;
}

export function clipHistoryLabel(label: string): string {
  const flat = label.replace(/\s+/g, " ").trim();
  if (flat.length <= DESIGN_HISTORY_LABEL_MAX) return flat;
  return `${flat.slice(0, DESIGN_HISTORY_LABEL_MAX - 1).trimEnd()}…`;
}

export function parseDesignHistoryStep(raw: unknown): DesignHistoryStep | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const html = typeof row.html === "string" ? row.html : "";
  if (!html.trim()) return undefined;
  const palette = parseDesignPalette(row.palette);
  if (!palette) return undefined;
  const at = typeof row.at === "string" && !Number.isNaN(Date.parse(row.at)) ? row.at : "";
  return {
    html,
    palette,
    tune: parseTune(row.tune),
    label: clipHistoryLabel(typeof row.label === "string" ? row.label : "") || "Change",
    source: isSource(row.source) ? row.source : "edit",
    at: at || new Date(0).toISOString(),
  };
}

/** Drop the oldest steps past the count and byte caps, keeping `at` on the same step. */
export function capDesignHistory(history: DesignHistory): DesignHistory {
  let steps = history.steps;
  let at = history.at;
  const drop = (n: number) => {
    steps = steps.slice(n);
    at = Math.max(0, at - n);
  };
  if (steps.length > DESIGN_HISTORY_MAX_STEPS) drop(steps.length - DESIGN_HISTORY_MAX_STEPS);
  let bytes = steps.reduce((sum, step) => sum + step.html.length, 0);
  while (steps.length > 1 && bytes > DESIGN_HISTORY_MAX_BYTES) {
    bytes -= steps[0]!.html.length;
    drop(1);
  }
  if (!steps.length) return emptyDesignHistory();
  return { steps, at: Math.min(Math.max(at, 0), steps.length - 1) };
}

export function parseDesignHistory(raw: unknown): DesignHistory {
  if (!raw || typeof raw !== "object") return emptyDesignHistory();
  const row = raw as Record<string, unknown>;
  const steps = Array.isArray(row.steps)
    ? row.steps.map(parseDesignHistoryStep).filter((s): s is DesignHistoryStep => Boolean(s))
    : [];
  if (!steps.length) return emptyDesignHistory();
  const at = typeof row.at === "number" && Number.isInteger(row.at) ? row.at : steps.length - 1;
  return capDesignHistory({ steps, at });
}

function sameStep(a: DesignHistoryStep, b: Omit<DesignHistoryStep, "label" | "source" | "at">) {
  return (
    a.html === b.html &&
    JSON.stringify(a.palette) === JSON.stringify(b.palette) &&
    JSON.stringify(a.tune ?? null) === JSON.stringify(b.tune ?? null)
  );
}

/**
 * Append a step after the current one (dropping any redo tail). Returns the same object when the
 * snapshot matches the current step, so callers can skip a save.
 */
export function pushDesignHistory(
  history: DesignHistory,
  step: Omit<DesignHistoryStep, "at"> & { at?: string },
): DesignHistory {
  if (!step.html.trim()) return history;
  const kept = history.steps.slice(0, Math.max(0, history.at) + 1);
  const current = kept[kept.length - 1];
  if (current && sameStep(current, step)) return history;
  const next: DesignHistoryStep = {
    ...step,
    label: clipHistoryLabel(step.label) || "Change",
    at: step.at ?? new Date().toISOString(),
  };
  return capDesignHistory({ steps: [...kept, next], at: kept.length });
}

/** Point at another step (undo / redo / timeline scrub). */
export function moveDesignHistory(history: DesignHistory, at: number): DesignHistory {
  if (at < 0 || at >= history.steps.length) return history;
  return { ...history, at };
}

const SOURCE_LABELS: Record<DesignHistorySource, string> = {
  initial: "First draft",
  agent: "Agent turn",
  palette: "Palette",
  tune: "Tune",
  edit: "Text edit",
  style: "Style edit",
  tokens: "Tokens",
};

export function formatDesignHistorySource(source: DesignHistorySource): string {
  return SOURCE_LABELS[source];
}

/** Label an agent step from the operator message that started the turn. */
export function agentHistoryLabel(prompt: string | undefined): string {
  const text = (prompt ?? "").replace(/\s+/g, " ").trim();
  return text ? clipHistoryLabel(`After: ${text}`) : SOURCE_LABELS.agent;
}
