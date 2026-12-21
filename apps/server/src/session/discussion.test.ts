import { expect, it, vi } from "vitest";
import type { AgentSession, LocusConfig } from "@locus/shared";
import { discussionReply } from "./discussion.js";

function setup() {
  const provider = {
    id: "local",
    enabled: true,
    baseUrl: "http://127.0.0.1:11434/v1",
    kind: "openai",
    apiKey: "example",
    inputUsdPerMillion: 1,
    outputUsdPerMillion: 2,
  };
  const config = { providers: [provider] } as unknown as LocusConfig;
  const budgets = { check: vi.fn(async () => ({ ok: true })), record: vi.fn() };
  const complete = vi.fn(async function* () {
    yield { type: "text" as const, text: "ok" };
    yield { type: "usage" as const, inputTokens: 40, outputTokens: 10 };
  });
  const reply = (remaining = 1) =>
    discussionReply(
      { offline: true } as AgentSession,
      config,
      budgets as unknown as Parameters<typeof discussionReply>[2],
      { model: "sample", providerId: "local", prompt: "Review", remaining },
      new AbortController().signal,
      complete,
    );
  return { reply, provider, budgets, complete };
}
it("restricts discussion calls to text and accounts for each reply", async () => {
  const { reply, budgets, complete } = setup();
  const answer = await reply();
  expect(answer.usd).toBeCloseTo(0.00006, 7);
  expect(complete).toHaveBeenCalledWith(
    expect.objectContaining({ allowedTools: [], maxTokens: 1536 }),
    { isolateEnv: true },
  );
  expect(budgets.record).toHaveBeenCalledOnce();
});
it("rejects blocked calls before sending any dialogue", async () => {
  const { reply, budgets, provider, complete } = setup();
  await expect(reply(0.00001)).rejects.toThrow(/Remaining budget/);
  budgets.check.mockResolvedValueOnce({ ok: false });
  await expect(reply()).rejects.toThrow(/Daily budget/);
  provider.baseUrl = "https://example.org";
  await expect(reply()).rejects.toThrow(/Offline/);
  provider.enabled = false;
  await expect(reply()).rejects.toThrow(/configured/);
  expect(complete).not.toHaveBeenCalled();
});

it("accepts CLI login without an API key and keeps cloud and offline restrictions", async () => {
  const { provider, budgets, complete } = setup();
  Object.assign(provider, { kind: "kiro-cli", baseUrl: "kiro-cli://local", apiKey: "" });
  const run = (offline = false) =>
    discussionReply(
      { offline } as AgentSession,
      { providers: [provider] } as unknown as LocusConfig,
      budgets as unknown as Parameters<typeof discussionReply>[2],
      { providerId: provider.id, model: "claude-opus-5.5", prompt: "Review" },
      new AbortController().signal,
      complete,
    );
  await expect(run()).resolves.toMatchObject({ text: "ok" });
  expect(complete).toHaveBeenCalledWith(
    expect.objectContaining({ provider, model: "claude-opus-5.5", allowedTools: [] }),
    { isolateEnv: true },
  );
  await expect(run(true)).rejects.toThrow(/Offline/);
  Object.assign(provider, { kind: "cursor", baseUrl: "https://api.cursor.com" });
  await expect(run()).rejects.toThrow(/requires a repository/);
  expect(complete).toHaveBeenCalledOnce();
});
