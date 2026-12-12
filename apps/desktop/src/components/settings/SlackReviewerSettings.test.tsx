import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  newSlackReviewer,
  parseSlackReviewer,
  type AgentSkill,
  type AiProvider,
  type DailyBudgetStatus,
  type GitForgeAccount,
  type IntegrationAccount,
  type SlackReviewer,
  type SlackReviewRun,
} from "@locus/shared";
import { APP_VERSION } from "@/lib/appInfo";

const apiMock = vi.hoisted(() => ({
  slackStatus: vi.fn(),
  slackConversations: vi.fn(),
  slackUsers: vi.fn(),
  slackReviewerRuns: vi.fn(),
  slackReviewerRun: vi.fn(),
  slackReviewerLogs: vi.fn(async () => ({ entries: [], lastSeq: 0 })),
  slackReviewerReview: vi.fn(),
  slackReviewerTrace: vi.fn(),
  slackReviewerNotes: vi.fn(),
  slackReviewerForgetNotes: vi.fn(),
  slackReviewerProposeNotes: vi.fn(),
  slackReviewerHealth: vi.fn(),
  budgets: vi.fn(async (): Promise<{ status: Partial<DailyBudgetStatus> }> => ({
    status: { day: "2026-11-21", spentUsd: 0, spentTokens: 0 },
  })),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));

import {
  previewReviewerModel,
  SlackReviewerSettings,
  toggleSkillRef,
} from "./SlackReviewerSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const anthropic = {
  id: "anthropic",
  name: "Anthropic",
  kind: "anthropic",
  baseUrl: "https://api.anthropic.com",
  apiKey: "••••••••",
  models: ["claude-opus-5-5", "claude-sonnet-5-5"],
  defaultModel: "claude-opus-5-5",
  enabled: true,
  extraHeaders: {},
} as unknown as AiProvider;

const openai = {
  ...anthropic,
  id: "openai",
  name: "OpenAI",
  kind: "openai",
  models: ["gpt-a"],
  defaultModel: "gpt-a",
} as unknown as AiProvider;

const claudeCode = {
  ...anthropic,
  id: "claude-code",
  name: "Claude Code",
  kind: "claude-code",
  baseUrl: "claude-code://local",
  apiKey: "",
  models: [],
  defaultModel: "",
} as unknown as AiProvider;

const skills: AgentSkill[] = [
  {
    id: "k1",
    name: "security",
    title: "Security",
    hint: "Authz and secrets",
    body: "Check authz.",
  },
  { id: "k2", name: "perf", title: "Performance", hint: "", body: "Flag N+1 queries." },
];

const slackAccount = {
  id: "slack",
  kind: "slack",
  name: "Slack",
  enabled: true,
  defaultProviderId: "openai",
} as unknown as IntegrationAccount;

