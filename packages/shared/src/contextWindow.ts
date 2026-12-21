import {
  isLocalOpenAiBase,
  isOllamaProvider,
  isOpenRouterProvider,
  type ProviderKind,
} from "./models/provider.js";

export const DEFAULT_CHARS_PER_TOKEN = 4;
export const MIN_CHARS_PER_TOKEN = 1.5;
export const MAX_CHARS_PER_TOKEN = 16;
/** Fallback window when the model is unknown. Compact used 24k; most hosted models are 128k+. */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const CONTEXT_SAFETY_RATIO = 0.1;
export const DEFAULT_ANTHROPIC_RESERVED_OUTPUT = 4096;
export const DEFAULT_OPENAI_RESERVED_OUTPUT = 32_768;

export type ContextPart = {
  id: string;
  label: string;
  tokens: number;
};

export const CONTEXT_PART_META: Record<string, { label: string; color: string }> = {
  system: { label: "System prompt", color: "#9aa3af" },
  tools: { label: "Tools", color: "#a78bfa" },
  rules: { label: "Rules", color: "#4ade80" },
  skills: { label: "Skills", color: "#f5c542" },
  mcp: { label: "MCP", color: "#e879f9" },
  subagents: { label: "Subagents", color: "#7dd3fc" },
  repo: { label: "Repo map", color: "#38bdf8" },
  conversation: { label: "Conversation", color: "#f0ab9a" },
  /** Measured prompt tokens a CLI agent adds on its own (its system prompt, tools, MCP, rules). */
  overhead: { label: "CLI overhead", color: "#94a3b8" },
  /** Measured prompt tokens our estimate did not account for (native providers). */
  unattributed: { label: "Unattributed", color: "#cbd5e1" },
  reserved: { label: "Reserved output", color: "#6b7280" },
};

export function contextPartMeta(id: string): { label: string; color: string } {
  return CONTEXT_PART_META[id] ?? { label: id, color: "#9aa3af" };
}

/**
 * Where the window size came from: a Settings override, the provider (CLI usage, Ollama, OpenRouter),
 * the built-in model table, or the generic fallback when the model is unknown.
 */
export type ContextWindowSource = "override" | "reported" | "table" | "fallback";

export type ContextBreakdown = {
  window: number;
  windowSource?: ContextWindowSource;
  /** Provider kind that produced this breakdown (e.g. `anthropic`, `codex-cli`). */
  providerKind?: string;
  /** The provider runs its own agent loop and compacts its own history (Claude Code, Codex, ...). */
  cli?: boolean;
  /** Prompt tokens (measured last reply, or estimated). Does not include reserved output. */
  used: number;
  reserved: number;
  charsPerToken: number;
  measured: boolean;
  /** Provider-reported prompt-cache hits from the last reply. */
  cachedInputTokens?: number;
  parts: ContextPart[];
};

export function clampCharsPerToken(value?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_CHARS_PER_TOKEN;
  }
  return Math.min(MAX_CHARS_PER_TOKEN, Math.max(MIN_CHARS_PER_TOKEN, value));
}

export function estimateTokensFromChars(
  chars: number,
  charsPerToken = DEFAULT_CHARS_PER_TOKEN,
): number {
  if (chars <= 0) return 0;
  return Math.ceil(chars / clampCharsPerToken(charsPerToken));
}

/** Rough token estimate: calibrated characters per token, default ~4. */
export function estimateTokens(text: string, charsPerToken = DEFAULT_CHARS_PER_TOKEN): number {
  if (!text) return 0;
  return estimateTokensFromChars(text.length, charsPerToken);
}

/**
 * Blend the observed chars/token from a provider usage report into the session factor.
 * Clamped so one bad report cannot invert compaction.
 */
export function calibrateCharsPerToken(
  promptChars: number,
  reportedInputTokens: number,
  previous = DEFAULT_CHARS_PER_TOKEN,
): number {
  const prior = clampCharsPerToken(previous);
  if (promptChars <= 0 || reportedInputTokens <= 0) return prior;
  const observed = promptChars / reportedInputTokens;
  return clampCharsPerToken(prior * 0.7 + observed * 0.3);
}

