import { act, useReducer } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  brainAgentContext,
  emptyBrain,
  rememberObservation,
  type BrainDocument,
} from "@locus/shared";
import { BrainPane } from "./Brain";
import { BrainPickSuggestions } from "./BrainPickSuggestions";
import { BrainRepoList } from "./BrainRepoList";
import { api } from "@/lib/api";
import { BRAIN_VIEW_PREFS_KEY, rememberBrainInbox } from "@/lib/brainViewPrefs";
import { bindDialogHost } from "@/lib/dialog";
import { Store, initialState, reducer, type UiState } from "@/state/store";

vi.mock("@/lib/api", () => ({
  api: {
    brain: vi.fn(),
    brainRepos: vi.fn(),
    brainBuild: vi.fn(),
    brainRemember: vi.fn(),
    brainMemory: vi.fn(),
    brainNode: vi.fn(),
    brainCorrect: vi.fn(),
    brainRemoveRepo: vi.fn(),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const API = "https://github.com/acme/api.git";
const WEB = "https://github.com/acme/web.git";

function sample(): BrainDocument {
  let doc: BrainDocument = {
    ...emptyBrain(),
    repos: [
      { url: WEB, path: "/src/web", indexedAt: new Date().toISOString() },
      { url: API, path: "/src/api", indexedAt: new Date().toISOString() },
    ],
  };
  const at = doc.updatedAt;
  const made = { createdBy: "indexer:t", updatedBy: "indexer:t", createdAt: at, updatedAt: at };
  doc.nodes = [
    { id: "service:api", type: "Service", name: "api", repo: API, ...made },
    {
      id: "route",
      type: "APIEndpoint",
      name: "GET /items",
      repo: API,
      evidence: `${API}:src/app.ts:4`,
      ...made,
    },
    { id: "service:web", type: "Service", name: "web", repo: WEB, ...made },
  ];
  doc.edges = [
    { id: "o", type: "OWNS", from: "service:api", to: "route", createdBy: "i", createdAt: at },
  ];
  const add = (text: string, more: object = {}) => {
    // A fixed time keeps ids the same from one copy to the next.
    doc = rememberObservation(doc, { text, ...more }, "2026-01-01T00:00:00Z").doc;
  };
  add("Write in plain words");
  add("Never bill from the worker", { repo: API });
  add("Web uses Vite", { repo: WEB });
  add("Cache items for a minute", {
    repo: API,
    pending: true,
    source: "session",
    origin: "compare",
    sessionId: "winner",
  });
  return doc;
}

const idOf = (doc: BrainDocument, claim: string) =>
  doc.memories.find((row) => row.claim === claim)!.id;

let root: Root | undefined;
let host: HTMLDivElement;

async function render(ui: React.ReactNode, state: Partial<UiState> = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  function Wrap() {
    const [value, dispatch] = useReducer(reducer, {
      ...initialState,
      section: "brain" as const,
      ...state,
    });
    return <Store.Provider value={{ state: value, dispatch }}>{ui}</Store.Provider>;
  }
  await act(async () => root!.render(<Wrap />));
}

function button(label: string | RegExp, within: ParentNode = document): HTMLButtonElement {
  const found = [...within.querySelectorAll("button")].find((row) => {
    const text = row.textContent?.trim() ?? "";
    return typeof label === "string" ? text === label : label.test(text);
  });
  if (!found) throw new Error(`No button ${String(label)}`);
  return found;
}

const click = (label: string | RegExp, within?: ParentNode) =>
  act(async () => button(label, within).click());

async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = Object.getPrototypeOf(field) as object;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  const doc = sample();
  vi.mocked(api.brain).mockResolvedValue(doc);
  vi.mocked(api.brainRepos).mockResolvedValue({
    repos: [
      { ...doc.repos[0]!, key: WEB, state: "current" },
      { ...doc.repos[1]!, key: API, state: "changed" },
    ],
  });
  for (const call of [
    api.brainBuild,
    api.brainRemember,
    api.brainMemory,
    api.brainNode,
    api.brainCorrect,
    api.brainRemoveRepo,
  ])
    vi.mocked(call).mockReset().mockResolvedValue(doc);
});

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  bindDialogHost(null);
  localStorage.removeItem(BRAIN_VIEW_PREFS_KEY);
});