const run: SlackReviewRun = {
  reviewerId: "r1",
  pr: "acme/api#7",
  url: "https://github.com/acme/api/pull/7",
  outcome: "commented",
  model: "claude-opus-5-5",
  usage: { inputTokens: 1200, outputTokens: 80, cachedInputTokens: 900 },
  usd: 0.0064,
  comments: 2,
  at: "2026-11-21T10:00:00.000Z",
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  apiMock.slackStatus.mockResolvedValue({ connected: true, socket: "up", canPostAsBot: true });
  apiMock.slackConversations.mockResolvedValue([]);
  apiMock.slackUsers.mockResolvedValue([
    { id: "U0123ABCD", name: "alice", realName: "Alice Smith" },
    { id: "U0456EFGH", name: "bob" },
    { id: "U0789IJKL", name: "deploy-bot", isBot: true },
  ]);
  apiMock.slackReviewerRuns.mockResolvedValue({ runs: [run] });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function q<T extends Element = HTMLElement>(selector: string): T {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

/** Holds the reviewer list like Settings' draft does, and exposes it for assertions. */
function mount(
  initial: SlackReviewer[],
  persist = vi.fn(async () => true),
  opts: { providers?: AiProvider[]; skills?: AgentSkill[]; forges?: GitForgeAccount[] } = {},
) {
  const seen: { rows: SlackReviewer[] } = { rows: initial };
  const onOpenIntegrations = vi.fn();
  const onOpenChat = vi.fn();
  function Harness() {
    const [rows, setRows] = useState(initial);
    const [expanded, setExpanded] = useState<string | null>(initial[0]?.id ?? null);
    seen.rows = rows;
    return (
      <SlackReviewerSettings
        reviewers={rows}
        providers={opts.providers ?? [anthropic, openai]}
        integrations={[slackAccount]}
        skills={opts.skills ?? []}
        expanded={expanded}
        onToggleExpand={(id) => setExpanded((open) => (open === id ? null : id))}
        onAdd={() => setRows((list) => [...list, newSlackReviewer(`n${list.length}`, list.length)])}
        onPatch={(i, patch) =>
          setRows((list) =>
            list.map((row, j) =>
              j !== i ? row : typeof patch === "function" ? patch(row) : { ...row, ...patch },
            ),
          )
        }
        onRemove={(i) => setRows((list) => list.filter((_, j) => j !== i))}
        onPersist={persist}
        onOpenIntegrations={onOpenIntegrations}
        onOpenChat={onOpenChat}
        forges={opts.forges}
      />
    );
  }
  act(() => root.render(<Harness />));
  return { seen, persist, onOpenIntegrations, onOpenChat };
}

const reviewer = (over: Record<string, unknown> = {}) =>
  parseSlackReviewer({ id: "r1", name: "API reviews", channelId: "C1", ...over })!;

describe("SlackReviewerSettings", () => {
  it("opens on activity and shows reviewer setup and diagnostics on demand", () => {
    mount([]);
    const view = (id: string) => q<HTMLElement>(`#review-view-${id}`);
    const open = (label: string) =>
      act(() =>
        [...host.querySelectorAll<HTMLButtonElement>("nav button")]
          .find((button) => button.textContent === label)!
          .click(),
      );

    expect(view("activity").hidden).toBe(false);
    expect(view("reviewers").hidden).toBe(true);
    expect(view("diagnostics").hidden).toBe(true);

    open("Reviewers");
    expect(view("activity").hidden).toBe(true);
    expect(view("reviewers").hidden).toBe(false);
    expect(view("reviewers").querySelector('[data-testid="slack-reviewer-add"]')).toBeTruthy();

    open("Diagnostics");
    expect(view("reviewers").hidden).toBe(true);
    expect(view("diagnostics").hidden).toBe(false);
  });

  it("saves settings, runs the reviewer from its collapsed card and refreshes Activity", async () => {
    const { persist } = mount([reviewer(), reviewer({ id: "r2", enabled: false })]);
    apiMock.slackReviewerRun.mockResolvedValue({ ok: true });
    await flush();

    act(() => {
      q<HTMLButtonElement>('[aria-controls="review-view-reviewers"]').click();
      q<HTMLButtonElement>('[aria-label="Collapse API reviews"]').click();
    });
    const button = q<HTMLButtonElement>('[data-testid="slack-reviewer-run-now-r1"]');
    expect(q<HTMLButtonElement>('[data-testid="slack-reviewer-run-now-r2"]').disabled).toBe(true);
    await act(async () => button.click());
    expect(persist).toHaveBeenCalledBefore(apiMock.slackReviewerRun);
    expect(apiMock.slackReviewerRun).toHaveBeenCalledExactlyOnceWith("r1");
    expect(apiMock.slackReviewerRuns).toHaveBeenCalledTimes(2);
    expect(q('[data-testid="slack-reviewer-r1"] [role="status"]').textContent).toContain(
      "Check complete",
    );
  });

  it("lists in-progress reviews, watched review chats and past ones, each opening its thread", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [
        { ...run, channelId: "C1", threadTs: "101.0" },
        { ...run, pr: "acme/api#6", dryRun: true },
      ],
      active: [
        {
          reviewerId: "r1",
          pr: "acme/api#9",
          url: "https://github.com/acme/api/pull/9",
          kind: "review",
          status: "running",
          since: "2026-11-21T10:05:00.000Z",
          channelId: "C1",
          threadTs: "103.0",
        },
      ],
      threads: [
        {
          reviewerId: "r1",
          pr: "acme/api#7",
          url: "https://github.com/acme/api/pull/7",
          channelId: "C1",
          threadTs: "101.0",
          at: "2026-11-21T10:00:00.000Z",
          answers: 2,
        },
      ],
    });
    const { onOpenChat } = mount([reviewer()]);
    await flush();
    const active = q('[data-testid="slack-reviewer-active"]');
    expect(active.textContent).toContain("Reviewing");
    expect(active.textContent).toContain("acme/api#9");
    const threads = q('[data-testid="slack-reviewer-threads"]');
    expect(threads.textContent).toContain("2 questions answered");
    // The dry run has no thread, so only the real run gets a button.
    expect(
      q('[data-testid="slack-reviewer-runs"]').querySelectorAll(
        '[data-testid="slack-reviewer-open-chat"]',
      ),
    ).toHaveLength(1);
    act(() =>
      active.querySelector<HTMLButtonElement>('[data-testid="slack-reviewer-open-chat"]')!.click(),
    );
    expect(onOpenChat).toHaveBeenLastCalledWith("C1", "103.0");
    act(() =>
      threads.querySelector<HTMLButtonElement>('[data-testid="slack-reviewer-open-chat"]')!.click(),
    );
    expect(onOpenChat).toHaveBeenLastCalledWith("C1", "101.0");
  });

  it("labels a review that checked a fix loop round", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [
        {
          ...run,
          fixLoop: { round: 1, fixed: 1, unverified: 0, open: 1, next: "next-round" },
        },
      ],
    });
    mount([reviewer()]);
    await flush();
    const runs = q('[data-testid="slack-reviewer-runs"]');
    expect(runs.textContent).toContain("Verified a fix");
    expect(runs.textContent).toContain("fix round 1: 1 fixed, 1 still open, sent back");
  });

  it("opens a run's trace with its reasoning, tool calls and their output", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [
        { ...run, traceId: "3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f" },
        { ...run, pr: "acme/api#6" },
      ],
    });
    apiMock.slackReviewerTrace.mockResolvedValue({
      id: "3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
      reviewerId: "r1",
      pr: "acme/api#7",
      kind: "review",
      model: "claude-opus-5-5",
      startedAt: "2026-11-21T10:00:00.000Z",
      finishedAt: "2026-11-21T10:01:00.000Z",
      steps: [
        { kind: "prompt", text: "Review acme/api#7", at: "2026-11-21T10:00:00.000Z" },
        { kind: "thinking", text: "Who calls a.b?", at: "2026-11-21T10:00:01.000Z" },
        {
          kind: "tool",
          id: "t1",
          tool: "read_file",
          args: '{"path":"src/b.ts"}',
          output: "9  use(a.b)",
          at: "2026-11-21T10:00:02.000Z",
        },
        {
          kind: "tool",
          id: "t2",
          tool: "run_shell",
          output: "not available",
          refused: true,
          at: "2026-11-21T10:00:03.000Z",
        },
        { kind: "text", text: '{"verdict":"comment"}', at: "2026-11-21T10:00:04.000Z" },
      ],
    });
    mount([reviewer()]);
    await flush();
    const runs = q('[data-testid="slack-reviewer-runs"]');
    // Only the run with a trace gets the toggle.
    const toggles = runs.querySelectorAll<HTMLButtonElement>(
      '[data-testid="slack-reviewer-trace-toggle"]',
    );
    expect(toggles).toHaveLength(1);
    act(() => toggles[0]!.click());
    await flush();
    expect(apiMock.slackReviewerTrace).toHaveBeenCalledWith("3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f");
    const trace = q('[data-testid="slack-reviewer-trace"]');
    expect(trace.textContent).toContain("2 tool calls");
    expect(trace.textContent).toContain("1 refused");
    expect(q('[data-testid="slack-reviewer-trace-thinking"]').textContent).toContain(
      "Who calls a.b?",
    );
    const tools = trace.querySelectorAll('[data-testid="slack-reviewer-trace-tool"]');
    expect(tools[0]!.textContent).toContain("read_file");
    expect(tools[0]!.textContent).toContain("src/b.ts");
    expect(tools[0]!.textContent).toContain("9  use(a.b)");
    expect(tools[1]!.textContent).toContain("refused");

    // Export: fetched fresh, then saved as a file named after the PR.
    const saved: Array<{ name: string; type: string; text: string }> = [];
    const create = vi.fn((blob: Blob) => {
      void blob.text().then((text) => saved.push({ name: "", type: blob.type, text }));
      return "blob:trace";
    });
    const clicks: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push(this.download);
    });
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    try {
      const calls = apiMock.slackReviewerTrace.mock.calls.length;
      act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-trace-export-md"]').click());
      await flush();
      act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-trace-export-json"]').click());
      await flush();
      expect(apiMock.slackReviewerTrace.mock.calls.length).toBe(calls + 2);
      expect(clicks).toEqual([
        "slack-review-acme-api-7-20261121-1000.md",
        "slack-review-acme-api-7-20261121-1000.json",
      ]);
      expect(saved[0]!.type).toBe("text/markdown");
      expect(saved[0]!.text).toContain("# Review trace: acme/api#7");
      expect(saved[0]!.text).toContain("## 3. Tool: `read_file`");
      expect(saved[1]!.type).toBe("application/json");
      expect(JSON.parse(saved[1]!.text).steps).toHaveLength(5);
    } finally {
      click.mockRestore();
    }
    act(() => toggles[0]!.click());
    expect(host.querySelector('[data-testid="slack-reviewer-trace"]')).toBeNull();
  });

  it("shows the empty state, the Slack sign-in callout, and adds a reviewer", async () => {
    apiMock.slackStatus.mockResolvedValue({ connected: false, socket: "down" });
    apiMock.slackReviewerRuns.mockResolvedValue({ runs: [] });
    const { seen, onOpenIntegrations } = mount([]);
    await flush();
    expect(q('[data-testid="slack-reviewers-empty"]').textContent).toContain("No reviewers yet");
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewers-signin"] button').click());
    expect(onOpenIntegrations).toHaveBeenCalled();
    expect(host.querySelector('[data-testid="slack-reviewer-runs-empty"]')).toBeNull();
    expect(q(".review-activity-empty").textContent).toContain("Set up a Slack reviewer");

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-add"]').click());
    expect(seen.rows).toHaveLength(1);
    expect(seen.rows[0]!.channelId).toBe("");
    expect(host.textContent).toContain("Needs a channel");
  });

  it("summarises the reviewer with the channel name and the model it will use", async () => {
    apiMock.slackConversations.mockResolvedValue([
      { id: "C1", name: "pr-reviews", kind: "channel" },
      { id: "D1", name: "bob", kind: "im" },
    ]);
    mount([reviewer()]);
    await flush();
    const card = q('[data-testid="slack-reviewer-r1"]');
    expect(card.textContent).toContain("#pr-reviews · gpt-a · Comment only");
    expect(card.textContent).toContain("Watching");
    expect(card.textContent).toContain("Uses OpenAI · gpt-a (Slack default)");
  });

  it("edits the channel, prompt, and behaviour fields", async () => {
    const { seen } = mount([reviewer({ channelId: "" })]);
    await flush();
    act(() => setValue(q('[data-testid="slack-reviewer-channel-r1"]'), " C9 "));
    expect(seen.rows[0]!.channelId).toBe("C9");

    act(() => setValue(q('[data-testid="slack-reviewer-prompt-r1"]'), "Check auth."));
    expect(seen.rows[0]!.prompt).toBe("Check auth.");

    const repos = q<HTMLTextAreaElement>('[data-testid="slack-reviewer-repos-r1"]');
    act(() => setValue(repos, "acme/api\n acme/web-* , "));
    act(() => repos.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.repos).toEqual(["acme/api", "acme/web-*"]);
  });

  it("pins and unpins a model", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-pin-model-r1"]').click());
    expect(seen.rows[0]).toMatchObject({ providerId: "openai", model: "gpt-a" });
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-pin-model-r1"]').click());
    expect(seen.rows[0]!.providerId).toBeUndefined();
    expect(seen.rows[0]!.model).toBeUndefined();
  });

  it("clamps token budget numbers on blur", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    const input = q<HTMLInputElement>("#reviewer-maxDiffChars");
    act(() => setValue(input, "5"));
    act(() => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.maxDiffChars).toBe(2_000);
    expect(input.value).toBe("2000");
  });

  it("turns off token limits, disabling the budget fields", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    expect(q<HTMLInputElement>("#reviewer-maxDiffChars").disabled).toBe(false);
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-unlimited-r1"]').click());
    expect(seen.rows[0]!.unlimitedTokens).toBe(true);
    expect(q<HTMLInputElement>("#reviewer-maxDiffChars").disabled).toBe(true);
    expect(q<HTMLInputElement>("#reviewer-maxFileChars").disabled).toBe(true);
    expect(q<HTMLInputElement>("#reviewer-maxOutputTokens").disabled).toBe(true);
    expect(q<HTMLInputElement>("#reviewer-contextLines").disabled).toBe(false);
    expect(q('[data-testid="slack-reviewer-unlimited-note-r1"]').textContent).toContain("32,000");
    expect(q('[data-testid="slack-reviewer-r1"]').textContent).toContain("No token limits");
  });

  it("previews and resets status templates", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    const started = q<HTMLTextAreaElement>('[data-testid="slack-reviewer-status-started"]');
    act(() => setValue(started, "On it: {pr} with {model}"));
    expect(seen.rows[0]!.status.started).toBe("On it: {pr} with {model}");
    const field = started.closest(".slack-reviewer-template")!;
    expect(field.textContent).toContain("On it: acme/api#482 with gpt-a");
    expect(field.querySelector("a")?.getAttribute("href")).toBe(
      "https://github.com/acme/api/pull/482",
    );
    act(() => (field.querySelector("label button") as HTMLButtonElement).click());
    expect(seen.rows[0]!.status.started).toContain("Looking at {pr} now");
  });

  it("previews the Slack thread this reviewer will post", async () => {
    mount([reviewer()]);
    await flush();
    const preview = q('[data-testid="slack-reviewer-preview-r1"]');
    expect(q('[data-testid="slack-reviewer-preview-request"]').textContent).toContain("alice");
    const started = q('[data-testid="slack-reviewer-preview-reply-started"]');
    expect(started.textContent).toContain("Locus");
    expect(started.textContent).toContain("App");
    expect(started.textContent).toContain("👀 Looking at acme/api#482 now. Model: gpt-a (OpenAI).");
    expect(started.querySelector("a")?.getAttribute("href")).toBe(
      "https://github.com/acme/api/pull/482",
    );
    expect(started.querySelector("code")?.textContent).toBe("gpt-a");
    const done = q('[data-testid="slack-reviewer-preview-reply-commented"]');
    expect(done.textContent).toContain("📝 Left 3 comments on acme/api#482.");
    expect(done.querySelector("em")?.textContent).toContain("10.2k in (3.1k cached) / 640 out");
    expect(preview.textContent).toContain("2 replies");
    // Comment-only reviewers never approve, so the preview does not offer it.
    expect(
      host.querySelector('[data-testid="slack-reviewer-preview-outcome-approved"]'),
    ).toBeNull();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-preview-outcome-clean"]').click());
    expect(q('[data-testid="slack-reviewer-preview-reply-clean"]').textContent).toContain(
      "✅ Looks good, no issues found in acme/api#482.",
    );
  });

  it("updates Slack message previews when the Locus version toggle changes", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    const toggle = q<HTMLButtonElement>('[data-testid="slack-reviewer-include-locus-version-r1"]');
    const status = q('[data-testid="slack-reviewer-status-preview-started"]');
    const reply = q('[data-testid="slack-reviewer-preview-reply-commented"]');
    const version = `Locus v${APP_VERSION}`;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(reply.textContent).not.toContain(version);

    act(() => toggle.click());
    expect(seen.rows[0]!.includeLocusVersion).toBe(true);
    expect(status.textContent).toContain(version);
    expect(reply.textContent).toContain(version);

    act(() => toggle.click());
    expect(seen.rows[0]!.includeLocusVersion).toBe(false);
    expect(status.textContent).not.toContain(version);
    expect(reply.textContent).not.toContain(version);
  });

  it("previews the final reply's buttons, and none when they are off", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    const done = q('[data-testid="slack-reviewer-preview-reply-commented"]');
    const buttons = [...done.querySelectorAll(".slack-reviewer-preview-button")].map(
      (el) => el.textContent,
    );
    expect(buttons.filter((name) => name === "🔧 Fix")).toHaveLength(3);
    expect(buttons).toContain("Dismiss…");
    expect(buttons).toContain("Full re-review");
    expect(buttons).toContain("Stop watching");
    expect(done.textContent).toContain("#1 · major · src/auth/refresh.ts:42");
    // The started line has none.
    expect(
      q('[data-testid="slack-reviewer-preview-reply-started"]').querySelector(
        ".slack-reviewer-preview-button",
      ),
    ).toBeNull();

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-buttons-r1"]').click());
    expect(seen.rows[0]!.interactiveButtons).toBe(false);
    expect(
      q('[data-testid="slack-reviewer-preview-reply-commented"]').querySelector(
        ".slack-reviewer-preview-button",
      ),
    ).toBeNull();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-fix-r1"]').click());
    expect(seen.rows[0]!.fixInThread).toBe(false);
  });

  it("previews the risk line, suggested reviewers and the walkthrough follow-up", async () => {
    const { seen } = mount([reviewer({ triageDetail: true })]);
    await flush();
    const done = q('[data-testid="slack-reviewer-preview-reply-commented"]');
    expect(done.textContent).toContain("Risk: medium");
    expect(done.textContent).toContain("Suggested reviewers: bob (owns src/auth/**)");
    const detail = q('[data-testid="slack-reviewer-preview-reply-triage-detail"]');
    expect(detail.textContent).toContain("Walkthrough");
    expect(detail.textContent).toContain("Test plan");

    expect(done.textContent).not.toContain("Release note");
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-release-notes-r1"]').click());
    expect(seen.rows[0]!.releaseNotes).toBe(true);
    expect(q('[data-testid="slack-reviewer-preview-reply-commented"]').textContent).toContain(
      "Release note: Sessions now refresh",
    );

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-triage-r1"]').click());
    expect(seen.rows[0]!.triage).toBe(false);
    expect(q('[data-testid="slack-reviewer-preview-reply-commented"]').textContent).not.toContain(
      "Risk",
    );
    expect(
      host.querySelector('[data-testid="slack-reviewer-preview-reply-triage-detail"]'),
    ).toBeNull();
  });

  it("turns on specialist passes and picks which run", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    expect(host.querySelector('[data-testid="slack-reviewer-specialist-security-r1"]')).toBeNull();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-specialists-r1"]').click());
    expect(seen.rows[0]!.specialistPasses).toBe(true);
    act(() =>
      q<HTMLButtonElement>('[data-testid="slack-reviewer-specialist-concurrency-r1"]').click(),
    );
    expect(seen.rows[0]!.specialistPassesList).toEqual(["security", "contracts", "tests"]);
    const min = q<HTMLInputElement>('[data-testid="slack-reviewer-specialist-min-r1"]');
    expect(min.value).toBe("200");
    act(() => setValue(min, "50"));
    act(() => min.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.specialistWhen).toEqual({ minDiffLines: 50 });
    // The opt-in passes are offered too, and the relevance switch keeps the size condition.
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-specialist-iac-r1"]').click());
    expect(seen.rows[0]!.specialistPassesList).toEqual(["security", "contracts", "tests", "iac"]);
    const relevant = q<HTMLButtonElement>('[data-testid="slack-reviewer-specialist-relevant-r1"]');
    act(() => relevant.click());
    expect(seen.rows[0]!.specialistWhen).toEqual({ minDiffLines: 50, relevantOnly: false });
    act(() => setValue(min, "60"));
    act(() => min.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.specialistWhen).toEqual({ minDiffLines: 60, relevantOnly: false });
    act(() => relevant.click());
    expect(seen.rows[0]!.specialistWhen).toEqual({ minDiffLines: 60 });
  });

  it("previews skips without a started reply, and verdict outcomes in verdict mode", async () => {
    mount([reviewer({ forgeMode: "verdict" })]);
    await flush();
    act(() =>
      q<HTMLButtonElement>('[data-testid="slack-reviewer-preview-outcome-skipped"]').click(),
    );
    expect(host.querySelector('[data-testid="slack-reviewer-preview-reply-started"]')).toBeNull();
    expect(q('[data-testid="slack-reviewer-preview-reply-skipped"]').textContent).toContain(
      "Skipped acme/api#482: it is a draft",
    );
    expect(q('[data-testid="slack-reviewer-preview-r1"]').textContent).toContain("1 reply");
    act(() =>
      q<HTMLButtonElement>(
        '[data-testid="slack-reviewer-preview-outcome-changesRequested"]',
      ).click(),
    );
    expect(
      q('[data-testid="slack-reviewer-preview-reply-changesRequested"]').textContent,
    ).toContain("❌ Requested changes on acme/api#482: 2 comments.");
    expect(host.querySelector('[data-testid="slack-reviewer-preview-outcome-clean"]')).toBeNull();
  });

  it("previews posting as me, reactions, and edited templates live", async () => {
    apiMock.slackStatus.mockResolvedValue({
      connected: true,
      socket: "up",
      userName: "Sam Rivera",
    });
    mount([reviewer({ postAs: "user", reactions: true })]);
    await flush();
    const started = q('[data-testid="slack-reviewer-preview-reply-started"]');
    expect(started.textContent).toContain("Sam Rivera");
    expect(started.textContent).not.toContain("App");
    expect(
      q('[data-testid="slack-reviewer-preview-request"] .slack-reactions').textContent,
    ).toContain("📝");

    act(() =>
      setValue(q('[data-testid="slack-reviewer-status-commented"]'), "*Done* with {pr} :tada:"),
    );
    const done = q('[data-testid="slack-reviewer-preview-reply-commented"]');
    expect(done.querySelector(".slack-md strong")?.textContent).toBe("Done");
    expect(done.textContent).toContain("🎉");
  });

  it("switches the reaction legend and previews its marks", async () => {
    mount([reviewer({ reactions: true })]);
    await flush();
    const legend = q('[data-testid="slack-reviewer-reactions-preset-legend-r1"]');
    expect(
      q('[data-testid="slack-reviewer-reactions-preset-classic-r1"]').getAttribute("aria-pressed"),
    ).toBe("true");
    act(() => (legend as HTMLButtonElement).click());
    await flush();
    expect(
      q('[data-testid="slack-reviewer-reactions-preset-legend-r1"]').getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      (q('[data-testid="slack-reviewer-reactions-pickup-r1"]') as HTMLInputElement).value,
    ).toBe("robot_face");
    expect(
      q('[data-testid="slack-reviewer-preview-request"] .slack-reactions').textContent,
    ).toContain("🤖");
  });

  it("offers CLI agents and warns when one reviews untrusted PRs", async () => {
    mount([reviewer()], undefined, { providers: [anthropic, openai, claudeCode] });
    await flush();
    expect(host.querySelector('[data-testid="slack-reviewer-cli-warning-r1"]')).toBeNull();
    expect(host.textContent).toContain("You can also pick a CLI agent");
    act(() => root.unmount());
    host.innerHTML = "";
    root = createRoot(host);
    mount([reviewer({ providerId: "claude-code" })], undefined, {
      providers: [anthropic, openai, claudeCode],
    });
    await flush();
    const warning = q('[data-testid="slack-reviewer-cli-warning-r1"]');
    expect(warning.textContent).toContain("Claude Code is a CLI agent with its own tools");
    expect(warning.textContent).toContain("SSH keys");
    expect(warning.textContent).toContain("inside a sandbox");
    expect(warning.textContent).toContain("still has internet access");
    expect(q('[data-testid="slack-reviewer-r1"]').textContent).toContain("Claude Code default");
    expect(q('[data-testid="slack-reviewer-cli-budget-r1"]').textContent).toContain("command line");
  });

  it("warns when a long prompt leaves a CLI agent little room for the diff", async () => {
    mount([reviewer({ providerId: "claude-code", prompt: "x".repeat(70_000) })], undefined, {
      providers: [anthropic, openai, claudeCode],
    });
    await flush();
    expect(q('[data-testid="slack-reviewer-prompt-cli-warning-r1"]').textContent).toContain(
      "little room for the diff",
    );
    act(() => root.unmount());
    host.innerHTML = "";
    root = createRoot(host);
    mount([reviewer({ prompt: "x".repeat(90_000) })], undefined, {
      providers: [anthropic, openai, claudeCode],
    });
    await flush();
    expect(host.querySelector('[data-testid="slack-reviewer-prompt-cli-warning-r1"]')).toBeNull();
  });

  it("toggles skills into the prompt and reports what is sent", async () => {
    const { seen } = mount([reviewer({ prompt: "Be strict." })], undefined, { skills });
    await flush();
    expect(q('[data-testid="slack-reviewer-skills-summary-r1"]').textContent).toContain(
      "Only named skills are sent",
    );
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-skill-security"]').click());
    expect(seen.rows[0]!.prompt).toBe("Be strict. /security");
    expect(q('[data-testid="slack-reviewer-skill-security"]').getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(q('[data-testid="slack-reviewer-skills-summary-r1"]').textContent).toContain(
      "Sends 1 skill with every review",
    );
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-skill-security"]').click());
    expect(seen.rows[0]!.prompt).toBe("Be strict.");

    act(() => setValue(q('[data-testid="slack-reviewer-prompt-r1"]'), "Use /perf and /nope."));
    expect(q('[data-testid="slack-reviewer-skills-unknown-r1"]').textContent).toContain("/nope");
    expect(q('[data-testid="slack-reviewer-skill-perf"]').getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("points to Settings → Skills when there are none", async () => {
    mount([reviewer()]);
    await flush();
    expect(q('[data-testid="slack-reviewer-skills-summary-r1"]').textContent).toContain(
      "Add them in Settings → Skills",
    );
  });

  it("warns when the reviewer can approve PRs", async () => {
    mount([reviewer({ forgeMode: "verdict" })]);
    await flush();
    expect(host.textContent).toContain("This reviewer can approve PRs");
  });

  it("saves, runs a test review, and lists the result", async () => {
    const result = {
      ...run,
      pr: "acme/api#9",
      outcome: "approved" as const,
      at: "2026-11-21T11:00:00.000Z",
    };
    apiMock.slackReviewerReview.mockResolvedValue(result);
    const { persist } = mount([reviewer()]);
    await flush();
    expect(q('[data-testid="slack-reviewer-runs"]').textContent).toContain("acme/api#7");
    expect(q('[data-testid="slack-reviewer-runs"]').textContent).toContain(
      "1,200 in (900 cached) / 80 out",
    );

    act(() =>
      setValue(
        q('[data-testid="slack-reviewer-test-url-r1"]'),
        " https://github.com/acme/api/pull/9 ",
      ),
    );
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="slack-reviewer-test-run-r1"]').click();
    });
    await flush();
    expect(persist).toHaveBeenCalled();
    // Try it is a dry run unless switched off.
    expect(apiMock.slackReviewerReview).toHaveBeenCalledWith(
      "r1",
      "https://github.com/acme/api/pull/9",
      undefined,
      { dryRun: true },
    );
    expect(q('[data-testid="slack-reviewer-test-result-r1"]').textContent).toContain("Approved");
    expect(q('[data-testid="slack-reviewer-runs"]').textContent).toContain("acme/api#9");
  });

  it("shows a test review error", async () => {
    apiMock.slackReviewerReview.mockRejectedValue(new Error("No forge account for github.com"));
    mount([reviewer()]);
    await flush();
    act(() =>
      setValue(
        q('[data-testid="slack-reviewer-test-url-r1"]'),
        "https://github.com/acme/api/pull/9",
      ),
    );
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="slack-reviewer-test-run-r1"]').click();
    });
    await flush();
    expect(host.textContent).toContain("No forge account for github.com");
  });
});

