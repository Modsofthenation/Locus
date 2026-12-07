import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseSlackReviewer,
  type AiProvider,
  type IntegrationAccount,
  type SlackReviewer,
  type SlackReviewerSettingsChange,
} from "@locus/shared";

const apiMock = vi.hoisted(() => ({
  slackStatus: vi.fn(),
  slackConversations: vi.fn(),
  slackUsers: vi.fn(),
  slackReviewerRuns: vi.fn(),
  slackReviewerLogs: vi.fn(async () => ({ entries: [], lastSeq: 0 })),
  slackReviewerHealth: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));

import { SlackReviewerSettings } from "./SlackReviewerSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const anthropic = {
  id: "anthropic",
  name: "Anthropic",
  kind: "anthropic",
  baseUrl: "https://api.anthropic.com",
  apiKey: "••••••••",
  models: ["m1"],
  defaultModel: "m1",
  enabled: true,
  extraHeaders: {},
} as unknown as AiProvider;

const slackAccount = {
  id: "slack",
  kind: "slack",
  name: "Slack",
  enabled: true,
} as IntegrationAccount;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  apiMock.slackStatus.mockResolvedValue({ connected: false, socket: "down" });
  apiMock.slackConversations.mockResolvedValue([]);
  apiMock.slackUsers.mockResolvedValue([]);
  apiMock.slackReviewerRuns.mockResolvedValue({ runs: [] });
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

function q<T extends Element = HTMLElement>(selector: string): T {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

function mount(initial: SlackReviewer[]) {
  const seen: { rows: SlackReviewer[] } = { rows: initial };
  function Harness() {
    const [rows, setRows] = useState(initial);
    seen.rows = rows;
    return (
      <SlackReviewerSettings
        reviewers={rows}
        providers={[anthropic]}
        integrations={[slackAccount]}
        skills={[]}
        expanded={initial[0]?.id ?? null}
        onToggleExpand={() => undefined}
        onAdd={() => undefined}
        onPatch={(i, patch) =>
          setRows((list) =>
            list.map((row, j) =>
              j !== i ? row : typeof patch === "function" ? patch(row) : { ...row, ...patch },
            ),
          )
        }
        onRemove={() => undefined}
        onPersist={async () => true}
        onOpenIntegrations={() => undefined}
      />
    );
  }
  act(() => root.render(<Harness />));
  return seen;
}

const reviewer = (over: Record<string, unknown> = {}) =>
  parseSlackReviewer({
    id: "r1",
    name: "API reviews",
    channelId: "C1",
    providerId: "anthropic",
    model: "m1",
    slackCommands: "requesters",
    ...over,
  })!;

const change = (over: Partial<SlackReviewerSettingsChange> = {}): SlackReviewerSettingsChange => ({
  id: "c1",
  at: new Date(Date.now() - 60_000).toISOString(),
  command: "quieter",
  userId: "UALICE001",
  userName: "alice",
  text: "quieter",
  channelId: "C1",
  ts: "101.0",
  before: { minSeverity: "minor", maxComments: 8 },
  after: { minSeverity: "major", maxComments: 5 },
  ...over,
});

describe("settings from Slack", () => {
  it("shows a pause with Resume on the card, and Resume clears it", async () => {
    const until = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const seen = mount([reviewer({ pausedUntil: until })]);
    await flush();
    expect(q('[data-testid="slack-reviewer-paused-r1"]').textContent).toContain("Paused until");
    expect(host.querySelector('[data-testid="slack-reviewer-state-r1"]')).toBeNull();
    act(() => q<HTMLButtonElement>('[data-testid="slack-reviewer-resume-r1"]').click());
    expect("pausedUntil" in seen.rows[0]!).toBe(false);
    expect(q('[data-testid="slack-reviewer-state-r1"]').textContent).toBe("Watching");
  });

  it("doesn't show an expired pause", async () => {
    mount([reviewer({ pausedUntil: new Date(Date.now() - 60_000).toISOString() })]);
    await flush();
    expect(host.querySelector('[data-testid="slack-reviewer-paused-r1"]')).toBeNull();
  });

  it("offers who can change settings from Slack in Triggers and filters", async () => {
    mount([reviewer()]);
    await flush();
    const field = q('[data-testid="slack-reviewer-slack-commands-r1"]');
    expect(field.textContent).toContain("People who can ask for a review");
  });

  it("lists changes made from Slack and copies new ones into the draft", async () => {
    apiMock.slackReviewerRuns.mockResolvedValue({ runs: [], slackChanges: { r1: [change()] } });
    const seen = mount([reviewer({ minSeverity: "major", maxComments: 5 })]);
    await flush();
    const list = q('[data-testid="slack-reviewer-slack-changes-r1"]');
    expect(list.textContent).toContain("quieter · alice");
    expect(list.textContent).toContain("Severity floor: minor and up → major and up");
    // The first list is what the draft was loaded with: nothing is applied.
    expect(seen.rows[0]).toMatchObject({ minSeverity: "major", maxComments: 5 });

    // Undone from Slack, then a pause: both reach the draft, oldest first.
    const until = new Date(Date.now() + 60 * 60_000).toISOString();
    apiMock.slackReviewerRuns.mockResolvedValue({
      runs: [],
      slackChanges: {
        r1: [
          change({
            id: "c2",
            command: "pause",
            at: new Date().toISOString(),
            before: { pausedUntil: null },
            after: { pausedUntil: until },
          }),
          change({ undoneAt: new Date(Date.now() - 1_000).toISOString(), undoneBy: "UBOB00001" }),
        ],
      },
    });
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Refresh")
        ?.click();
    });
    await flush();
    expect(seen.rows[0]).toMatchObject({
      minSeverity: "minor",
      maxComments: 8,
      pausedUntil: until,
    });
    expect(q('[data-testid="slack-reviewer-slack-changes-r1"]').querySelector("del")).toBeTruthy();
  });
});
