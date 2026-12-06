import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, ChatMessage, LocusConfig } from "@locus/shared";
import { api } from "@/lib/api";
import { sampleRetryChoices, sampleRunMissed } from "@/lib/sampleTask";
import { Store, initialState, reducer, type UiState } from "@/state/store";
import { SampleRetryCard } from "./SampleRetryCard";

vi.mock("@/lib/api", () => ({
  api: { startSampleTask: vi.fn(), saveConfig: vi.fn(async (c: unknown) => c) },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = "2020-01-01T00:00:00.000Z";

function testRun(id: string, passed: boolean): ChatMessage[] {
  return [
    {
      id: `${id}-a`,
      role: "assistant",
      content: "",
      createdAt: at,
      toolCalls: [
        {
          id: `${id}-t`,
          name: "exec",
          arguments: { command: "npm test" },
          startedAt: at,
          ...(passed ? { result: "# pass 3\n# fail 0" } : { error: "# fail 2\nexit 1" }),
        },
      ],
    },
    { id: `${id}-done`, role: "assistant", content: "Done.", createdAt: at },
  ];
}

const missed: AgentSession = {
  id: "s1",
  title: "Sample task: fix the receipt",
  os: "ubuntu",
  templateId: "t",
  runtime: "host",
  providerId: "ollama",
  model: "llama3.2",
  status: "idle",
  messages: [{ id: "u", role: "user", content: "fix it", createdAt: at }, ...testRun("r", false)],
  createdAt: at,
  updatedAt: at,
};

const provider = (id: string, name: string, models: string[]) => ({
  id,
  name,
  kind: "openai" as const,
  baseUrl: "",
  models,
  defaultModel: models[0]!,
  enabled: true,
  extraHeaders: {},
});

const config = {
  templates: [],
  providers: [
    provider("ollama", "Ollama", ["llama3.2", "qwen2.5-coder"]),
    provider("openai", "OpenAI", ["gpt-5"]),
    { ...provider("off", "Off", ["x"]), enabled: false },
  ],
} as unknown as LocusConfig;

describe("sampleRunMissed", () => {
  it("is a miss when the last test run failed and not when it passed", () => {
    expect(sampleRunMissed(missed)).toBe(true);
    expect(
      sampleRunMissed({ ...missed, messages: [missed.messages[0]!, ...testRun("p", true)] }),
    ).toBe(false);
  });

  it("ignores running chats, other chats, and race parents", () => {
    expect(sampleRunMissed({ ...missed, status: "running" })).toBe(false);
    expect(sampleRunMissed({ ...missed, title: "Fix login" })).toBe(false);
    expect(
      sampleRunMissed({
        ...missed,
        compare: { groupId: "g", kind: "workers", role: "parent", memberIds: [] },
      }),
    ).toBe(false);
  });
});

describe("sampleRetryChoices", () => {
  it("offers other providers first, then this provider's other models, never the miss", () => {
    expect(sampleRetryChoices(config, missed).map((row) => row.label)).toEqual([
      "OpenAI · gpt-5",
      "Ollama · qwen2.5-coder",
    ]);
  });
});

describe("SampleRetryCard", () => {
  let host: HTMLDivElement;
  let root: Root;
  let state: UiState;

  beforeEach(() => {
    vi.mocked(api.startSampleTask).mockResolvedValue({ session: { ...missed, id: "s2" } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("runs the sample again on the picked model", async () => {
    state = { ...initialState, config, sessions: [missed], selectedId: "s1" };
    function Slice() {
      return (
        <Store.Provider
          value={{
            state,
            dispatch: (action) => {
              state = reducer(state, action);
            },
          }}
        >
          <SampleRetryCard session={missed} />
        </Store.Provider>
      );
    }
    act(() => root.render(<Slice />));
    expect(host.textContent).toContain("Near miss: llama3.2");
    const button = [...host.querySelectorAll("button")].find(
      (row) => row.textContent === "Try OpenAI · gpt-5",
    );
    await act(async () => {
      button!.click();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(api.startSampleTask).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: "openai", model: "gpt-5" }),
    );
    expect(vi.mocked(api.startSampleTask).mock.calls[0]?.[0]).not.toHaveProperty("race");
    expect(state.selectedId).toBe("s2");
  });
});