export function reservedOutputTokens(
  model: string,
  provider?: { kind?: string; baseUrl?: string },
): number {
  const kind = provider?.kind;
  if (kind === "anthropic") return DEFAULT_ANTHROPIC_RESERVED_OUTPUT;
  if (kind === "opencode" && !isLocalOpenAiBase(provider?.baseUrl)) {
    return DEFAULT_OPENAI_RESERVED_OUTPUT;
  }
  if (provider && isOpenRouterProvider(provider) && !isLocalOpenAiBase(provider.baseUrl)) {
    return DEFAULT_OPENAI_RESERVED_OUTPUT;
  }
  const name = (model ?? "").toLowerCase();
  if (name.includes("claude")) return DEFAULT_ANTHROPIC_RESERVED_OUTPUT;
  return 0;
}

/** Provider kinds whose turns run inside an external CLI agent that manages its own context. */
export const CLI_PROVIDER_KINDS: readonly string[] = [
  "cursor-cli",
  "claude-code",
  "codex-cli",
  "kiro-cli",
  "cli-agent",
];

export function isCliProviderKind(kind?: string): boolean {
  return !!kind && CLI_PROVIDER_KINDS.includes(kind);
}

/**
 * Known windows by model name, most specific first. Names are matched lower-cased against the
 * model id with any `provider/` prefix kept, so `openai/gpt-5` and `gpt-5` both match.
 */
const MODEL_WINDOWS: Array<[RegExp, number]> = [
  // Explicit long-context variants (`claude-opus-5-5[1m]`, `sonnet[1m]`, `...-1m`).
  [/\[1m\]|(^|[-_:])1m($|[-_:])/, 1_000_000],
  [/gpt-4\.1/, 1_047_576],
  [/gpt-4o|gpt-4-turbo|chatgpt-4o/, 128_000],
  [/gpt-5|codex/, 400_000],
  [/(^|[/:-])o[134]($|[-:])|(^|[/:-])o4-/, 200_000],
  [/gemini/, 1_048_576],
  [/grok-4|grok-code/, 256_000],
  [/grok-3/, 131_072],
  // Claude ids and the Claude Code / Kiro aliases (`opus`, `sonnet`, `haiku`).
  [/claude|(^|[/:-])(opus|sonnet|haiku)($|[-:.\d])/, 200_000],
  [/cursor-composer|composer-\d/, 200_000],
  [/kimi-k2/, 256_000],
  [/qwen3-coder/, 262_144],
  [/qwen2\.5|qwen-2\.5/, 32_768],
  [/deepseek/, 128_000],
  [/llama-?3\.[1-3]|llama-?4/, 128_000],
  [/glm-4\.[5-9]|glm-[5-9]/, 128_000],
];

export function tableContextWindow(model: string): number | undefined {
  const name = (model ?? "").toLowerCase().trim();
  if (!name) return undefined;
  for (const [pattern, window] of MODEL_WINDOWS) {
    if (pattern.test(name)) return window;
  }
  return undefined;
}

/**
 * Fallback when the model is unknown. A local Ollama server runs a small context unless it was
 * told otherwise, so assume that instead of the hosted default and fold early rather than let
 * Ollama silently drop the front of the prompt.
 */
export const OLLAMA_FALLBACK_CONTEXT_WINDOW = 8_192;

export function fallbackContextWindow(provider?: {
  kind?: string;
  baseUrl?: string;
  name?: string;
}): number {
  if (provider && isOllamaProvider(provider)) return OLLAMA_FALLBACK_CONTEXT_WINDOW;
  return DEFAULT_CONTEXT_WINDOW;
}

export function modelContextWindow(model: string, _kind?: ProviderKind | string): number {
  return tableContextWindow(model) ?? DEFAULT_CONTEXT_WINDOW;
}