describe("BrainPane", () => {
  it("offers to index a folder or a linked repo when there is nothing yet", async () => {
    vi.mocked(api.brain).mockResolvedValue(emptyBrain());
    await render(<BrainPane />);
    expect(host.querySelector(".brain-empty")).toBeTruthy();
    expect(button(/Index a folder/)).toBeTruthy();
    expect(host.querySelector('[role="tablist"]')).toBeNull();
  });

  it("says so when the brain cannot be loaded", async () => {
    vi.mocked(api.brain).mockRejectedValue(new Error("offline"));
    await render(<BrainPane />);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("offline");
  });

  it("opens on Knowledge with the exact text agents get", async () => {
    await render(<BrainPane />);
    expect(button("Knowledge").getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector(".brain-exact")!.textContent).toBe(
      brainAgentContext(sample(), API).text,
    );
    expect(host.textContent).toContain("Agents working on api get this");
  });

  it("searches as you type and opens a result", async () => {
    await render(<BrainPane />);
    await type(host.querySelector<HTMLInputElement>('[aria-label="Search Brain"]')!, "items");
    expect(host.textContent).toContain("2 matches");
    await click(/^GET \/items/);
    const detail = host.querySelector('[data-testid="brain-node-detail"]')!;
    expect(detail.textContent).toContain("src/app.ts:4");
    await click("Mark as wrong", detail);
    expect(api.brainNode).toHaveBeenCalledWith("route", true);
  });

  it("edits, pins, and deletes only after asking", async () => {
    const doc = sample();
    vi.mocked(api.brain).mockResolvedValue(doc);
    const id = idOf(doc, "Never bill from the worker");
    await render(<BrainPane />);
    await click(/^Never bill from the worker/, host.querySelector(".brain-list")!);
    const detail = host.querySelector('[data-testid="brain-memory-detail"]')!;
    expect(detail.textContent).toContain("Sent to agents. You saved it.");
    expect(() => button("Save", detail)).toThrow();
    await type(detail.querySelector("textarea")!, "Never bill from a job");
    await click("Save", detail);
    expect(api.brainMemory).toHaveBeenLastCalledWith(id, "edit", {
      claim: "Never bill from a job",
    });
    await act(async () => detail.querySelector<HTMLInputElement>('[type="checkbox"]')!.click());
    expect(api.brainMemory).toHaveBeenLastCalledWith(id, "pin", undefined);
    const confirm = vi.fn().mockResolvedValue(false);
    bindDialogHost({ confirm, prompt: vi.fn(), alert: vi.fn() });
    await click("Delete", detail);
    expect(api.brainMemory).toHaveBeenCalledTimes(2);
    confirm.mockResolvedValue(true);
    await click("Delete", detail);
    expect(api.brainMemory).toHaveBeenLastCalledWith(id, "delete", undefined);
  });

  it("shows only the picked repo and saves new memories to it", async () => {
    localStorage.setItem(BRAIN_VIEW_PREFS_KEY, JSON.stringify({ view: "knowledge", repoKey: API }));
    await render(<BrainPane />);
    const list = host.querySelector(".brain-list")!;
    expect(list.textContent).toContain("Never bill from the worker");
    expect(list.textContent).toContain("Write in plain words");
    expect(list.textContent).not.toContain("Web uses Vite");
    await type(host.querySelector<HTMLInputElement>('[aria-label="New memory"]')!, "Use UTC");
    await click("Add");
    expect(api.brainRemember).toHaveBeenCalledWith("Use UTC", API);
  });

  it("falls back to every repo when the saved one is gone", async () => {
    localStorage.setItem(BRAIN_VIEW_PREFS_KEY, JSON.stringify({ repoKey: "/gone" }));
    await render(<BrainPane />);
    expect(host.querySelector(".brain-list")!.textContent).toContain("Web uses Vite");
    expect(JSON.parse(localStorage.getItem(BRAIN_VIEW_PREFS_KEY)!)).toMatchObject({
      repoKey: null,
    });
  });

  it("keeps, rewords, and discards from Review", async () => {
    const doc = sample();
    vi.mocked(api.brain).mockResolvedValue(doc);
    const id = idOf(doc, "Cache items for a minute");
    rememberBrainInbox();
    await render(<BrainPane />);
    const card = host.querySelector('[data-testid="brain-review-card"]')!;
    await click("Keep", card);
    expect(api.brainMemory).toHaveBeenLastCalledWith(id, "keep", undefined);
    await click("Discard", card);
    expect(api.brainMemory).toHaveBeenLastCalledWith(id, "delete", undefined);
    await click("Edit", card);
    await type(card.querySelector("textarea")!, "Cache items for an hour");
    await click("Save and keep", card);
    expect(api.brainMemory).toHaveBeenLastCalledWith(id, "edit", {
      claim: "Cache items for an hour",
    });
  });

  it("puts memories that disagree side by side", async () => {
    const doc = rememberObservation(sample(), {
      text: "Always bill from the worker",
      repo: API,
    }).doc;
    vi.mocked(api.brain).mockResolvedValue(doc);
    rememberBrainInbox();
    await render(<BrainPane />);
    const pair = host.querySelector(".brain-conflict")!;
    expect(pair.textContent).toMatch(/Never bill from the worker.*Always bill from the worker/);
    await click("Keep this one", pair);
    expect(api.brainMemory).toHaveBeenLastCalledWith(
      idOf(doc, "Never bill from the worker"),
      "prefer",
      undefined,
    );
  });

  it("drills from packages to routes on the map", async () => {
    await render(<BrainPane />);
    await click("Map");
    expect(host.querySelectorAll(".brain-map-card")).toHaveLength(2);
    await click(/^api/, host.querySelector(".brain-map")!);
    await click(/^GET \/items/, host.querySelector(".brain-map")!);
    expect(host.querySelector('[data-testid="brain-node-detail"]')!.textContent).toContain(
      "src/app.ts:4",
    );
    await click("All packages");
    expect(host.querySelectorAll(".brain-map-card")).toHaveLength(2);
  });

  it("does not take new memories while learning is paused", async () => {
    await render(<BrainPane />, {
      config: { brain: { ingestPaused: true } } as UiState["config"],
    });
    expect(host.textContent).toContain("Learning is paused");
    expect(host.querySelector<HTMLInputElement>('[aria-label="New memory"]')!.disabled).toBe(true);
  });
});