describe("toggleSkillRef", () => {
  it("adds once and removes every reference without touching paths", () => {
    expect(toggleSkillRef("", "perf", true)).toBe("/perf");
    expect(toggleSkillRef("Check src/perf and /perf.", "perf", true)).toBe(
      "Check src/perf and /perf.",
    );
    expect(toggleSkillRef("Check src/perf and /perf, then (/perf)", "perf", false)).toBe(
      "Check src/perf and, then ()",
    );
    expect(toggleSkillRef("line one\n", "perf", true)).toBe("line one /perf");
  });
});

describe("previewReviewerModel with CLI agents", () => {
  it("uses a CLI agent only when named, labelled with its default model", () => {
    expect(
      previewReviewerModel({ providerId: "claude-code" }, [claudeCode, anthropic], undefined),
    ).toMatchObject({
      model: "Claude Code default",
      cli: true,
      source: "reviewer",
    });
    expect(previewReviewerModel({}, [claudeCode, anthropic], undefined)).toMatchObject({
      provider: { id: "anthropic" },
      cli: false,
    });
    expect(previewReviewerModel({}, [claudeCode], undefined)).toBeUndefined();
  });
});

describe("previewReviewerModel", () => {
  it("prefers the reviewer, then the Slack default, then the first API provider", () => {
    expect(
      previewReviewerModel(
        { providerId: "anthropic", model: "claude-sonnet-5-5" },
        [anthropic, openai],
        slackAccount,
      ),
    ).toMatchObject({
      provider: { id: "anthropic" },
      model: "claude-sonnet-5-5",
      source: "reviewer",
    });
    expect(previewReviewerModel({}, [anthropic, openai], slackAccount)).toMatchObject({
      source: "slack",
      model: "gpt-a",
    });
    expect(previewReviewerModel({}, [anthropic, openai], undefined)).toMatchObject({
      source: "first",
      model: "claude-opus-5-5",
    });
    expect(previewReviewerModel({}, [{ ...anthropic, enabled: false }], undefined)).toBeUndefined();
  });

  it("shows dry-run findings, and posts for real with dry run off", async () => {
    apiMock.slackReviewerReview.mockResolvedValue({
      ...run,
      dryRun: true,
      summary: "One bug.",
      findings: [
        {
          id: 1,
          path: "src/a.ts",
          line: 2,
          severity: "major",
          body: "B is wrong",
          suggestion: "b",
        },
      ],
    });
    mount([reviewer()]);
    await flush();
    act(() =>
      setValue(
        q('[data-testid="slack-reviewer-test-url-r1"]'),
        "https://github.com/acme/api/pull/9",
      ),
    );
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="slack-reviewer-test-run-r1"]').click();
    });
    await flush();
    const findings = q('[data-testid="slack-reviewer-test-findings-r1"]').textContent;
    expect(findings).toContain("One bug.");
    expect(findings).toContain("major src/a.ts:2 B is wrong");
    expect(q('[data-testid="slack-reviewer-test-result-r1"]').textContent).toContain("dry run");

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-test-dry-r1"]').click());
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="slack-reviewer-test-run-r1"]').click();
    });
    await flush();
    expect(apiMock.slackReviewerReview).toHaveBeenLastCalledWith(
      "r1",
      "https://github.com/acme/api/pull/9",
      undefined,
      { dryRun: false },
    );

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-test-full-r1"]').click());
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="slack-reviewer-test-run-r1"]').click();
    });
    expect(apiMock.slackReviewerReview).toHaveBeenLastCalledWith(
      "r1",
      "https://github.com/acme/api/pull/9",
      undefined,
      { dryRun: false, fullRereview: true },
    );
  });

  it("edits review context, thread options, the author map and the cost cap", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-questions-r1"]').click());
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-guidelines-r1"]').click());
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-incremental-r1"]').click());
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-stacked-r1"]').click());
    expect(seen.rows[0]).toMatchObject({
      answerQuestions: true,
      repoGuidelines: false,
      incrementalRereview: false,
      stackedPrs: false,
    });
    // The CI approval hold only shows when the reviewer can approve.
    expect(host.querySelector('[data-testid="slack-reviewer-ci-hold-r1"]')).toBeNull();

    const authors = q<HTMLTextAreaElement>('[data-testid="slack-reviewer-authors-r1"]');
    act(() => setValue(authors, "Alice: <@U0123ABC>\nnot a mapping line here"));
    act(() => authors.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.authorSlackIds).toEqual({ alice: "U0123ABC" });

    const cost = q<HTMLInputElement>('[data-testid="slack-reviewer-cost-r1"]');
    act(() => setValue(cost, "0.333"));
    act(() => cost.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.maxCostUsd).toBe(0.33);
  });

  it("edits production context: lookback, hot threshold, strict mode and Sentry projects", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-production-strict-r1"]').click());
    const days = q<HTMLInputElement>('[data-testid="slack-reviewer-production-days-r1"]');
    act(() => setValue(days, "200"));
    act(() => days.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    const hot = q<HTMLInputElement>('[data-testid="slack-reviewer-production-hot-r1"]');
    act(() => setValue(hot, "500"));
    act(() => hot.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    const projects = q<HTMLTextAreaElement>(
      '[data-testid="slack-reviewer-production-projects-r1"]',
    );
    act(() => setValue(projects, "Acme/API = api, worker\nnot a mapping"));
    act(() => projects.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.productionContext).toMatchObject({
      enabled: true,
      strictOnHot: true,
      lookbackDays: 90,
      hotEvents: 500,
      sentryProjects: { "acme/api": ["api", "worker"] },
    });
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-production-r1"]').click());
    expect(seen.rows[0]!.productionContext.enabled).toBe(false);
    expect(host.querySelector('[data-testid="slack-reviewer-production-days-r1"]')).toBeNull();
  });

  it("turns on fix until clean with its rounds, and disables it without fixes from the thread", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    expect(host.querySelector('[data-testid="slack-reviewer-fix-loop-rounds-r1"]')).toBeNull();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-fix-loop-r1"]').click());
    expect(seen.rows[0]!.fixLoop).toEqual({
      enabled: true,
      maxRounds: 2,
      requireProof: true,
      waitMinutes: 240,
    });
    const rounds = q<HTMLInputElement>('[data-testid="slack-reviewer-fix-loop-rounds-r1"]');
    act(() => setValue(rounds, "9"));
    act(() => rounds.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.fixLoop.maxRounds).toBe(5);
    const wait = q<HTMLInputElement>('[data-testid="slack-reviewer-fix-loop-wait-r1"]');
    act(() => setValue(wait, "60"));
    act(() => wait.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(seen.rows[0]!.fixLoop.waitMinutes).toBe(60);
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-fix-loop-proof-r1"]').click());
    expect(seen.rows[0]!.fixLoop.requireProof).toBe(false);

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-fix-r1"]').click());
    expect(q<HTMLButtonElement>('[data-testid="slack-reviewer-fix-loop-r1"]').disabled).toBe(true);
    expect(host.textContent).toContain('Needs "Fix findings from the thread".');
    expect(host.querySelector('[data-testid="slack-reviewer-fix-loop-rounds-r1"]')).toBeNull();
  });

  it("shows thumbs up and down per run and per reviewer", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [{ ...run, votes: { up: 3, down: 1 } }],
      feedback: { r1: { up: 5, down: 2, reviews: 4 } },
    });
    mount([reviewer()]);
    await flush();
    expect(q('[data-testid="slack-reviewer-runs"]').textContent).toContain("👍 3 · 👎 1");
    expect(q('[data-testid="slack-reviewer-r1"]').textContent).toContain("👍 5 · 👎 2");
  });

  it("double-checks serious findings by default, optionally on a second model", async () => {
    const { seen } = mount([reviewer({ providerId: "anthropic", model: "claude-opus-5-5" })]);
    await flush();
    const verify = q<HTMLButtonElement>('[data-testid="slack-reviewer-verify-r1"]');
    expect(verify.getAttribute("aria-checked")).toBe("true");
    expect(q('[data-testid="slack-reviewer-verify-scope-r1"]')).toBeTruthy();
    // Without a second model, a hint says a different one checks more independently.
    expect(q('[data-testid="slack-reviewer-r1"]').textContent).toContain(
      "A different model makes a more independent check",
    );

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-verify-model-r1"]').click());
    expect(seen.rows[0]).toMatchObject({
      verifyProviderId: "anthropic",
      verifyModel: "claude-opus-5-5",
    });
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-verify-model-r1"]').click());
    expect(seen.rows[0]!.verifyProviderId).toBeUndefined();
    expect(seen.rows[0]!.verifyModel).toBeUndefined();

    act(() => verify.click());
    expect(seen.rows[0]!.verifyFindings).toBe(false);
    expect(host.querySelector('[data-testid="slack-reviewer-verify-model-r1"]')).toBeNull();
  });

  it("leaves out the finding kinds picked, in a stable order", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    expect(q('[data-testid="slack-reviewer-min-confidence-r1"]')).toBeTruthy();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-skip-style-r1"]').click());
    expect(seen.rows[0]!.skipCategories).toEqual(["style"]);
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-skip-tests-r1"]').click());
    expect(seen.rows[0]!.skipCategories).toEqual(["tests", "style"]);
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-skip-style-r1"]').click());
    expect(seen.rows[0]!.skipCategories).toEqual(["tests"]);
  });

  it("shows each reviewer's accuracy over the last 30 days", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [run],
      stats: {
        r1: {
          days: 30,
          since: "2026-10-23",
          reviews: 6,
          failed: 0,
          answers: 0,
          posted: { major: 5, minor: 5 },
          postedTotal: 10,
          dismissed: { "false-positive": 3, "by-design": 1, "wont-fix": 0 },
          falsePositives: { major: 1, minor: 2 },
          precision: { major: 0.8, minor: 0.6 },
          precisionAll: 0.7,
          resolved: 4,
          resolveRate: 0.4,
          verified: 3,
          rejected: 1,
          downgraded: 0,
          votes: { up: 2, down: 0 },
          tokens: { input: 1, output: 1, cached: 0 },
          usd: 1.2,
          usdPerWeek: 0.28,
        },
      },
    });
    mount([reviewer()]);
    await flush();
    const text = q('[data-testid="slack-reviewer-accuracy-r1"]').textContent;
    expect(text).toContain("Reviews6");
    expect(text).toContain("Findings posted103 double-checked (1 dropped");
    expect(text).toContain("Resolve rate40%");
    expect(text).toContain("Spend$0.28per week");
    expect(text).toContain("major5180%");
    expect(text).toContain("minor5260%");
    expect(text).toContain("3 false positive, 1 by design, 0 won't fix");
  });

  it("breaks accuracy down by category and confidence, with a hint for a noisy category", async () => {
    const row = (posted: number, fp: number, resolved: number, up = 0, down = 0) => ({
      posted,
      dismissed: { "false-positive": fp, "by-design": 0, "wont-fix": 0 },
      resolved,
      up,
      down,
      precision: 1 - fp / posted,
      fixRate: resolved / posted,
    });
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [run],
      stats: {
        r1: {
          days: 30,
          since: "2026-10-23",
          reviews: 6,
          failed: 0,
          answers: 0,
          posted: { major: 4, minor: 12 },
          postedTotal: 16,
          dismissed: { "false-positive": 6, "by-design": 0, "wont-fix": 0 },
          falsePositives: { minor: 6 },
          precision: { major: 1, minor: 0.5 },
          resolved: 2,
          verified: 0,
          rejected: 0,
          downgraded: 0,
          votes: { up: 0, down: 0 },
          byCategory: { bug: row(4, 0, 2, 1), style: row(12, 6, 0, 0, 2) },
          byConfidence: { high: row(4, 0, 2, 1), medium: row(12, 6, 0, 0, 2) },
          findingVotes: { up: 1, down: 2, bySeverity: { major: { up: 1, down: 0 } } },
          tokens: { input: 1, output: 1, cached: 0 },
        },
      },
    });
    mount([reviewer()]);
    await flush();
    const category = q('[data-testid="slack-reviewer-accuracy-r1-category"]').textContent;
    expect(category).toContain("bug4"); // posted
    expect(category).toContain("2 (50%)"); // fixed
    expect(category).toContain("style12650%");
    expect(q('[data-testid="slack-reviewer-accuracy-r1-confidence"]').textContent).toContain(
      "medium12650%",
    );
    const text = q('[data-testid="slack-reviewer-accuracy-r1"]').textContent;
    expect(text).toContain("Per-finding votes in threads");
    const hints = [...document.querySelectorAll('[data-testid="slack-reviewer-accuracy-r1-hint"]')];
    expect(hints.map((node) => node.textContent)).toEqual([
      'style findings: 50% precision over 12 posted. Consider adding "style" to Skip categories.',
      "Medium-confidence findings: 50% precision over 12 posted. Consider Minimum confidence: high.",
    ]);
  });

  it("lists remembered fixes apart from dismissals, and forgets them", async () => {
    apiMock.slackReviewerNotes.mockResolvedValue({
      "github.com/acme/api": [],
      fixes: {
        "github.com/acme/api": [
          {
            path: "src/a.ts",
            severity: "major",
            category: "bug",
            body: "Retries 401s with no backoff.",
            pr: "acme/api#7",
            at: "2026-11-21T10:00:00.000Z",
          },
        ],
      },
    });
    apiMock.slackReviewerForgetNotes.mockResolvedValue({ removed: 1 });
    mount([reviewer()]);
    await flush();
    const details = q<HTMLDetailsElement>('[data-testid="slack-reviewer-fixes-r1"]');
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    await flush();
    expect(details.textContent).toContain("Remembered fixes · 1");
    expect(details.textContent).toContain("fixed · acme/api#7 · major · bug");
    expect(details.textContent).toContain("Retries 401s with no backoff.");
    const forget = [...details.querySelectorAll("button")].find(
      (node) => node.textContent === "Forget",
    )!;
    await act(async () => forget.click());
    await flush();
    expect(apiMock.slackReviewerForgetNotes).toHaveBeenCalledWith("r1", {
      repo: "github.com/acme/api",
      index: 0,
      fixes: true,
    });
  });

  it("says a reviewer with no usable model needs one, and doesn't show it as on", async () => {
    mount([reviewer({ enabled: true })], undefined, { providers: [] });
    await flush();
    const card = q('[data-testid="slack-reviewer-r1"]');
    expect(card.textContent).toContain("No model");
    const state = q('[data-testid="slack-reviewer-state-r1"]');
    expect(state.textContent).toBe("Needs a model");
    expect(state.classList.contains("warn")).toBe(true);
    expect(card.textContent).not.toContain("Watching");
    const toggle = q<HTMLButtonElement>('[data-testid="slack-reviewer-enabled-r1"]');
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.disabled).toBe(true);
    expect(card.querySelector(".provider-dot.on")).toBeNull();
  });

  it("shows a missing channel as a warning with the switch off", async () => {
    const { seen } = mount([reviewer({ channelId: "", enabled: true })]);
    await flush();
    const state = q('[data-testid="slack-reviewer-state-r1"]');
    expect(state.textContent).toBe("Needs a channel");
    expect(state.classList.contains("warn")).toBe(true);
    expect(q('[data-testid="slack-reviewer-enabled-r1"]').getAttribute("aria-checked")).toBe(
      "false",
    );
    // The saved value is untouched, so it watches once a channel is picked.
    expect(seen.rows[0]!.enabled).toBe(true);
    act(() => setValue(q('[data-testid="slack-reviewer-channel-r1"]'), "C9"));
    expect(q('[data-testid="slack-reviewer-state-r1"]').textContent).toBe("Watching");
    expect(q('[data-testid="slack-reviewer-enabled-r1"]').getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  describe("with a fixed clock", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
      vi.setSystemTime(new Date("2026-11-21T10:09:00.000Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("shows relative times with the full date as a tooltip", async () => {
      apiMock.slackReviewerRuns.mockResolvedValue({
        runs: [run],
        active: [
          {
            reviewerId: "r1",
            pr: "acme/api#9",
            url: "https://github.com/acme/api/pull/9",
            kind: "review",
            status: "running",
            since: "2026-11-21T10:05:00.000Z",
          },
        ],
        threads: [
          {
            reviewerId: "r1",
            pr: "acme/api#7",
            url: "https://github.com/acme/api/pull/7",
            channelId: "C1",
            threadTs: "101.0",
            at: "2026-11-21T09:00:00.000Z",
          },
        ],
      });
      mount([reviewer()]);
      await flush();
      expect(q('[data-testid="slack-reviewer-active"]').textContent).toContain("started 4m ago");
      expect(q('[data-testid="slack-reviewer-threads"]').textContent).toContain(
        "last review 1h ago",
      );
      const runs = q('[data-testid="slack-reviewer-runs"]');
      const time = runs.querySelector<HTMLTimeElement>("time")!;
      expect(time.textContent).toBe("9m ago");
      expect(time.dateTime).toBe(run.at);
      expect(time.title).toBe(new Date(run.at).toLocaleString());
      // Outcome, PR and result on the first line; model, usage, cost and time on the second.
      expect(runs.querySelector(".slack-reviewer-run-primary")!.textContent).toContain(
        "API reviews · 2 comments",
      );
      const secondary = runs.querySelector(".slack-reviewer-run-secondary")!.textContent;
      expect(secondary).toContain("claude-opus-5-5");
      expect(secondary).toContain("~$0.0064");
      expect(secondary).toContain("9m ago");
      const link = runs.querySelector("a")!;
      expect(link.className).toBe("slack-reviewer-pr-link");
    });

    it("polls fast while a review is in progress, slowly otherwise, and stops on unmount", async () => {
      const activeRow = {
        reviewerId: "r1",
        pr: "acme/api#9",
        url: "https://github.com/acme/api/pull/9",
        kind: "review",
        status: "running",
        since: "2026-11-21T10:05:00.000Z",
      };
      apiMock.slackReviewerRuns.mockResolvedValue({ runs: [run], active: [activeRow] });
      mount([reviewer()]);
      await flush();
      expect(apiMock.slackReviewerRuns).toHaveBeenCalledTimes(1);

      act(() => void vi.advanceTimersByTime(5_000));
      await flush();
      expect(apiMock.slackReviewerRuns).toHaveBeenCalledTimes(2);

      // The review finished: back to the slow interval.
      apiMock.slackReviewerRuns.mockResolvedValue({ runs: [run], active: [] });
      act(() => void vi.advanceTimersByTime(5_000));
      await flush();
      expect(apiMock.slackReviewerRuns).toHaveBeenCalledTimes(3);
      act(() => void vi.advanceTimersByTime(25_000));
      await flush();
      expect(apiMock.slackReviewerRuns).toHaveBeenCalledTimes(3);
      act(() => void vi.advanceTimersByTime(5_000));
      await flush();
      expect(apiMock.slackReviewerRuns).toHaveBeenCalledTimes(4);

      act(() => root.unmount());
      act(() => void vi.advanceTimersByTime(60_000));
      expect(apiMock.slackReviewerRuns).toHaveBeenCalledTimes(4);
      // afterEach unmounts again; give it a fresh root.
      root = createRoot(host);
    });
  });
});