/** Sanitize a per-model window override map from Settings (positive integers, trimmed keys). */
export function normalizeContextWindowOverrides(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const model = key.trim();
    const n = typeof value === "string" ? parseTokenAmount(value) : value;
    if (!model || typeof n !== "number" || !Number.isFinite(n) || n < 1024) continue;
    out[model] = Math.min(10_000_000, Math.round(n));
  }
  return Object.keys(out).length ? out : undefined;
}

function overrideFor(
  overrides: Record<string, number> | undefined,
  model: string,
): number | undefined {
  if (!overrides) return undefined;
  const exact = overrides[model];
  if (typeof exact === "number" && exact > 0) return exact;
  const lower = model.toLowerCase();
  for (const [key, value] of Object.entries(overrides)) {
    if (key.toLowerCase() === lower && value > 0) return value;
  }
  return undefined;
}

/**
 * Resolve the context window for a model: Settings override, then a provider-reported size, then
 * the model table, then a fallback that depends on the provider.
 */
export function resolveContextWindow(input: {
  model: string;
  provider?: {
    kind?: string;
    baseUrl?: string;
    name?: string;
    contextWindows?: Record<string, number>;
  };
  reported?: number;
}): { window: number; source: ContextWindowSource } {
  const override = overrideFor(input.provider?.contextWindows, input.model);
  if (override) return { window: Math.round(override), source: "override" };
  if (typeof input.reported === "number" && Number.isFinite(input.reported) && input.reported > 0) {
    return { window: Math.round(input.reported), source: "reported" };
  }
  const table = tableContextWindow(input.model);
  if (table) return { window: table, source: "table" };
  return { window: fallbackContextWindow(input.provider), source: "fallback" };
}

/** Parse `200000`, `200k`, `1.5M` into a token count. */
export function parseTokenAmount(raw: string): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([km])?\s*$/i.exec(raw ?? "");
  if (!m) return undefined;
  const base = Number(m[1]);
  const unit = m[2]?.toLowerCase();
  const n = unit === "m" ? base * 1_000_000 : unit === "k" ? base * 1_000 : base;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

/**
 * When to fold older turns, from Settings → Advanced: a token count (`200k`) or a share of the
 * window (`60%`). Unset keeps the default (fold just before the window fills).
 */
export type CompactAt = { tokens: number } | { percent: number };

export function parseCompactAt(raw?: string | null): CompactAt | undefined {
  const text = (raw ?? "").trim();
  if (!text) return undefined;
  const pct = /^(\d+(?:\.\d+)?)\s*%$/.exec(text);
  if (pct) {
    const percent = Number(pct[1]);
    if (!Number.isFinite(percent) || percent < 10 || percent > 100) return undefined;
    return { percent };
  }
  const tokens = parseTokenAmount(text);
  if (!tokens || tokens < 4096) return undefined;
  return { tokens };
}

export function normalizeCompactAt(raw?: string | null): string | undefined {
  const parsed = parseCompactAt(raw);
  if (!parsed) return undefined;
  return "percent" in parsed ? `${parsed.percent}%` : String(parsed.tokens);
}

export function contextBudget(opts: {
  window: number;
  reservedOutput?: number;
  safetyRatio?: number;
  /** Settings → Advanced "Compact at": fold earlier than the window requires. */
  compactAt?: CompactAt;
}): number {
  const window = Math.max(1, Math.floor(opts.window));
  const reserved = Math.max(0, Math.floor(opts.reservedOutput ?? 0));
  const ratio =
    typeof opts.safetyRatio === "number" && Number.isFinite(opts.safetyRatio)
      ? Math.min(0.4, Math.max(0, opts.safetyRatio))
      : CONTEXT_SAFETY_RATIO;
  const safety = Math.floor(window * ratio);
  const max = Math.max(1024, window - reserved - safety);
  if (!opts.compactAt) return max;
  const wanted =
    "percent" in opts.compactAt
      ? Math.floor((window * opts.compactAt.percent) / 100)
      : Math.floor(opts.compactAt.tokens);
  return Math.max(1024, Math.min(max, wanted));
}