describe("BrainRepoList", () => {
  it("shows how fresh each repo is, and picking one scopes the pane", async () => {
    await render(
      <>
        <BrainRepoList />
        <BrainPane />
      </>,
    );
    const list = host.querySelector('[data-testid="brain-repo-list"]')!;
    expect(list.textContent).toMatch(/webIndexed just now.*apiRepo changed since/);
    await click(/^web/, list);
    expect(host.querySelector(".brain-list")!.textContent).not.toContain("Never bill");
    await act(async () => list.querySelector<HTMLButtonElement>(".btn.small")!.click());
    expect(api.brainBuild).toHaveBeenCalledWith({ repo: "/src/api" });
    expect(JSON.parse(localStorage.getItem(BRAIN_VIEW_PREFS_KEY)!)).toMatchObject({ repoKey: WEB });
  });
});

describe("BrainPickSuggestions", () => {
  it("suggests only what came from the attempt that was picked", async () => {
    const doc = sample();
    vi.mocked(api.brain).mockResolvedValue(doc);
    await render(<BrainPickSuggestions sessionId="winner" />);
    expect(host.textContent).toContain("Cache items for a minute");
    const kept = { ...doc, memories: [], updatedAt: "2027-01-01T00:00:00Z" };
    vi.mocked(api.brainMemory).mockResolvedValue(kept);
    vi.mocked(api.brain).mockResolvedValue(kept);
    await click("Keep");
    expect(host.textContent).toBe("");
    act(() => root!.unmount());
    host.remove();
    vi.mocked(api.brain).mockResolvedValue(doc);
    await render(<BrainPickSuggestions sessionId="loser" />);
    expect(host.textContent).toBe("");
  });
});