describe("opt-outs, scoping, path prompts and REVIEW.md proposals", () => {
  it("edits base branches, skip labels, who can ask and path prompts", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    const commit = (testId: string, value: string) => {
      const el = q<HTMLTextAreaElement>(`[data-testid="${testId}"]`);
      act(() => setValue(el, value));
      act(() => el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    };
    commit("slack-reviewer-base-branches-r1", "main\nrelease/*");
    commit("slack-reviewer-skip-labels-r1", "wip");
    commit("slack-reviewer-requesters-r1", "u0123abcd\n<@U0456EFGH>\nnope");
    expect(seen.rows[0]).toMatchObject({
      baseBranches: ["main", "release/*"],
      skipLabels: ["wip"],
      allowedRequesters: ["U0123ABCD", "U0456EFGH"],
    });

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-path-prompt-add-r1"]').click());
    commit("slack-reviewer-path-glob-0", "migrations/**");
    // Not saved until both the glob and the text are filled.
    expect(seen.rows[0]!.pathPrompts).toEqual([]);
    commit("slack-reviewer-path-prompt-0", "Check locks.");
    expect(seen.rows[0]!.pathPrompts).toEqual([{ glob: "migrations/**", prompt: "Check locks." }]);
    expect(q('[data-testid="slack-reviewer-path-prompts-r1"]').textContent).toContain("tokens");

    // Path rules: a floor and the double-check save straight away.
    const floor = q<HTMLSelectElement>('[data-testid="slack-reviewer-path-floor-0"]');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(
        floor,
        "nit",
      );
      floor.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => q<HTMLInputElement>('[data-testid="slack-reviewer-path-verify-0"]').click());
    expect(seen.rows[0]!.pathPrompts).toEqual([
      { glob: "migrations/**", prompt: "Check locks.", minSeverity: "nit", verify: true },
    ]);
  });

  it("edits repo overrides, model routes and request model aliases", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    const commit = (testId: string, value: string) => {
      const el = q<HTMLInputElement>(`[data-testid="${testId}"]`);
      act(() => setValue(el, value));
      act(() => el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    };
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-override-add-r1"]').click());
    commit("slack-reviewer-override-model-0", "big-model");
    // No repos yet: nothing saved.
    expect(seen.rows[0]!.repoOverrides).toEqual([]);
    commit("slack-reviewer-override-repos-0", "acme/web, acme/web-*");
    commit("slack-reviewer-override-prompt-0", "Web rules.");
    expect(seen.rows[0]!.repoOverrides).toEqual([
      { repos: ["acme/web", "acme/web-*"], prompt: "Web rules.", model: "big-model" },
    ]);

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-route-add-r1"]').click());
    commit("slack-reviewer-route-maxDiffLines-0", "40");
    commit("slack-reviewer-route-model-0", "cheap-model");
    expect(seen.rows[0]!.modelRoutes).toEqual([
      { when: { maxDiffLines: 40 }, model: "cheap-model" },
    ]);

    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-alias-add-r1"]').click());
    commit("slack-reviewer-alias-0", "Opus");
    commit("slack-reviewer-alias-model-0", "claude-opus");
    expect(seen.rows[0]!.requestModels).toEqual({ opus: { model: "claude-opus" } });
  });

  it("picks people to exclude from the Slack member list", async () => {
    const { seen } = mount([reviewer()]);
    await flush();
    const input = q<HTMLInputElement>('[data-testid="slack-reviewer-excluded-r1-input"]');
    act(() => input.focus());
    act(() => input.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
    act(() => setValue(input, "smith"));
    expect(
      document.querySelector('[data-testid="slack-reviewer-excluded-r1-option-U0456EFGH"]'),
    ).toBeNull();
    act(() =>
      q<HTMLElement>('[data-testid="slack-reviewer-excluded-r1-option-U0123ABCD"]').click(),
    );
    expect(seen.rows[0]!.excludedUsers).toEqual(["U0123ABCD"]);
    act(() => setValue(input, "bot"));
    act(() =>
      q<HTMLElement>('[data-testid="slack-reviewer-excluded-r1-option-U0789IJKL"]').click(),
    );
    expect(seen.rows[0]!.excludedUsers).toEqual(["U0123ABCD", "U0789IJKL"]);
    expect(q('[data-testid="slack-reviewer-excluded-r1-chip-U0123ABCD"]').textContent).toContain(
      "alice",
    );
    act(() =>
      q<HTMLButtonElement>(
        '[data-testid="slack-reviewer-excluded-r1-chip-U0123ABCD"] button',
      ).click(),
    );
    expect(seen.rows[0]!.excludedUsers).toEqual(["U0789IJKL"]);
  });

  it("proposes remembered dismissals as REVIEW.md on every forge, Azure DevOps included", async () => {
    apiMock.slackReviewerNotes.mockResolvedValue({
      "github.com/acme/api": [
        {
          path: "src/a.ts",
          severity: "minor",
          body: "B is wrong",
          reason: "false-positive",
          pr: "acme/api#7",
          at: "2026-11-21T10:00:00.000Z",
        },
      ],
      "bitbucket.org/acme/mobile": [
        {
          path: "src/b.ts",
          severity: "nit",
          body: "Rename",
          reason: "wont-fix",
          pr: "acme/mobile#2",
          at: "2026-11-21T10:00:00.000Z",
        },
      ],
      "dev.azure.com/acme/web/api": [
        {
          path: "src/c.ts",
          severity: "nit",
          body: "Rename",
          reason: "wont-fix",
          pr: "acme/web#3",
          at: "2026-11-21T10:00:00.000Z",
        },
      ],
    });
    apiMock.slackReviewerProposeNotes.mockResolvedValue({
      url: "https://github.com/acme/api/pull/12",
      number: 12,
      branch: "locus/review-conventions-2026-11-22",
      notes: 1,
    });
    const forges = [
      {
        id: "gh",
        kind: "github",
        name: "GitHub",
        token: "••••",
        apiBaseUrl: "https://api.github.com",
      },
      {
        id: "bb",
        kind: "bitbucket",
        name: "Bitbucket",
        token: "••••",
        apiBaseUrl: "https://api.bitbucket.org/2.0",
      },
      {
        id: "ado",
        kind: "azuredevops",
        name: "Azure DevOps",
        token: "••••",
        apiBaseUrl: "https://dev.azure.com/acme",
      },
    ] as GitForgeAccount[];
    mount([reviewer()], undefined, { forges });
    await flush();
    const details = q<HTMLDetailsElement>('[data-testid="slack-reviewer-notes-r1"]');
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    await flush();
    const bb = q<HTMLButtonElement>(
      '[data-testid="slack-reviewer-notes-propose-bitbucket.org/acme/mobile"]',
    );
    expect(bb.disabled).toBe(false);
    const ado = q<HTMLButtonElement>(
      '[data-testid="slack-reviewer-notes-propose-dev.azure.com/acme/web/api"]',
    );
    expect(ado.disabled).toBe(false);
    const gh = q<HTMLButtonElement>(
      '[data-testid="slack-reviewer-notes-propose-github.com/acme/api"]',
    );
    expect(gh.disabled).toBe(false);
    await act(async () => gh.click());
    await flush();
    expect(apiMock.slackReviewerProposeNotes).toHaveBeenCalledWith("r1", "github.com/acme/api");
    const done = q('[data-testid="slack-reviewer-notes-proposed-github.com/acme/api"]');
    expect(done.querySelector("a")!.getAttribute("href")).toBe(
      "https://github.com/acme/api/pull/12",
    );
    expect(done.textContent).toContain("Forget all");
  });
});

