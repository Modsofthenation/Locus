import { describe, expect, it } from "vitest";
import {
  applyBrainIndex,
  applyBrainMemoryAction,
  brainAgentContext,
  brainMemoryHistory,
  brainSummary,
  claimsConflict,
  claimsNearDuplicate,
  consolidateObservations,
  emptyBrain,
  extractBrainClaims,
  extractHttpRoutes,
  rememberObservation,
  repairBrainScopes,
  searchBrain,
  type BrainDocument,
} from "../index.js";

const WEB = "https://github.com/acme/web.git";
const API = "https://github.com/acme/api.git";

function remember(
  doc: BrainDocument,
  text: string,
  opts: Partial<Parameters<typeof rememberObservation>[1]> = {},
  at?: string,
): BrainDocument {
  const next = rememberObservation(doc, { text, ...opts }, at);
  if (!next.ok) throw new Error(next.output);
  return next.doc;
}

function index(doc: BrainDocument, repo: string, files: Array<{ path: string; text: string }>) {
  return applyBrainIndex(doc, {
    repo: { url: repo, path: `/src/${repo.split("/").pop()}`, indexedAt: "2026-01-01" },
    scope: repo,
    claims: extractBrainClaims(files, { repo, name: "app" }),
    actor: "indexer:build",
  }).doc;
}

describe("telling memories apart", () => {
  it("never merges a rule with its opposite", () => {
    expect(
      claimsNearDuplicate(
        "We never bill customers directly from the worker process",
        "We always bill customers directly from the worker process",
      ),
    ).toBe(false);
    expect(claimsNearDuplicate("Don't mock the database", "Mock the database")).toBe(false);
    expect(claimsNearDuplicate("Keep 3 retries on upload", "Keep 5 retries on upload")).toBe(false);
    expect(claimsNearDuplicate("Use pnpm", "Use pnpm, not npm, in every package")).toBe(false);
  });

  it("still merges the same rule in other words", () => {
    expect(
      claimsNearDuplicate("We never bill from the worker", "We never bill from the worker process"),
    ).toBe(true);
    expect(claimsNearDuplicate("Don't mock the database", "Do not mock the database.")).toBe(true);
  });

  it("spots a disagreement", () => {
    expect(claimsConflict("We never bill from the worker", "We always bill from the worker")).toBe(
      true,
    );
    expect(claimsConflict("Never log tokens", "Always run the tests")).toBe(false);
  });

  it("does not count one session repeating itself as evidence", () => {
    let doc = remember(emptyBrain(), "Tests run in parallel", { sessionId: "s1", source: "agent" });
    doc = remember(doc, "Tests run in parallel", { sessionId: "s1", source: "agent" });
    expect(doc.memories[0]!.evidenceCount).toBe(1);
    doc = remember(doc, "Tests run in parallel", { sessionId: "s2", source: "agent" });
    expect(doc.memories[0]!.evidenceCount).toBe(2);
  });
});

describe("what agents get", () => {
  it("leaves out other repos", () => {
    let doc = remember(emptyBrain(), "Web uses Vite", { repo: WEB });
    doc = remember(doc, "API uses Hono", { repo: API });
    doc = remember(doc, "Write in British English");
    // The SSH remote is the same repo.
    const { text, sent } = brainAgentContext(doc, "git@github.com:acme/web.git");
    expect(text).toContain("Web uses Vite");
    expect(text).toContain("British English");
    expect(text).not.toContain("Hono");
    expect(sent).toHaveLength(2);
  });

  it("puts pinned first, then the newest, and says what did not fit", () => {
    let doc = emptyBrain();
    for (let i = 0; i < 60; i += 1)
      doc = remember(doc, `Rule number ${i} is here`, {}, new Date(2026, 0, 1, 0, i).toISOString());
    const oldest = doc.memories[0]!.id;
    doc = applyBrainMemoryAction(doc, oldest, "pin").doc;
    const { sent, held, text } = brainAgentContext(doc);
    expect(sent[0]).toEqual({ id: oldest, reason: "Always sent" });
    expect(text).toContain("Rule number 59 ");
    expect(held.some((row) => row.reason.startsWith("No room left"))).toBe(true);
    expect(sent.length + held.length).toBe(60);
  });

  it("holds back unreviewed, wrong, and overruled memories, and search does too", () => {
    let doc = remember(emptyBrain(), "Deploys go through staging first");
    doc = remember(doc, "Queue jobs are idempotent", { pending: true, source: "session" });
    doc = remember(doc, "We never bill from the worker");
    doc = remember(doc, "We always bill from the worker");
    doc = applyBrainMemoryAction(doc, doc.memories[0]!.id, "wrong").doc;
    const { sent, held } = brainAgentContext(doc);
    expect(sent.map((row) => row.id)).toEqual([doc.memories[3]!.id]);
    expect(held.map((row) => row.reason).sort()).toEqual([
      "A newer memory says the opposite",
      "Marked as wrong",
      "Waiting for review",
    ]);
    expect(searchBrain(doc, "staging")).toEqual([]);
    expect(searchBrain(doc, "idempotent jobs")).toEqual([]);
    expect(brainSummary(doc)).toMatchObject({ inboxCount: 1, pendingCount: 1 });
  });
});

