import { describe, expect, it } from "vitest";
import {
  buildContextBreakdown,
  calibrateCharsPerToken,
  contextBudget,
  contextFillLevel,
  collectPromptContextParts,
  contextSnapshot,
  DEFAULT_CHARS_PER_TOKEN,
  DEFAULT_CONTEXT_WINDOW,
  formatTokenCount,
  formatContextPercent,
  formatContextUsage,
  modelContextWindow,
  reservedOutputTokens,
  occupancyFromCursorCliUsage,
  scalePartsToUsed,
  attributeMeasured,
  cachedSharePercent,
  contextWindowSourceLabel,
  isCliProviderKind,
  normalizeCompactAt,
  normalizeContextWindowOverrides,
  OLLAMA_FALLBACK_CONTEXT_WINDOW,
  parseCompactAt,
  providerKindLabel,
  resolveContextWindow,
  tableContextWindow,
  toolCatalogChars,
  toolSchemaChars,
} from "./contextWindow.js";

describe("context windows and token calibration", () => {
  it("calibrates chars per token toward reported usage", () => {
    expect(calibrateCharsPerToken(0, 100)).toBe(DEFAULT_CHARS_PER_TOKEN);
    expect(calibrateCharsPerToken(8000, 0)).toBe(DEFAULT_CHARS_PER_TOKEN);
    expect(calibrateCharsPerToken(16_000, 1_000)).toBeCloseTo(7.6);
    expect(calibrateCharsPerToken(16_000, 1_000, 7.6)).toBeGreaterThan(7.6);
    expect(calibrateCharsPerToken(100, 10_000, 1.5)).toBe(1.5);
    expect(calibrateCharsPerToken(10_000, 100, 16)).toBe(16);
  });

  it("looks up per-model windows and reserved output", () => {
    expect(modelContextWindow("gpt-4.1")).toBe(1_047_576);
    expect(modelContextWindow("claude-sonnet-4-5")).toBe(200_000);
    expect(modelContextWindow("grok-4")).toBe(256_000);
    expect(modelContextWindow("gemini-2.5-pro")).toBe(1_048_576);
    expect(modelContextWindow("x-preview-f-free", "opencode")).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(modelContextWindow("mystery-model")).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(reservedOutputTokens("claude-sonnet-4-5", { kind: "anthropic" })).toBe(4096);
    expect(
      reservedOutputTokens("x-preview-f-free", {
        kind: "opencode",
        baseUrl: "https://opencode.ai/zen/v1",
      }),
    ).toBe(32_768);
    expect(
      reservedOutputTokens("openai/gpt-4.1", {
        kind: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
      }),
    ).toBe(32_768);
    expect(
      reservedOutputTokens("openai/gpt-4.1", {
        kind: "openai-compatible",
        baseUrl: "https://openrouter.ai/api/v1",
      }),
    ).toBe(32_768);
    expect(
      reservedOutputTokens("llama3.2", {
        kind: "openai-compatible",
        baseUrl: "http://127.0.0.1:11434/v1",
      }),
    ).toBe(0);
    expect(contextBudget({ window: 128_000, reservedOutput: 32_768 })).toBe(
      128_000 - 32_768 - Math.floor(128_000 * 0.1),
    );
  });

  it("builds a breakdown and scales parts to measured usage", () => {
    const breakdown = buildContextBreakdown({
      window: 128_000,
      reserved: 32_768,
      charsPerToken: 4,
      measuredUsed: 10_000,
      parts: [
        { id: "system", label: "System", chars: 8_000 },
        { id: "messages", label: "Messages", chars: 32_000 },
      ],
    });
    expect(breakdown.measured).toBe(true);
    expect(breakdown.used).toBe(10_000);
    expect(breakdown.parts.find((part) => part.id === "system")?.tokens).toBe(2_000);
    expect(breakdown.parts.find((part) => part.id === "messages")?.tokens).toBe(8_000);
    expect(breakdown.parts.find((part) => part.id === "reserved")?.tokens).toBe(32_768);
    expect(scalePartsToUsed([{ id: "a", label: "A", tokens: 3 }], 10)[0]?.tokens).toBe(10);
    expect(formatTokenCount(12_400)).toBe("12.4k");
    expect(formatTokenCount(128_000)).toBe("128k");
    expect(formatTokenCount(1_047_576)).toBe("1M");
    expect(formatContextPercent(12_400, 128_000)).toBe("10%");
    expect(formatContextUsage(12_400, 128_000, { measured: true })).toBe("12.4k / 128k");
    expect(formatContextUsage(12_400, 128_000)).toBe("~12.4k / 128k");
    expect(contextFillLevel(12_000, 128_000)).toBe("ok");
    expect(contextFillLevel(100_000, 128_000)).toBe("warn");
    expect(contextFillLevel(120_000, 128_000)).toBe("hot");
    const split = collectPromptContextParts({
      systemChars: 10_000,
      toolsChars: 4_000,
      rulesChars: 500,
      skillsChars: 1_000,
      mcpChars: 800,
      repoChars: 2_000,
      conversationChars: 3_000,
    });
    expect(split.find((part) => part.id === "system")?.chars).toBe(3_700);
    expect(split.find((part) => part.id === "tools")?.label).toBe("Tools");
    expect(split.find((part) => part.id === "conversation")?.label).toBe("Conversation");
    expect(contextSnapshot({ model: "grok-4" }).window).toBe(256_000);
    expect(contextSnapshot({ model: "grok-4", context: breakdown }).used).toBe(10_000);
    expect(
      buildContextBreakdown({
        window: 100_000,
        reserved: 0,
        measuredUsed: 8_000,
        cachedInputTokens: 2_400,
        parts: [{ id: "conversation", label: "Conversation", chars: 8_000 }],
      }).cachedInputTokens,
    ).toBe(2_400);
  });

  it("caps occupancy at the model window", () => {
    const over = buildContextBreakdown({
      window: 256_000,
      reserved: 0,
      measuredUsed: 275_312,
      cachedInputTokens: 636_000,
      parts: [{ id: "conversation", label: "Conversation", chars: 275_312 * 4 }],
    });
    expect(over.used).toBe(256_000);
    expect(over.window).toBe(256_000);
    expect(over.cachedInputTokens).toBe(256_000);
    expect(over.parts.find((part) => part.id === "conversation")?.tokens).toBe(256_000);
    expect(formatContextPercent(over.used, over.window)).toBe("100%");
    expect(formatContextUsage(over.used, over.window, { measured: true })).toBe("256k / 256k");

    const persisted = contextSnapshot({
      model: "cursor-grok-4.6",
      context: {
        window: 256_000,
        used: 275_312,
        reserved: 0,
        charsPerToken: 4,
        measured: true,
        cachedInputTokens: 636_000,
        parts: [{ id: "conversation", label: "Conversation", tokens: 275_312 }],
      },
    });
    expect(persisted.used).toBe(256_000);
    expect(persisted.cachedInputTokens).toBe(256_000);
    expect(persisted.parts.find((part) => part.id === "conversation")?.tokens).toBe(256_000);
  });

  it("treats CLI prompt totals as window occupancy", () => {
    expect(
      occupancyFromCursorCliUsage({
        inputTokens: 30_624,
        cachedInputTokens: 10_624,
        window: 200_000,
      }),
    ).toEqual({ used: 30_624, cachedInputTokens: 10_624 });
    expect(
      occupancyFromCursorCliUsage({
        inputTokens: 911_312,
        cachedInputTokens: 636_000,
        window: 256_000,
      }),
    ).toEqual({ used: 256_000, cachedInputTokens: 256_000 });
    expect(occupancyFromCursorCliUsage({ inputTokens: 12_400, window: 200_000 })).toEqual({
      used: 12_400,
    });
  });
});