export function buildContextBreakdown(input: {
  window: number;
  reserved: number;
  charsPerToken?: number;
  measuredUsed?: number;
  cachedInputTokens?: number;
  parts: { id: string; label: string; chars: number }[];
  windowSource?: ContextWindowSource;
  providerKind?: string;
  cli?: boolean;
}): ContextBreakdown {
  const window = Math.max(1, Math.round(input.window));
  const charsPerToken = clampCharsPerToken(input.charsPerToken);
  const estimatedParts = input.parts
    .map((part) => ({
      id: part.id,
      label: part.label,
      tokens: estimateTokensFromChars(part.chars, charsPerToken),
    }))
    .filter((part) => part.tokens > 0);
  const estimated = estimatedParts.reduce((sum, part) => sum + part.tokens, 0);
  const measured =
    typeof input.measuredUsed === "number" &&
    Number.isFinite(input.measuredUsed) &&
    input.measuredUsed > 0;
  const rawUsed = measured ? Math.round(input.measuredUsed!) : estimated;
  const used = Math.min(window, Math.max(0, rawUsed));
  const cli = input.cli ?? isCliProviderKind(input.providerKind);
  const parts = measured
    ? attributeMeasured(estimatedParts, used, cli)
    : estimated > window
      ? scalePartsToUsed(estimatedParts, used)
      : estimatedParts;
  const reserved = Math.max(0, Math.round(input.reserved));
  if (reserved > 0) parts.push({ id: "reserved", label: "Reserved output", tokens: reserved });
  return clampContextToWindow({
    window,
    used,
    reserved,
    charsPerToken,
    measured,
    parts,
    ...(input.windowSource ? { windowSource: input.windowSource } : {}),
    ...(input.providerKind ? { providerKind: input.providerKind } : {}),
    ...(cli ? { cli: true } : {}),
    ...(typeof input.cachedInputTokens === "number" &&
    Number.isFinite(input.cachedInputTokens) &&
    input.cachedInputTokens > 0
      ? { cachedInputTokens: Math.round(input.cachedInputTokens) }
      : {}),
  });
}

/**
 * Fit estimated rows to a provider-measured prompt size. When the provider counted more than we
 * estimated, keep our rows and show the gap as its own row (a CLI's own system prompt and tools,
 * or tokenizer and schema overhead) instead of inflating every row by the same factor. When we
 * over-estimated, scale down.
 */
export function attributeMeasured(parts: ContextPart[], used: number, cli = false): ContextPart[] {
  const content = parts.filter((part) => part.id !== "reserved");
  const sum = content.reduce((n, part) => n + part.tokens, 0);
  const target = Math.max(0, Math.round(used));
  if (sum > target) return scalePartsToUsed(content, target);
  const gap = target - sum;
  // Within 3% is tokenizer noise: fold it into the largest row rather than show a sliver.
  if (gap > 0 && content.length && gap <= Math.max(16, Math.round(target * 0.03))) {
    let largest = 0;
    for (let i = 1; i < content.length; i += 1) {
      if (content[i]!.tokens > content[largest]!.tokens) largest = i;
    }
    return content.map((part, i) =>
      i === largest ? { ...part, tokens: part.tokens + gap } : part,
    );
  }
  if (gap <= 0) return [...content];
  const id = cli ? "overhead" : "unattributed";
  return [...content, { id, label: contextPartMeta(id).label, tokens: gap }];
}

/**
 * Context occupancy from CLI agent usage. `inputTokens` is the whole prompt (cache reads and
 * writes included, see readTokenUsage). Callers pass the last model call's prompt size when
 * they have it; run-level totals sum every call, so the result is capped at the window.
 */