describe("reviewing", () => {
  it("does not learn a deleted memory again until someone says it on purpose", () => {
    let doc = consolidateObservations(
      emptyBrain(),
      [{ text: "Always squash merge pull requests", kind: "convention" }],
      { review: true, sessionId: "s1" },
    ).doc;
    expect(doc.memories[0]!.status).toBe("pending");
    doc = applyBrainMemoryAction(doc, doc.memories[0]!.id, "delete").doc;
    const again = consolidateObservations(
      doc,
      [{ text: "Always squash merge pull requests", kind: "convention" }],
      { review: true, sessionId: "s2" },
    );
    expect(again.count).toBe(0);
    doc = remember(doc, "Always squash merge pull requests");
    expect(doc.memories).toHaveLength(1);
    expect(doc.forgotten).toEqual([]);
  });

  it("leaves a memory in use alone when a session disagrees, until someone picks", () => {
    let doc = remember(emptyBrain(), "We never bill from the worker", { repo: API });
    const kept = doc.memories[0]!.id;
    doc = consolidateObservations(
      doc,
      [{ text: "We always bill from the worker", kind: "decision" }],
      { review: true, sessionId: "s1", repo: API },
    ).doc;
    const newer = doc.memories[1]!;
    expect(newer).toMatchObject({ status: "pending", conflictsWith: kept });
    expect(brainAgentContext(doc, API).sent.map((row) => row.id)).toEqual([kept]);
    const both = applyBrainMemoryAction(doc, newer.id, "keepBoth").doc;
    expect(brainAgentContext(both, API).sent).toHaveLength(2);
    const picked = applyBrainMemoryAction(doc, newer.id, "prefer").doc;
    expect(picked.memories.map((row) => row.id)).toEqual([newer.id]);
    expect(picked.memories[0]!.conflictsWith).toBeUndefined();
  });

  it("edits, re-scopes, and keeps a history", () => {
    let doc = remember(emptyBrain(), "Use pnpm", { repo: WEB });
    const id = doc.memories[0]!.id;
    doc = applyBrainMemoryAction(doc, id, "edit", { claim: "Use npm", repo: "" }).doc;
    expect(doc.memories[0]).toMatchObject({ claim: "Use npm" });
    expect(doc.memories[0]!.repo).toBeUndefined();
    expect(brainMemoryHistory(doc, id).map((row) => row.text)).toEqual(["Edited", "Saved"]);
    const secret = applyBrainMemoryAction(doc, id, "edit", {
      claim: `token is ghp_${"a".repeat(36)}`,
    });
    expect(secret.ok).toBe(false);
  });
});