describe("reviewer card insights and tabs", () => {
  const stats = {
    days: 30,
    since: "2026-10-23",
    reviews: 12,
    failed: 1,
    answers: 0,
    posted: { blocker: 1, major: 4, nit: 2 },
    postedTotal: 7,
    dismissed: { "false-positive": 1, "by-design": 0, "wont-fix": 0 },
    falsePositives: { major: 1 },
    precision: {},
    precisionAll: 0.857,
    resolved: 3,
    resolveRate: 0.43,
    verified: 0,
    rejected: 0,
    downgraded: 0,
    votes: { up: 5, down: 1 },
    byCategory: {},
    byConfidence: {},
    findingVotes: { up: 0, down: 0, bySeverity: {} },
    tokens: { input: 0, output: 0, cached: 0 },
    usd: 9,
    usdPerWeek: 2.1,
  };

  it("shows the last result, polling, stat tiles, severities and today's spend on the card", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [run],
      stats: { r1: stats },
      today: { r1: { reviews: 2, failed: 0, usd: 0.4 } },
      polling: { r1: { events: false, channelMs: 20_000 } },
    });
    apiMock.budgets.mockResolvedValue({
      status: { day: "2026-11-21", spentUsd: 4.2, spentTokens: 0, capUsd: 5 },
    });
    mount([reviewer({ enabled: true })]);
    await flush();
    const live = q('[data-testid="slack-reviewer-live-r1"]');
    expect(live.textContent).toContain("Commented");
    expect(live.textContent).toContain("acme/api#7");
    expect(live.textContent).toContain("2 comments");
    expect(q('[data-testid="slack-reviewer-listen-r1"]').textContent).toBe("Polling every 20s");
    const tiles = q('[data-testid="slack-reviewer-tiles-r1"]');
    expect(
      tiles.querySelector('[data-testid="slack-reviewer-tile-reviews"]')!.textContent,
    ).toContain("1 failed");
    expect(
      tiles.querySelector('[data-testid="slack-reviewer-tile-precision"]')!.textContent,
    ).toContain("86%");
    expect(tiles.querySelector('[data-testid="slack-reviewer-tile-fixed"]')!.textContent).toContain(
      "43%",
    );
    expect(tiles.querySelector('[data-testid="slack-reviewer-tile-spend"]')!.textContent).toContain(
      "$2.10",
    );
    expect(tiles.querySelector('[data-testid="slack-reviewer-tile-votes"]')!.textContent).toContain(
      "👍 5",
    );
    expect(q('[data-testid="slack-reviewer-severity-r1"]').textContent).toContain("1 blocker");
    const gauge = q('[data-testid="slack-reviewer-budget-r1"]');
    expect(gauge.dataset.level).toBe("warn");
    expect(gauge.textContent).toContain("This reviewer ~$0.40");
    expect(gauge.textContent).toContain("$4.20 of $5.00");
  });

  it("shows what is reviewing now instead of the last result", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [run],
      active: [
        {
          reviewerId: "r1",
          kind: "review",
          status: "running",
          pr: "acme/api#9",
          url: "https://github.com/acme/api/pull/9",
          since: new Date().toISOString(),
        },
      ],
    });
    mount([reviewer({ enabled: true })]);
    await flush();
    const live = q('[data-testid="slack-reviewer-live-r1"]');
    expect(live.textContent).toContain("Reviewing");
    expect(live.textContent).toContain("acme/api#9");
    expect(live.textContent).not.toContain("acme/api#7");
  });

  it("opens a set-up reviewer on Overview with its recent runs, and switches tabs", async () => {
    mount([reviewer({ enabled: true })]);
    await flush();
    const panel = (id: string) => q<HTMLElement>(`[data-testid="slack-reviewer-panel-${id}-r1"]`);
    expect(panel("overview").hidden).toBe(false);
    expect(panel("setup").hidden).toBe(true);
    expect(q('[data-testid="slack-reviewer-recent-r1"]').textContent).toContain("acme/api#7");
    // Settings stay mounted in hidden tabs, and the tab buttons switch them.
    expect(panel("setup").querySelector('[data-testid="slack-reviewer-prompt-r1"]')).not.toBeNull();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-tab-advanced-r1"]').click());
    expect(panel("advanced").hidden).toBe(false);
    expect(panel("overview").hidden).toBe(true);
    expect(q('[data-testid="slack-reviewer-tab-advanced-r1"]').getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("opens an incomplete reviewer on Setup and jumps to the missing field", async () => {
    mount([reviewer({ channelId: "", enabled: true }), reviewer({ id: "r2", name: "Web" })]);
    await flush();
    act(() =>
      [...host.querySelectorAll<HTMLButtonElement>("nav button")]
        .find((button) => button.textContent === "Reviewers")!
        .click(),
    );
    // r1 starts expanded on Setup because it has no channel.
    expect(q<HTMLElement>('[data-testid="slack-reviewer-panel-setup-r1"]').hidden).toBe(false);
    // Collapse it, then use the warning to come back to the channel field.
    act(() =>
      q<HTMLButtonElement>('[data-testid="slack-reviewer-r1"] .provider-card-chevron').click(),
    );
    expect(host.querySelector('[data-testid="slack-reviewer-panel-setup-r1"]')).toBeNull();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-state-r1"]').click());
    await flush();
    expect(q<HTMLElement>('[data-testid="slack-reviewer-panel-setup-r1"]').hidden).toBe(false);
    expect(document.activeElement).toBe(q('[data-testid="slack-reviewer-channel-r1"]'));
  });

  it("sums reviewers above the cards and links the ones that need attention", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [{ ...run, reviewerId: "r2", outcome: "failed" }],
      stats: { r1: stats },
    });
    mount([reviewer({ enabled: true }), reviewer({ id: "r2", name: "Web", enabled: true })]);
    await flush();
    const summary = q('[data-testid="slack-reviewers-summary"]');
    expect(summary.textContent).toContain("2 of 2");
    expect(summary.textContent).toContain("12");
    const chip = q<HTMLButtonElement>('[data-testid="slack-reviewers-attention"] button');
    expect(chip.textContent).toBe("Web last review failed");
    act(() => chip.click());
    expect(q('[data-testid="slack-reviewer-r2"]').classList.contains("open")).toBe(true);
  });

  it("hides the summary with one reviewer", async () => {
    mount([reviewer({ enabled: true })]);
    await flush();
    expect(host.querySelector('[data-testid="slack-reviewers-summary"]')).toBeNull();
  });

  it("starts a new reviewer from a preset in the empty state", async () => {
    const onAdd = vi.fn();
    act(() =>
      root.render(
        <SlackReviewerSettings
          reviewers={[]}
          providers={[anthropic]}
          integrations={[slackAccount]}
          skills={[]}
          expanded={null}
          onToggleExpand={() => {}}
          onAdd={onAdd}
          onPatch={() => {}}
          onRemove={() => {}}
          onPersist={async () => true}
          onOpenIntegrations={() => {}}
        />,
      ),
    );
    await flush();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-start-low-noise"]').click());
    expect(onAdd).toHaveBeenCalledWith("low-noise");
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-add"]').click());
    expect(onAdd).toHaveBeenLastCalledWith();
  });
});