export function occupancyFromCursorCliUsage(input: {
  inputTokens: number;
  cachedInputTokens?: number;
  window: number;
}): { used: number; cachedInputTokens?: number } {
  const window = Math.max(1, Math.round(input.window));
  const used = Math.min(window, Math.max(0, Math.round(input.inputTokens)));
  const cached = Math.min(Math.max(0, Math.round(input.cachedInputTokens ?? 0)), used);
  return {
    used,
    ...(cached > 0 ? { cachedInputTokens: cached } : {}),
  };
}

/** Occupancy cannot exceed the model window (billing totals and estimates sometimes do). */
export function clampContextToWindow(context: ContextBreakdown): ContextBreakdown {
  const window = Math.max(1, Math.round(context.window));
  const used = Math.min(window, Math.max(0, Math.round(context.used)));
  const cachedRaw = context.cachedInputTokens;
  const cached =
    typeof cachedRaw === "number" && Number.isFinite(cachedRaw) && cachedRaw > 0
      ? Math.min(window, used, Math.round(cachedRaw))
      : undefined;
  const content = context.parts.filter((part) => part.id !== "reserved");
  const reservedPart = context.parts.find((part) => part.id === "reserved");
  const partSum = content.reduce((n, part) => n + part.tokens, 0);
  const parts = partSum > window || used !== partSum ? scalePartsToUsed(content, used) : content;
  if (reservedPart) parts.push(reservedPart);
  return {
    ...context,
    window,
    used,
    parts,
    ...(cached != null ? { cachedInputTokens: cached } : {}),
  };
}

export function scalePartsToUsed(parts: ContextPart[], used: number): ContextPart[] {
  const content = parts.filter((part) => part.id !== "reserved");
  const reserved = parts.find((part) => part.id === "reserved");
  const sum = content.reduce((n, part) => n + part.tokens, 0);
  const target = Math.max(0, Math.round(used));
  if (sum <= 0) {
    return reserved ? [...content, reserved] : content;
  }
  const scaled = content.map((part) => ({
    ...part,
    tokens: Math.round((part.tokens * target) / sum),
  }));
  const drift = target - scaled.reduce((n, part) => n + part.tokens, 0);
  if (drift && scaled[0]) {
    scaled[0] = { ...scaled[0], tokens: Math.max(0, scaled[0].tokens + drift) };
  }
  return reserved ? [...scaled, reserved] : scaled;
}

export function contextSnapshot(input: {
  model: string;
  kind?: string;
  baseUrl?: string;
  name?: string;
  contextWindows?: Record<string, number>;
  context?: ContextBreakdown;
  charsPerToken?: number;
}): ContextBreakdown {
  if (input.context && input.context.window > 0) return clampContextToWindow(input.context);
  const { window, source } = resolveContextWindow({ model: input.model, provider: input });
  const reserved = reservedOutputTokens(input.model, input);
  return {
    window,
    windowSource: source,
    ...(input.kind ? { providerKind: input.kind } : {}),
    ...(isCliProviderKind(input.kind) ? { cli: true } : {}),
    used: 0,
    reserved,
    charsPerToken: clampCharsPerToken(input.charsPerToken),
    measured: false,
    parts: reserved > 0 ? [{ id: "reserved", label: "Reserved output", tokens: reserved }] : [],
  };
}

export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1000) return String(Math.round(n));
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  const m = n / 1_000_000;
  return `${m.toFixed(m >= 10 ? 0 : 1).replace(/\.0$/, "")}M`;
}

export function formatContextPercent(used: number, window: number): string {
  if (!Number.isFinite(used) || !Number.isFinite(window) || window <= 0 || used <= 0) return "0%";
  return `${Math.min(100, Math.round((used / window) * 100))}%`;
}

export function formatContextUsage(
  used: number,
  window: number,
  opts: { measured?: boolean } = {},
): string {
  const prefix = !opts.measured && used > 0 ? "~" : "";
  return `${prefix}${formatTokenCount(used)} / ${formatTokenCount(window)}`;
}