describe("indexing", () => {
  const files = [
    { path: "package.json", text: '{"name":"mono","workspaces":["apps/*","packages/*"]}' },
    { path: "apps/api/package.json", text: '{"name":"@m/api","dependencies":{"@m/shared":"*"}}' },
    { path: "packages/shared/package.json", text: '{"name":"@m/shared"}' },
    { path: "apps/api/src/app.ts", text: 'app.get("/items", h);\napp.post("/items", h);' },
    { path: "apps/api/src/app.test.ts", text: 'app.get("/fake", h);' },
  ];

  it("files routes under the package that holds them and skips tests", () => {
    const doc = index(emptyBrain(), API, files);
    const name = (id: string) => doc.nodes.find((row) => row.id === id)!.name;
    const edges = doc.edges.map((row) => `${name(row.from)} ${row.type} ${name(row.to)}`).sort();
    expect(edges).toEqual([
      "@m/api OWNS GET /items",
      "@m/api OWNS POST /items",
      "@m/api USES @m/shared",
      "mono OWNS @m/api",
      "mono OWNS @m/shared",
    ]);
  });

  it("drops routes that are gone and keeps what people marked wrong", () => {
    let doc = index(emptyBrain(), API, files);
    doc = {
      ...doc,
      nodes: doc.nodes.map((row) => (row.name === "GET /items" ? { ...row, wrong: true } : row)),
    };
    doc = index(doc, API, [
      ...files.slice(0, 3),
      { path: "apps/api/src/app.ts", text: 'app.get("/items", h);' },
    ]);
    const routes = doc.nodes.filter((row) => row.type === "APIEndpoint");
    expect(routes.map((row) => [row.name, row.wrong])).toEqual([["GET /items", true]]);
    expect(brainAgentContext(doc, API).text).not.toContain("GET /items");
  });

  it("keeps the same route in two repos apart", () => {
    const app = (name: string) => [
      { path: "package.json", text: JSON.stringify({ name }) },
      { path: "src/app.ts", text: 'app.get("/health", h);' },
    ];
    let doc = index(emptyBrain(), API, app("api"));
    doc = index(doc, WEB, app("web"));
    doc = index(doc, API, app("api"));
    const health = doc.nodes.filter((row) => row.name === "GET /health");
    expect(health.map((row) => row.repo).sort()).toEqual([API, WEB]);
    expect(new Set(doc.nodes.map((row) => row.id)).size).toBe(doc.nodes.length);
  });

  it("reads routes in the file's own language only", () => {
    expect(extractHttpRoutes("a.ts", 'map.get("key"); app.get("title")')).toEqual([]);
    expect(extractHttpRoutes("a.ts", 'path("/not-django")')).toEqual([]);
    expect(extractHttpRoutes("m.go", 'mux.HandleFunc("POST /items", h)')).toEqual([
      { method: "POST", path: "/items", line: 1 },
    ]);
    expect(extractHttpRoutes("urls.py", 'path("items/", v)')).toEqual([
      { method: "GET", path: "/items/", line: 1 },
    ]);
  });
});

describe("repairing repo tags", () => {
  it("removes git config and credentials that were saved with the remote", () => {
    const dirty = `https://user:hunter2@github.com/acme/api.git\n\tfetch = +refs/heads/*\n[branch "main"]\n\tremote = origin`;
    const base = index(emptyBrain(), API, [
      { path: "package.json", text: '{"name":"api"}' },
      { path: "src/app.ts", text: 'app.get("/health", h);' },
    ]);
    const swap = (value?: string) => value?.replaceAll(API, dirty);
    const doc: BrainDocument = {
      ...base,
      nodes: base.nodes.map((row) => ({
        ...row,
        repo: swap(row.repo),
        evidence: swap(row.evidence),
      })),
      edges: base.edges.map((row) => ({ ...row, evidence: swap(row.evidence) })),
      repos: base.repos.map((row) => ({ ...row, url: swap(row.url) })),
      activity: [{ id: "a", at: "", kind: "index", text: "", repo: dirty }],
    };
    const fixed = repairBrainScopes(doc);
    expect(fixed.changed).toBe(true);
    expect(JSON.stringify(fixed.doc)).not.toMatch(/hunter2|refs\/heads|branch/);
    expect(fixed.doc.nodes.map((row) => row.evidence)).toEqual(
      base.nodes.map((row) => row.evidence),
    );
    expect(repairBrainScopes(fixed.doc).changed).toBe(false);
  });
});
