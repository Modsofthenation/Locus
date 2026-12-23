import { describe, expect, it } from "vitest";
import { emptyBrain, type BrainDocument, type BrainMemory, type BrainNode } from "@locus/shared";
import { brainGroups, brainReviewLists, searchBrainRows } from "./brainKnowledge";
import { layoutBrainMap } from "./brainMap";

const API = "https://github.com/acme/api.git";
const WEB = "https://github.com/acme/web.git";

function memory(id: string, claim: string, more: Partial<BrainMemory> = {}): BrainMemory {
  return {
    id,
    claim,
    kind: "note",
    source: "user_stated",
    ambient: true,
    evidenceCount: 1,
    contradictionCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    ...more,
  };
}

function node(id: string, type: BrainNode["type"], name: string, repo = API): BrainNode {
  return {
    id,
    type,
    name,
    repo,
    createdBy: "indexer:build",
    updatedBy: "indexer:build",
    createdAt: "",
    updatedAt: "",
  };
}

function edge(type: "OWNS" | "USES", from: string, to: string): BrainDocument["edges"][number] {
  return { id: `${type}:${from}>${to}`, type, from, to, createdBy: "indexer", createdAt: "" };
}

function sample(): BrainDocument {
  return {
    ...emptyBrain(),
    repos: [
      { url: API, path: "/src/api", indexedAt: "" },
      { url: WEB, path: "/src/web", indexedAt: "" },
    ],
    nodes: [
      node("a", "Service", "api"),
      node("s", "Service", "shared"),
      node("r1", "APIEndpoint", "GET /items/:id"),
      node("r2", "APIEndpoint", "POST /items"),
      node("w", "Service", "web", WEB),
    ],
    edges: [edge("USES", "a", "s"), edge("OWNS", "a", "r1"), edge("OWNS", "a", "r2")],
    memories: [
      memory("m1", "Write in plain words"),
      memory("m2", "Never bill from the worker", { repo: API }),
      memory("m3", "Always bill from the worker", { repo: API, conflictsWith: "m2" }),
      memory("m4", "Cache items for a minute", { repo: API, status: "pending" }),
      memory("m5", "Web uses Vite", { repo: WEB, staleFiles: ["vite.config.ts"] }),
      memory("m6", "Items expire weekly", { repo: API, contradictionCount: 1 }),
    ],
  };
}

describe("brain knowledge", () => {
  it("groups by repo, with rules for every repo first and unreviewed ones left out", () => {
    const groups = brainGroups(sample(), null);
    expect(groups.map((row) => row.label)).toEqual(["Every repo", "api", "web"]);
    expect(groups[1]!.memories.map((row) => row.id)).toEqual(["m2", "m3", "m6"]);
    expect(groups[1]!.routes).toEqual([
      { prefix: "/items", routes: [expect.anything(), expect.anything()] },
    ]);
    const web = brainGroups(sample(), sample().repos[1]!);
    expect(web.map((row) => row.label)).toEqual(["Every repo", "web"]);
  });

  it("searches everything a person might want back, best matches first", () => {
    const ids = (query: string) => searchBrainRows(sample(), query, null).map((hit) => hit.row.id);
    expect(ids("items")).toEqual(["r1", "r2", "m4", "m6"]);
    expect(ids("BILL never")).toEqual(["m2"]);
    expect(ids("nothing like this")).toEqual([]);
    expect(ids("  ")).toEqual([]);
  });

  it("sorts what needs a decision", () => {
    const doc = sample();
    doc.corrections = [
      {
        id: "f1",
        nodeId: "a",
        reason: "renamed",
        status: "open",
        createdAt: "",
        actor: "session:1",
      },
    ] as BrainDocument["corrections"];
    const lists = brainReviewLists(doc, null);
    expect(lists.conflicts.map((row) => [row.older.id, row.newer.id])).toEqual([["m2", "m3"]]);
    expect(lists.learned.map((row) => row.id)).toEqual(["m4"]);
    expect(lists.flagged[0]!.node?.id).toBe("a");
    expect(lists.changed.map((row) => row.id)).toEqual(["m5"]);
    expect(lists.total).toBe(4);
    expect(brainReviewLists(doc, doc.repos[1]!).total).toBe(1);
  });
});

describe("brain map", () => {
  it("puts a package left of what it uses and counts its routes", () => {
    const doc = sample();
    const { cards, links } = layoutBrainMap(doc.nodes, doc.edges);
    const at = (id: string) => cards.find((card) => card.node.id === id)!;
    expect(cards).toHaveLength(3);
    expect(at("a").x).toBeLessThan(at("s").x);
    expect(at("a").routes).toBe(2);
    expect(links.map((row) => [row.from, row.to])).toEqual([["a", "s"]]);
  });

  it("draws only the direct links", () => {
    const nodes = ["a", "b", "c"].map((id) => node(id, "Service", id));
    const edges = [edge("USES", "a", "b"), edge("USES", "b", "c"), edge("USES", "a", "c")];
    expect(layoutBrainMap(nodes, edges).links.map((row) => row.from + row.to)).toEqual([
      "ab",
      "bc",
    ]);
  });

  it("copes with packages that use each other", () => {
    const nodes = [node("a", "Service", "a"), node("b", "Service", "b")];
    const { cards } = layoutBrainMap(nodes, [edge("USES", "a", "b"), edge("USES", "b", "a")]);
    expect(cards).toHaveLength(2);
    expect(layoutBrainMap([], []).cards).toEqual([]);
  });
});