export function toolCatalogChars(tools: Array<{ name: string; description?: string }>): number {
  if (!tools.length) return 0;
  return tools.map((tool) => `- ${tool.name}: ${tool.description ?? ""}`).join("\n").length;
}

/**
 * Characters a native tool definition costs on the wire: name, description, and its JSON schema.
 * `toolCatalogChars` counts only the one-line catalog and undercounts native tools several-fold.
 */
export function toolSchemaChars(
  tools: Array<{ name: string; description?: string; parameters?: unknown; inputSchema?: unknown }>,
): number {
  let total = 0;
  for (const tool of tools) {
    total += tool.name.length + (tool.description ?? "").length;
    const schema = tool.parameters ?? tool.inputSchema;
    if (schema != null) {
      try {
        total += JSON.stringify(schema).length;
      } catch {
        /* circular or exotic schema: name + description only */
      }
    }
  }
  return total;
}

export function collectPromptContextParts(input: {
  systemChars: number;
  toolsChars?: number;
  rulesChars?: number;
  skillsChars?: number;
  mcpChars?: number;
  subagentChars?: number;
  repoChars?: number;
  conversationChars?: number;
}): { id: string; label: string; chars: number }[] {
  const tools = Math.max(0, input.toolsChars ?? 0);
  const rules = Math.max(0, input.rulesChars ?? 0);
  const skills = Math.max(0, input.skillsChars ?? 0);
  const mcp = Math.max(0, input.mcpChars ?? 0);
  const subagents = Math.max(0, input.subagentChars ?? 0);
  const nested = tools + rules + skills + mcp + subagents;
  const rows = [
    { id: "system", chars: Math.max(0, input.systemChars - nested) },
    { id: "tools", chars: tools },
    { id: "rules", chars: rules },
    { id: "skills", chars: skills },
    { id: "mcp", chars: mcp },
    { id: "subagents", chars: subagents },
    { id: "repo", chars: Math.max(0, input.repoChars ?? 0) },
    { id: "conversation", chars: Math.max(0, input.conversationChars ?? 0) },
  ];
  return rows.map((row) => ({
    id: row.id,
    label: contextPartMeta(row.id).label,
    chars: row.chars,
  }));
}

/** "Claude Code", "Codex CLI", ... for the meter's source line. */
export function providerKindLabel(kind?: string): string | undefined {
  switch (kind) {
    case "anthropic":
      return "Anthropic";
    case "openai":
      return "OpenAI";
    case "xai":
      return "xAI";
    case "deepseek":
      return "DeepSeek";
    case "cursor":
      return "Cursor Cloud";
    case "cursor-cli":
      return "Cursor CLI";
    case "claude-code":
      return "Claude Code";
    case "codex-cli":
      return "Codex CLI";
    case "kiro-cli":
      return "Kiro CLI";
    case "cli-agent":
      return "Custom CLI";
    case "opencode":
      return "OpenCode Zen";
    case "openrouter":
      return "OpenRouter";
    case "openai-compatible":
      return "OpenAI-compatible";
    default:
      return kind || undefined;
  }
}

export function contextWindowSourceLabel(source?: ContextWindowSource): string | undefined {
  switch (source) {
    case "override":
      return "window set in Settings";
    case "reported":
      return "window reported by provider";
    case "table":
      return "known window";
    case "fallback":
      return "window assumed";
    default:
      return undefined;
  }
}

/** Share of the prompt served from the provider's cache, 0-100. */
export function cachedSharePercent(cached?: number, used?: number): number | undefined {
  if (!cached || !used || cached <= 0 || used <= 0) return undefined;
  return Math.min(100, Math.round((cached / used) * 100));
}

export function visibleContextParts(parts: ContextPart[]): ContextPart[] {
  return parts.filter((part) => part.id !== "reserved" && part.tokens > 0);
}

export function contextFillLevel(used: number, window: number): "ok" | "warn" | "hot" {
  const ratio = window > 0 ? used / window : 0;
  if (ratio >= 0.9) return "hot";
  if (ratio >= 0.7) return "warn";
  return "ok";
}