describe("window resolution, compact-at, and measured attribution", () => {
  it("knows current model families and CLI aliases", () => {
    expect(tableContextWindow("gpt-5")).toBe(400_000);
    expect(tableContextWindow("gpt-5.2-codex")).toBe(400_000);
    expect(tableContextWindow("openai/gpt-5")).toBe(400_000);
    expect(tableContextWindow("gpt-4o-mini")).toBe(128_000);
    expect(tableContextWindow("o4-mini")).toBe(200_000);
    expect(tableContextWindow("opus")).toBe(200_000);
    expect(tableContextWindow("sonnet")).toBe(200_000);
    expect(tableContextWindow("claude-opus-5-5[1m]")).toBe(1_000_000);
    expect(tableContextWindow("sonnet[1m]")).toBe(1_000_000);
    expect(tableContextWindow("claude-sonnet-5.5")).toBe(200_000);
    expect(tableContextWindow("auto")).toBeUndefined();
    expect(tableContextWindow("gpt-4.1-mini")).toBe(1_047_576);
  });

  it("resolves override, then reported, then table, then a provider-aware fallback", () => {
    const anthropic = { kind: "anthropic", contextWindows: { "claude-sonnet-5-5": 500_000 } };
    expect(resolveContextWindow({ model: "claude-sonnet-5-5", provider: anthropic })).toEqual({
      window: 500_000,
      source: "override",
    });
    expect(
      resolveContextWindow({
        model: "claude-sonnet-5-5",
        provider: { kind: "anthropic" },
        reported: 1_000_000,
      }),
    ).toEqual({ window: 1_000_000, source: "reported" });
    expect(resolveContextWindow({ model: "gpt-5", provider: { kind: "openai" } })).toEqual({
      window: 400_000,
      source: "table",
    });
    expect(
      resolveContextWindow({
        model: "mystery",
        provider: { kind: "openai-compatible", baseUrl: "http://127.0.0.1:11434/v1" },
      }),
    ).toEqual({ window: OLLAMA_FALLBACK_CONTEXT_WINDOW, source: "fallback" });
    expect(resolveContextWindow({ model: "mystery", provider: { kind: "openai" } })).toEqual({
      window: DEFAULT_CONTEXT_WINDOW,
      source: "fallback",
    });
  });

  it("parses compact-at as tokens or a percent and folds no later than the window allows", () => {
    expect(parseCompactAt("200k")).toEqual({ tokens: 200_000 });
    expect(parseCompactAt("1.5M")).toEqual({ tokens: 1_500_000 });
    expect(parseCompactAt("60%")).toEqual({ percent: 60 });
    expect(parseCompactAt("5%")).toBeUndefined();
    expect(parseCompactAt("100")).toBeUndefined();
    expect(parseCompactAt("lots")).toBeUndefined();
    expect(normalizeCompactAt(" 200k ")).toBe("200000");
    expect(normalizeCompactAt("50 %")).toBe("50%");
    expect(contextBudget({ window: 1_000_000, compactAt: { tokens: 200_000 } })).toBe(200_000);
    expect(contextBudget({ window: 1_000_000, compactAt: { percent: 30 } })).toBe(300_000);
    // Never later than the default budget.
    expect(contextBudget({ window: 100_000, compactAt: { tokens: 500_000 } })).toBe(90_000);
  });

  it("puts a measured surplus in its own row instead of inflating every row", () => {
    const native = buildContextBreakdown({
      window: 200_000,
      reserved: 0,
      charsPerToken: 4,
      measuredUsed: 20_000,
      parts: [
        { id: "system", label: "System", chars: 20_000 },
        { id: "conversation", label: "Conversation", chars: 40_000 },
      ],
    });
    expect(native.parts.map((p) => [p.id, p.tokens])).toEqual([
      ["system", 5_000],
      ["conversation", 10_000],
      ["unattributed", 5_000],
    ]);
    const cli = buildContextBreakdown({
      window: 200_000,
      reserved: 0,
      charsPerToken: 4,
      measuredUsed: 30_000,
      providerKind: "claude-code",
      parts: [{ id: "conversation", label: "Conversation", chars: 40_000 }],
    });
    expect(cli.cli).toBe(true);
    expect(cli.providerKind).toBe("claude-code");
    expect(cli.parts.map((p) => [p.id, p.tokens])).toEqual([
      ["conversation", 10_000],
      ["overhead", 20_000],
    ]);
    // Small gaps are tokenizer noise, folded into the largest row.
    expect(attributeMeasured([{ id: "conversation", label: "C", tokens: 9_900 }], 10_000)).toEqual([
      { id: "conversation", label: "C", tokens: 10_000 },
    ]);
    // Over-estimates still scale down.
    expect(
      attributeMeasured(
        [
          { id: "a", label: "A", tokens: 6_000 },
          { id: "b", label: "B", tokens: 6_000 },
        ],
        6_000,
      ).map((p) => p.tokens),
    ).toEqual([3_000, 3_000]);
  });

  it("counts native tool schemas, not just the one-line catalog", () => {
    const tools = [
      {
        name: "file_read",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    ];
    expect(toolSchemaChars(tools)).toBeGreaterThan(toolCatalogChars(tools));
  });

  it("labels providers, window sources, and cache share", () => {
    expect(providerKindLabel("codex-cli")).toBe("Codex CLI");
    expect(contextWindowSourceLabel("fallback")).toBe("window assumed");
    expect(contextWindowSourceLabel(undefined)).toBeUndefined();
    expect(cachedSharePercent(5_000, 20_000)).toBe(25);
    expect(cachedSharePercent(0, 20_000)).toBeUndefined();
    expect(isCliProviderKind("claude-code")).toBe(true);
    expect(isCliProviderKind("anthropic")).toBe(false);
  });

  it("sanitizes per-model window overrides", () => {
    expect(
      normalizeContextWindowOverrides({ " gpt-5 ": 300_000, tiny: 12, bad: "x", ok: "64k" }),
    ).toEqual({
      "gpt-5": 300_000,
      ok: 64_000,
    });
    expect(normalizeContextWindowOverrides({})).toBeUndefined();
  });
});
