import { looksLikeRememberedSecret } from "./memory.js";
import type { ExtraToolDef } from "./mcp.js";
import { normalizeRepoUrl, parseRepoUrl, shortRepoName } from "./git.js";

export const BRAIN_NODE_TYPES = [
  "Repository",
  "Service",
  "APIEndpoint",
  "Handler",
  "Capability",
  "UsageContract",
  "Concept",
  "Note",
] as const;
export type BrainNodeType = (typeof BRAIN_NODE_TYPES)[number];

export const BRAIN_EDGE_TYPES = [
  "OWNS",
  "CALLS",
  "HANDLED_BY",
  "EXPOSES_CAPABILITY",
  "IMPLEMENTS_CAPABILITY",
  "USES",
  "DEFINES",
  "ANNOTATES",
] as const;
export type BrainEdgeType = (typeof BRAIN_EDGE_TYPES)[number];

export const BRAIN_CONFIDENCES = ["high", "medium", "low"] as const;
export type BrainConfidence = (typeof BRAIN_CONFIDENCES)[number];

export const BRAIN_MEMORY_KINDS = ["decision", "gotcha", "convention", "note"] as const;
export type BrainMemoryKind = (typeof BRAIN_MEMORY_KINDS)[number];

export const BRAIN_CORRECTION_STATUSES = ["open", "accepted", "dismissed"] as const;
export type BrainCorrectionStatus = (typeof BRAIN_CORRECTION_STATUSES)[number];

export function isBrainCorrectionStatus(value: unknown): value is BrainCorrectionStatus {
  return (BRAIN_CORRECTION_STATUSES as readonly string[]).includes(value as string);
}

export const DEFAULT_BRAIN_ID = "default";

export interface BrainSettings {
  /** Index into the brain after git_clone / first session. Default on. */
  autoIndex?: boolean;
  /** Pause remember + session distill ingest. Default off. */
  ingestPaused?: boolean;
  /** Mirror cached Slack messages into corpus FTS. Default off. */
  slackCorpus?: boolean;
  /** Mirror recent Jira issue summaries into corpus FTS. Default off. */
  jiraCorpus?: boolean;
  /** Hold what the distiller learns from sessions until someone keeps it. Default on. */
  reviewLearned?: boolean;
  /** Provider id for the LLM distiller (falls back to first usable non-CLI provider). */
  distillerProviderId?: string;
  /** Model id for the LLM distiller. */
  distillerModel?: string;
}

export function parseBrainSettings(raw: unknown): BrainSettings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const out: BrainSettings = {};
  if (value.autoIndex === false) out.autoIndex = false;
  if (value.autoIndex === true) out.autoIndex = true;
  if (value.ingestPaused === true) out.ingestPaused = true;
  if (typeof value.reviewLearned === "boolean") out.reviewLearned = value.reviewLearned;
  if (value.slackCorpus === true) out.slackCorpus = true;
  if (value.jiraCorpus === true) out.jiraCorpus = true;
  if (typeof value.distillerProviderId === "string" && value.distillerProviderId.trim()) {
    out.distillerProviderId = value.distillerProviderId.trim();
  }
  if (typeof value.distillerModel === "string" && value.distillerModel.trim()) {
    out.distillerModel = value.distillerModel.trim();
  }
  return Object.keys(out).length ? out : undefined;
}

export function brainAutoIndexEnabled(settings?: BrainSettings | null): boolean {
  return settings?.autoIndex !== false;
}

export function brainIngestPaused(settings?: BrainSettings | null): boolean {
  return settings?.ingestPaused === true;
}

export function brainReviewLearned(settings?: BrainSettings | null): boolean {
  return settings?.reviewLearned !== false;
}

export function brainSlackCorpusEnabled(settings?: BrainSettings | null): boolean {
  return settings?.slackCorpus === true;
}

export function brainJiraCorpusEnabled(settings?: BrainSettings | null): boolean {
  return settings?.jiraCorpus === true;
}

export const BRAIN_TOOL_NAMES = [
  "orient",
  "find_entity",
  "get_entity",
  "search_knowledge",
  "correct_graph",
  "brain_brief",
] as const;
export type BrainToolName = (typeof BRAIN_TOOL_NAMES)[number];

export const BRAIN_MCP_TOOL_NAMES = ["orient", "search_knowledge", "remember"] as const;

export function isBrainNodeType(value: string): value is BrainNodeType {
  return (BRAIN_NODE_TYPES as readonly string[]).includes(value);
}

export function isBrainEdgeType(value: string): value is BrainEdgeType {
  return (BRAIN_EDGE_TYPES as readonly string[]).includes(value);
}

export function isBrainConfidence(value: unknown): value is BrainConfidence {
  return value === "high" || value === "medium" || value === "low";
}

export function isBrainMemoryKind(value: unknown): value is BrainMemoryKind {
  return (BRAIN_MEMORY_KINDS as readonly string[]).includes(value as string);
}

export function isBrainToolName(name: string): boolean {
  return (BRAIN_TOOL_NAMES as readonly string[]).includes(name);
}

export function isBrainMcpToolName(name: string): boolean {
  return (BRAIN_MCP_TOOL_NAMES as readonly string[]).includes(name);
}

export function sessionOffersBrain(session: {
  kind?: string;
  chatLibrary?: { temporary?: boolean };
}): boolean {
  if (session.chatLibrary?.temporary) return false;
  return (
    session.kind !== "design" &&
    session.kind !== "game" &&
    session.kind !== "assets" &&
    session.kind !== "setup"
  );
}

export interface BrainProvenance {
  actor: string;
  evidence?: string;
  confidence?: BrainConfidence;
}

export interface BrainNode {
  id: string;
  type: BrainNodeType;
  name: string;
  aliases?: string[];
  description?: string;
  evidence?: string;
  confidence?: BrainConfidence;
  repo?: string;
  /** Someone marked this as wrong. Hidden from agents, and survives re-indexing. */
  wrong?: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface BrainEdge {
  id: string;
  type: BrainEdgeType;
  from: string;
  to: string;
  evidence?: string;
  confidence?: BrainConfidence;
  createdBy: string;
  createdAt: string;
}

export interface BrainMemory {
  id: string;
  claim: string;
  kind: BrainMemoryKind;
  source: "user_stated" | "agent" | "indexer" | "session";
  ambient: boolean;
  evidenceCount: number;
  /** Above zero means it was marked as wrong. */
  contradictionCount: number;
  repo?: string;
  sessionId?: string;
  createdAt: string;
  updatedAt?: string;
  /** Learned from a session and not reviewed yet. Never reaches agents. */
  status?: "pending";
  /** Always sent to agents, ahead of everything else. */
  pinned?: boolean;
  /** Learned from the attempt someone picked in Compare. */
  origin?: "compare";
  /** Memory id this one disagrees with, until someone decides. */
  conflictsWith?: string;
  /** Repo files this memory is about, hashed when it was saved or last confirmed. */
  files?: BrainMemoryFile[];
  /** Files from `files` that changed or went away since. */
  staleFiles?: string[];
  /** Last time it went into an agent's prompt. Kept outside the snapshot. */
  lastSentAt?: string;
  /** Last time an agent found it with search. Kept outside the snapshot. */
  lastFoundAt?: string;
  foundCount?: number;
}

export interface BrainMemoryFile {
  path: string;
  hash?: string;
}

/** Something a person deleted, so the distiller does not learn it again. */
export interface BrainForgotten {
  claim: string;
  repo?: string;
  at: string;
}

export interface BrainCorpusRow {
  id: string;
  text: string;
  source: string;
  createdAt: string;
}

export interface BrainActivity {
  id: string;
  kind: "index" | "remember" | "distill" | "build" | "correct";
  text: string;
  at: string;
  /** Indexed checkout scope (remote URL or path) when known. */
  repo?: string;
}

export interface BrainCorrection {
  id: string;
  nodeId?: string;
  memoryId?: string;
  claim: string;
  reason: string;
  status: BrainCorrectionStatus;
  actor: string;
  createdAt: string;
  resolvedAt?: string;
}

export interface BrainIndexedRepo {
  url?: string;
  path?: string;
  head?: string;
  indexedAt: string;
  fileCount?: number;
  /** Extractor version that built these claims. Older ones need a re-index. */
  version?: number;
  /** The repo has more files than one index reads. */
  truncated?: boolean;
}

/** An indexed checkout compared with what is on disk now. */
export interface BrainRepoFreshness extends BrainIndexedRepo {
  key: string;
  state: "current" | "changed" | "outdated" | "missing" | "unknown";
}

export interface BrainJournalRow {
  at: string;
  verb: string;
  actor: string;
  detail: string;
}

export interface BrainDocument {
  id: string;
  title: string;
  nodes: BrainNode[];
  edges: BrainEdge[];
  memories: BrainMemory[];
  corpus: BrainCorpusRow[];
  journal: BrainJournalRow[];
  activity: BrainActivity[];
  repos: BrainIndexedRepo[];
  corrections?: BrainCorrection[];
  forgotten?: BrainForgotten[];
  updatedAt: string;
}

export interface BrainSummary {
  id: string;
  title: string;
  nodeCount: number;
  edgeCount: number;
  memoryCount: number;
  updatedAt: string;
  empty: boolean;
  /** Flagged claims and disagreements between memories agents already get. */
  inboxCount?: number;
  /** Learned from sessions and waiting for review. */
  pendingCount?: number;
  /** Per-remote claim counts derived from node/memory `repo` tags. */
  repos?: BrainRepoClaimStats[];
}

export interface BrainRepoClaimStats {
  url: string;
  nodeCount: number;
  memoryCount: number;
}

export const BRAIN_HINT =
  "A knowledge brain is available. Call orient if you feel lost after compact. search_knowledge is pull-only tribal knowledge (symptoms, identifiers, paths). find_entity looks up services and APIs. remember durable conclusions into the brain — send the text, do not classify (workspace memories.json is a manual override via Settings/CLI). Grep remains the source of truth for the tree.";

export function emptyBrain(id = DEFAULT_BRAIN_ID, at = new Date().toISOString()): BrainDocument {
  return {
    id,
    title: id === DEFAULT_BRAIN_ID ? "Brain" : id,
    nodes: [],
    edges: [],
    memories: [],
    corpus: [],
    journal: [],
    activity: [],
    repos: [],
    corrections: [],
    updatedAt: at,
  };
}

/** Aggregate claim counts keyed by normalized remote URL. */
export function brainRepoClaims(doc: BrainDocument): BrainRepoClaimStats[] {
  const map = new Map<string, BrainRepoClaimStats>();
  const touch = (url: string | undefined, which: "node" | "memory") => {
    const raw = url?.trim();
    if (!raw) return;
    const key = normalizeBrainScopeKey(raw);
    const cur = map.get(key) ?? { url: raw, nodeCount: 0, memoryCount: 0 };
    if (which === "node") cur.nodeCount += 1;
    else cur.memoryCount += 1;
    map.set(key, cur);
  };
  for (const row of doc.nodes) touch(row.repo, "node");
  for (const row of doc.memories) touch(row.repo, "memory");
  return [...map.values()].sort(
    (a, b) => b.nodeCount + b.memoryCount - (a.nodeCount + a.memoryCount),
  );
}

/** Look up claim counts for one linked remote (0 when none tagged). */
export function brainClaimsForRepo(
  summary: Pick<BrainSummary, "repos"> | null | undefined,
  repoUrl: string | undefined,
): { nodeCount: number; memoryCount: number } {
  if (!summary?.repos?.length || !repoUrl?.trim()) return { nodeCount: 0, memoryCount: 0 };
  const key = normalizeBrainScopeKey(repoUrl);
  const hit = summary.repos.find((row) => normalizeBrainScopeKey(row.url) === key);
  return hit
    ? { nodeCount: hit.nodeCount, memoryCount: hit.memoryCount }
    : { nodeCount: 0, memoryCount: 0 };
}

/** Stable key for an indexed checkout chip (remote URL, else path). */
export function brainIndexedRepoKey(row: BrainIndexedRepo): string {
  return (row.url?.trim() || row.path?.trim() || row.indexedAt).replace(/\\/g, "/");
}

/** Short label for graph scope chips. */
export function brainIndexedRepoLabel(row: BrainIndexedRepo): string {
  if (row.url?.trim()) return shortRepoName(row.url);
  if (row.path?.trim()) {
    const parts = row.path.replace(/\\/g, "/").split("/").filter(Boolean);
    return parts.at(-1) || row.path;
  }
  return "repo";
}

/** Compare key for a repo tag. The SSH and HTTPS remotes of one repo share a key. */
export function normalizeBrainScopeKey(value: string): string {
  const remote = /^(?:https?:|ssh:|[^/\\]+@)/i.test(value.trim());
  return (remote ? normalizeRepoUrl(parseRepoUrl(value)?.url ?? value) : value.trim())
    .replace(/\\/g, "/")
    .toLowerCase()
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
}

export function sameBrainScope(a: string, b: string): boolean {
  return normalizeBrainScopeKey(a) === normalizeBrainScopeKey(b);
}

/** A repo tag is one line with no credentials: a remote URL or a folder path. */
export function cleanBrainScope(value: string): string {
  const line = value
    .trim()
    .split(/[\r\n]/, 1)[0]!
    .trim();
  return line.replace(/^(https?:\/\/)[^@/]+@/i, "$1");
}

/**
 * Earlier builds tagged claims with the rest of `.git/config` after the remote URL.
 * Rewrites those tags, and the evidence built from them, to the URL alone.
 */
export function repairBrainScopes(doc: BrainDocument): { doc: BrainDocument; changed: boolean } {
  let changed = false;
  const scope = (value: string | undefined): string | undefined => {
    if (!value) return value;
    const next = cleanBrainScope(value);
    if (next !== value) changed = true;
    return next;
  };
  const evidence = (value: string | undefined, repo?: string): string | undefined => {
    if (!value) return value;
    let next = value;
    if (/[\r\n]/.test(value)) {
      next = [cleanBrainScope(value), ...value.split(":").slice(-2)].join(":");
    } else if (repo && value.startsWith(`${repo}:`)) {
      next = `${cleanBrainScope(repo)}${value.slice(repo.length)}`;
    }
    if (next !== value) changed = true;
    return next;
  };
  const next: BrainDocument = {
    ...doc,
    nodes: doc.nodes.map((row) => ({
      ...row,
      evidence: evidence(row.evidence, row.repo),
      repo: scope(row.repo),
    })),
    edges: doc.edges.map((row) => ({ ...row, evidence: evidence(row.evidence) })),
    memories: doc.memories.map((row) => ({ ...row, repo: scope(row.repo) })),
    activity: doc.activity.map((row) => ({ ...row, repo: scope(row.repo) })),
    repos: doc.repos.map((row) => ({ ...row, url: scope(row.url) })),
  };
  return changed ? { doc: next, changed } : { doc, changed };
}

/** Whether a claim belongs to an indexed checkout (by remote or folder scope tag). */
export function brainNodeMatchesIndexedRepo(
  node: Pick<BrainNode, "repo">,
  indexed: BrainIndexedRepo,
): boolean {
  const tag = node.repo?.trim();
  if (!tag) return false;
  const key = normalizeBrainScopeKey(tag);
  if (indexed.url?.trim() && key === normalizeBrainScopeKey(indexed.url)) return true;
  if (indexed.path?.trim() && key === normalizeBrainScopeKey(indexed.path)) return true;
  return false;
}

/** Subgraph for one indexed checkout, or the full graph when `indexed` is null. */
export function filterBrainGraph(
  doc: Pick<BrainDocument, "nodes" | "edges">,
  indexed: BrainIndexedRepo | null | undefined,
): { nodes: BrainNode[]; edges: BrainEdge[] } {
  if (!indexed) return { nodes: doc.nodes, edges: doc.edges };
  const nodes = doc.nodes.filter((row) => brainNodeMatchesIndexedRepo(row, indexed));
  const ids = new Set(nodes.map((row) => row.id));
  const edges = doc.edges.filter((row) => ids.has(row.from) && ids.has(row.to));
  return { nodes, edges };
}

/** Memories for one indexed checkout, or all when `indexed` is null. */
export function filterBrainMemories(
  memories: BrainMemory[],
  indexed: BrainIndexedRepo | null | undefined,
): BrainMemory[] {
  if (!indexed) return memories;
  return memories.filter((row) => brainNodeMatchesIndexedRepo(row, indexed));
}

/**
 * Activity for one indexed checkout, or all when `indexed` is null.
 * Unscoped historical rows (no `repo`) only appear under All.
 */
export function filterBrainActivity(
  activity: BrainActivity[],
  indexed: BrainIndexedRepo | null | undefined,
): BrainActivity[] {
  if (!indexed) return activity;
  return activity.filter((row) => brainNodeMatchesIndexedRepo(row, indexed));
}

export function brainSummary(doc: BrainDocument): BrainSummary {
  return {
    id: doc.id,
    title: doc.title,
    nodeCount: doc.nodes.length,
    edgeCount: doc.edges.length,
    memoryCount: doc.memories.filter((row) => row.status !== "pending").length,
    updatedAt: doc.updatedAt,
    empty: doc.nodes.length === 0 && doc.memories.length === 0,
    inboxCount: openBrainCorrections(doc).length + openBrainConflicts(doc).length,
    pendingCount: doc.memories.filter((row) => row.status === "pending").length,
    repos: brainRepoClaims(doc),
  };
}

export function brainId(type: BrainNodeType, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${type.toLowerCase()}:${slug || "unnamed"}`;
}

/**
 * Node id for a claim. The same service or route name in another repo, or a second
 * route whose slug collides, gets its own id instead of overwriting the first.
 */
export function brainNodeId(
  lookup: (id: string) => BrainNode | undefined,
  type: BrainNodeType,
  name: string,
  repo?: string,
): string {
  const base = brainId(type, name);
  const taken = lookup(base);
  if (!taken) return base;
  const otherRepo = Boolean(taken.repo && repo && !sameBrainScope(taken.repo, repo));
  const otherRoute = type === "APIEndpoint" && taken.name.toLowerCase() !== name.toLowerCase();
  if (!otherRepo && !otherRoute) return base;
  const scope = repo ? normalizeBrainScopeKey(repo) : "";
  return `${base}~${Math.abs(hash32(`${name.toLowerCase()}|${scope}`)).toString(36)}`;
}

export function upsertNode(
  doc: BrainDocument,
  input: {
    type: string;
    name: string;
    aliases?: string[];
    description?: string;
    repo?: string;
    provenance?: BrainProvenance;
  },
  at = new Date().toISOString(),
): { doc: BrainDocument; output: string; ok: boolean } {
  const actor = input.provenance?.actor?.trim() ?? "";
  if (!actor) return { doc, output: "provenance.actor is required", ok: false };
  if (!isBrainNodeType(input.type))
    return { doc, output: `Unknown node type: ${input.type}`, ok: false };
  const name = input.name.trim();
  if (!name) return { doc, output: "name is required", ok: false };
  const id = brainNodeId(
    (key) => doc.nodes.find((row) => row.id === key),
    input.type,
    name,
    input.repo,
  );
  const existing = doc.nodes.find((row) => row.id === id);
  const confidence = isBrainConfidence(input.provenance?.confidence)
    ? input.provenance!.confidence
    : (existing?.confidence ?? "medium");
  const aliases = uniqueStrings([...(existing?.aliases ?? []), ...(input.aliases ?? [])]);
  const node: BrainNode = {
    id,
    type: input.type,
    name: existing?.name ?? name,
    aliases: aliases.length ? aliases : undefined,
    description: input.description?.trim() || existing?.description,
    evidence: input.provenance?.evidence?.trim() || existing?.evidence,
    confidence,
    repo: input.repo?.trim() || existing?.repo,
    ...(existing?.wrong ? { wrong: true } : {}),
    createdBy: existing?.createdBy ?? actor,
    updatedBy: actor,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
  const nodes = existing
    ? doc.nodes.map((row) => (row.id === id ? node : row))
    : [...doc.nodes, node];
  const next = stampBrain(
    doc,
    { nodes },
    actor,
    existing ? "merge_entity" : "upsert_entity",
    id,
    at,
  );
  return { doc: next, output: existing ? `Updated ${id}` : `Created ${id}`, ok: true };
}

export function upsertEdge(
  doc: BrainDocument,
  input: {
    type: string;
    from: string;
    to: string;
    provenance?: BrainProvenance;
  },
  at = new Date().toISOString(),
): { doc: BrainDocument; output: string; ok: boolean } {
  const actor = input.provenance?.actor?.trim() ?? "";
  if (!actor) return { doc, output: "provenance.actor is required", ok: false };
  if (!isBrainEdgeType(input.type))
    return { doc, output: `Unknown edge type: ${input.type}`, ok: false };
  const from = input.from.trim();
  const to = input.to.trim();
  if (!from || !to) return { doc, output: "from and to are required", ok: false };
  const existing = doc.edges.find(
    (row) => row.type === input.type && row.from === from && row.to === to,
  );
  if (existing)
    return { doc, output: `Edge already exists: ${input.type} ${from} → ${to}`, ok: true };
  const edge: BrainEdge = {
    id: `e${doc.edges.length + 1}-${Math.abs(hash32(`${input.type}:${from}:${to}`)).toString(36)}`,
    type: input.type,
    from,
    to,
    evidence: input.provenance?.evidence?.trim(),
    confidence: isBrainConfidence(input.provenance?.confidence)
      ? input.provenance!.confidence
      : "medium",
    createdBy: actor,
    createdAt: at,
  };
  const next = stampBrain(
    doc,
    { edges: [...doc.edges, edge] },
    actor,
    "upsert_relation",
    `${input.type} ${from}→${to}`,
    at,
  );
  return { doc: next, output: `Linked ${from} -[${input.type}]-> ${to}`, ok: true };
}

export function findEntities(
  doc: BrainDocument,
  input: { q?: string; qs?: string[]; type?: string; limit?: number },
): { status: "exact" | "matches" | "empty"; matches: BrainNode[] } {
  const queries = [
    ...(typeof input.q === "string" && input.q.trim() ? [input.q] : []),
    ...(Array.isArray(input.qs) ? input.qs : []),
  ]
    .flatMap((row) => row.split(","))
    .map((row) => row.trim())
    .filter(Boolean)
    .slice(0, 10);
  const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 10)));
  if (!queries.length) return { status: "empty", matches: [] };
  const seen = new Set<string>();
  const matches: BrainNode[] = [];
  for (const q of queries) {
    const exact = doc.nodes.find((row) => row.id === q || row.id === q.toLowerCase());
    if (exact && !seen.has(exact.id) && typeOk(exact, input.type)) {
      seen.add(exact.id);
      matches.push(exact);
    }
    for (const row of doc.nodes) {
      if (matches.length >= limit) break;
      if (row.wrong || seen.has(row.id) || !typeOk(row, input.type)) continue;
      if (entityMatches(row, q)) {
        seen.add(row.id);
        matches.push(row);
      }
    }
  }
  if (!matches.length) return { status: "empty", matches: [] };
  const exactHit = queries.some((q) => matches[0]?.id === q || matches[0]?.id === q.toLowerCase());
  return { status: exactHit ? "exact" : "matches", matches: matches.slice(0, limit) };
}

export function getEntity(doc: BrainDocument, id: string): string {
  const node = doc.nodes.find((row) => row.id === id.trim());
  if (!node) return `No entity ${id.trim() || "(none)"}`;
  const outgoing = doc.edges.filter((row) => row.from === node.id);
  const incoming = doc.edges.filter((row) => row.to === node.id);
  const lines = [
    `${node.type} ${node.id}`,
    `name: ${node.name}`,
    node.wrong ? "status: marked as wrong by a person" : "",
    node.description ? `description: ${node.description}` : "",
    node.evidence ? `evidence: ${node.evidence}` : "",
    node.confidence ? `confidence: ${node.confidence}` : "",
    node.aliases?.length ? `aliases: ${node.aliases.join(", ")}` : "",
    node.repo ? `repo: ${node.repo}` : "",
    outgoing.length
      ? `outgoing:\n${outgoing.map((row) => `  -[${row.type}]-> ${row.to}${row.evidence ? ` (${row.evidence})` : ""}`).join("\n")}`
      : "",
    incoming.length
      ? `incoming:\n${incoming.map((row) => `  <-[${row.type}]- ${row.from}${row.evidence ? ` (${row.evidence})` : ""}`).join("\n")}`
      : "",
  ];
  return lines.filter(Boolean).join("\n");
}

export interface BrainSearchHit {
  id: string;
  kind: "memory" | "node" | "corpus";
  title: string;
  detail?: string;
  repo?: string;
}

const SEARCH_STOP_WORDS = new Set(
  "a an and are as at be by can do does for from how i in is it of on or that the this to we what when where which who why with you".split(
    " ",
  ),
);

/** Words worth matching: query tokens without filler, or every token when it is all filler. */
export function brainSearchTokens(q: string): string[] {
  const tokens = tokenize(q);
  const useful = tokens.filter((token) => !SEARCH_STOP_WORDS.has(token));
  return [...new Set(useful.length ? useful : tokens)].slice(0, 12);
}

/**
 * Ranked search over what agents may see: no unreviewed memories, nothing marked wrong.
 * Rows from `repo` rank above other repos.
 */
export function searchBrain(
  doc: BrainDocument,
  q: string,
  opts: { repo?: string; limit?: number } = {},
): BrainSearchHit[] {
  const tokens = brainSearchTokens(q);
  if (!tokens.length) return [];
  const here = opts.repo ? normalizeBrainScopeKey(opts.repo) : undefined;
  const near = (repo?: string) =>
    here && repo ? (normalizeBrainScopeKey(repo) === here ? 0.3 : -0.3) : 0;
  const hits: Array<BrainSearchHit & { score: number }> = [];
  for (const mem of doc.memories) {
    if (!isLiveBrainMemory(mem)) continue;
    const score = scoreHay(`${mem.claim} ${mem.kind}`, tokens);
    if (score <= 0) continue;
    hits.push({
      id: mem.id,
      kind: "memory",
      title: mem.claim,
      detail: mem.kind,
      repo: mem.repo,
      score: score + 0.1 + (mem.pinned ? 0.1 : 0) + near(mem.repo),
    });
  }
  for (const node of doc.nodes) {
    if (node.wrong) continue;
    const where = brainEvidencePath(node);
    const score = scoreHay(
      `${node.name} ${node.aliases?.join(" ") ?? ""} ${node.description ?? ""} ${where ?? ""}`,
      tokens,
    );
    if (score <= 0) continue;
    hits.push({
      id: node.id,
      kind: "node",
      title: `${node.type} ${node.name}${node.description ? ` — ${node.description}` : ""}`,
      detail: where,
      repo: node.repo,
      score: score + near(node.repo),
    });
  }
  for (const row of doc.corpus) {
    const score = scoreHay(row.text, tokens);
    if (score <= 0) continue;
    hits.push({
      id: row.id,
      kind: "corpus",
      title: clip(row.text, 240),
      detail: row.source,
      score: score - 0.05,
    });
  }
  const limit = Math.max(1, Math.min(50, opts.limit ?? 12));
  return hits
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, limit)
    .map(({ score: _score, ...hit }) => hit);
}

export function formatBrainHits(hits: BrainSearchHit[], repo?: string): string {
  if (!hits.length)
    return "No matches. The graph stores architecture; grep the tree for current code.";
  return hits
    .map((hit) => {
      const other =
        hit.repo && (!repo || !sameBrainScope(hit.repo, repo))
          ? ` · ${brainScopeLabel(hit.repo)}`
          : "";
      return `- ${hit.title} (${[hit.kind, hit.detail].filter(Boolean).join(" · ")} · ${hit.id}${other})`;
    })
    .join("\n");
}

export function searchKnowledge(doc: BrainDocument, q: string, limit = 8, repo?: string): string {
  if (!q.trim()) return "q is required";
  return formatBrainHits(searchBrain(doc, q, { limit, repo }), repo);
}

/** Evidence as `path:line`, without the repo it is already filed under. */
export function brainEvidencePath(node: Pick<BrainNode, "evidence" | "repo">): string | undefined {
  const raw = node.evidence?.trim();
  if (!raw) return undefined;
  return node.repo && raw.startsWith(`${node.repo}:`) ? raw.slice(node.repo.length + 1) : raw;
}

/** Repo tag as people read it. */
export function brainScopeLabel(repo: string): string {
  return brainIndexedRepoLabel(
    /^(?:https?:|ssh:|[^/\\]+@)/i.test(repo)
      ? { url: repo, indexedAt: "" }
      : { path: repo, indexedAt: "" },
  );
}

/** Reviewed and not marked as wrong. Only these reach agents. */
export function isLiveBrainMemory(
  row: Pick<BrainMemory, "status" | "contradictionCount">,
): boolean {
  return row.status !== "pending" && row.contradictionCount === 0;
}

/** Memories that disagree with another one and are both in use. */
export function openBrainConflicts(doc: Pick<BrainDocument, "memories">): BrainMemory[] {
  return doc.memories.filter(
    (row) =>
      row.conflictsWith &&
      isLiveBrainMemory(row) &&
      doc.memories.some((other) => other.id === row.conflictsWith && isLiveBrainMemory(other)),
  );
}

/** Same repo tag, counting two untagged rows as the same place. */
function sameMemoryScope(a?: string, b?: string): boolean {
  if (!a || !b) return !a && !b;
  return sameBrainScope(a, b);
}

const MEMORY_CAP = 400;

/** Drop the least valuable rows first: unreviewed, then learned, then saved by a person. */
function capMemories(memories: BrainMemory[]): BrainMemory[] {
  let extra = memories.length - MEMORY_CAP;
  if (extra <= 0) return memories;
  const drop = new Set<string>();
  const tiers: Array<(row: BrainMemory) => boolean> = [
    (row) => row.status === "pending" || row.contradictionCount > 0,
    (row) => !row.pinned && row.source !== "user_stated",
    (row) => !row.pinned,
  ];
  // The newest row is the one being saved.
  const older = memories.slice(0, -1);
  for (const tier of tiers) {
    for (const row of older) {
      if (extra <= 0) break;
      if (drop.has(row.id) || !tier(row)) continue;
      drop.add(row.id);
      extra -= 1;
    }
  }
  return memories.filter((row) => !drop.has(row.id));
}

export function rememberObservation(
  doc: BrainDocument,
  input: {
    text: string;
    kind?: BrainMemoryKind;
    source?: BrainMemory["source"];
    ambient?: boolean;
    repo?: string;
    sessionId?: string;
    actor?: string;
    /** Hold it for review instead of sending it to agents. */
    pending?: boolean;
    origin?: BrainMemory["origin"];
    files?: string[];
  },
  at = new Date().toISOString(),
): { doc: BrainDocument; output: string; ok: boolean; id?: string } {
  const text = input.text.trim();
  if (!text) return { doc, output: "text is required", ok: false };
  if (looksLikeRememberedSecret(text)) {
    return { doc, output: "Refusing to store a secret. Keep tokens in Settings.", ok: false };
  }
  const claim = text.slice(0, 800);
  const repo = input.repo ? cleanBrainScope(input.repo) : undefined;
  const same = (row: { claim: string; repo?: string }) =>
    sameMemoryScope(row.repo, repo) && claimsNearDuplicate(row.claim, claim);
  if (input.pending && (doc.forgotten ?? []).some(same)) {
    return { doc, output: "Someone deleted this before; not learning it again.", ok: false };
  }
  // Saying something again on purpose overrides an earlier delete.
  const forgotten = input.pending ? doc.forgotten : doc.forgotten?.filter((row) => !same(row));
  const existing = doc.memories.find(same);
  if (existing) {
    if (input.pending && existing.contradictionCount > 0) {
      return { doc, output: "Marked as wrong before; not learning it again.", ok: false };
    }
    // One session re-reads its own tail after every turn. That is not new evidence.
    const sameSession = Boolean(input.sessionId) && input.sessionId === existing.sessionId;
    const nowSuggested = input.origin && existing.status === "pending" && !existing.origin;
    if (sameSession && input.pending && !nowSuggested) {
      return { doc, output: `Already known (${existing.id}).`, ok: true, id: existing.id };
    }
    const evidenceCount = existing.evidenceCount + (sameSession ? 0 : 1);
    // Something unreviewed never rewords a memory agents already rely on.
    const reword =
      claim.length > existing.claim.length && (!input.pending || existing.status === "pending");
    const memories = doc.memories.map((row) => {
      if (row.id !== existing.id) return row;
      const { status, ...kept } = row;
      return {
        ...kept,
        ...(status && input.pending ? { status } : {}),
        claim: reword ? claim : row.claim,
        kind:
          input.kind && isBrainMemoryKind(input.kind) && row.kind === "note"
            ? input.kind
            : row.kind,
        evidenceCount,
        ...(input.pending ? {} : { contradictionCount: 0 }),
        ambient: row.ambient || Boolean(input.ambient) || evidenceCount >= 2,
        source: row.source === "user_stated" ? row.source : (input.source ?? row.source),
        ...(input.origin ? { origin: input.origin } : {}),
        ...(reword ? { updatedAt: at } : {}),
      };
    });
    const next = stampBrain(
      { ...doc, forgotten },
      { memories },
      input.actor ?? "session",
      "remember",
      existing.id,
      at,
    );
    return {
      doc: next,
      output: `Queued (consolidated ${existing.id}).`,
      ok: true,
      id: existing.id,
    };
  }
  const id = `mem:${Math.abs(hash32(`${claim}:${at}`)).toString(36)}`;
  const files = [...new Set([...memoryFilePaths(claim), ...(input.files ?? [])])].slice(0, 8);
  const conflict = findContradictedMemoryId(doc, claim, repo);
  const memory: BrainMemory = {
    id,
    claim,
    kind: input.kind && isBrainMemoryKind(input.kind) ? input.kind : "note",
    source: input.source ?? "user_stated",
    ambient: input.ambient ?? input.source === "user_stated",
    evidenceCount: 1,
    contradictionCount: 0,
    repo,
    sessionId: input.sessionId,
    createdAt: at,
    ...(input.pending ? { status: "pending" as const } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(conflict ? { conflictsWith: conflict } : {}),
    ...(files.length ? { files: files.map((path) => ({ path })) } : {}),
  };
  const next = stampBrain(
    { ...doc, forgotten },
    { memories: capMemories([...doc.memories, memory]) },
    input.actor ?? "session",
    "remember",
    id,
    at,
  );
  return {
    doc: next,
    output: input.pending
      ? `Queued (${id}) for review.`
      : `Queued (${id}). Distiller will file this; you never classify.`,
    ok: true,
    id,
  };
}

const FILE_MENTION =
  /(?:[\w@.-]+\/)*[\w@.-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rb|rs|java|kt|swift|cs|php|sql|sh|css|html|json|ya?ml|toml|md)\b/gi;

/** Relative repo files a claim names, such as `apps/api/src/app.ts` or `package.json`. */
export function memoryFilePaths(claim: string): string[] {
  const withoutUrls = claim.replace(/\bhttps?:\/\/\S+/gi, " ");
  const found = (withoutUrls.match(FILE_MENTION) ?? []).filter(
    (path) => !path.split("/").includes("..") && !/^(?:node|next|vue|three)\.js$/i.test(path),
  );
  return [...new Set(found)].slice(0, 8);
}

export function contradictMemory(
  doc: BrainDocument,
  id: string,
  at = new Date().toISOString(),
): BrainDocument {
  const memories = doc.memories.map((row) =>
    row.id === id
      ? { ...row, contradictionCount: row.contradictionCount + 1, ambient: false }
      : row,
  );
  return { ...doc, memories, updatedAt: at };
}

export function openBrainCorrections(doc: Pick<BrainDocument, "corrections">): BrainCorrection[] {
  return (doc.corrections ?? []).filter((row) => row.status === "open");
}

export function queueBrainCorrection(
  doc: BrainDocument,
  input: {
    nodeId?: string;
    memoryId?: string;
    claim?: string;
    reason: string;
    actor?: string;
  },
  at = new Date().toISOString(),
): { doc: BrainDocument; output: string; ok: boolean } {
  const reason = input.reason.trim();
  if (!reason) return { doc, output: "reason is required", ok: false };
  const nodeId = input.nodeId?.trim() || undefined;
  const memoryId = input.memoryId?.trim() || undefined;
  if (nodeId && !doc.nodes.some((row) => row.id === nodeId)) {
    return { doc, output: `Unknown node ${nodeId}`, ok: false };
  }
  if (memoryId && !doc.memories.some((row) => row.id === memoryId)) {
    return { doc, output: `Unknown memory ${memoryId}`, ok: false };
  }
  if (!nodeId && !memoryId) {
    return { doc, output: "Pass nodeId or memoryId.", ok: false };
  }
  const existing = openBrainCorrections(doc).find(
    (row) => row.nodeId === nodeId && row.memoryId === memoryId && row.reason === reason,
  );
  if (existing) {
    return { doc, output: `Already queued (${existing.id}).`, ok: true };
  }
  const id = `fix:${Math.abs(hash32(`${nodeId ?? ""}:${memoryId ?? ""}:${reason}:${at}`)).toString(36)}`;
  const correction: BrainCorrection = {
    id,
    nodeId,
    memoryId,
    claim: (input.claim ?? "").trim() || reason,
    reason,
    status: "open",
    actor: input.actor?.trim() || "session",
    createdAt: at,
  };
  const next = stampBrain(
    { ...doc, corrections: [...(doc.corrections ?? []), correction].slice(-200) },
    {},
    correction.actor,
    "correct",
    id,
    at,
  );
  return { doc: next, output: `Queued correction ${id} for operator review.`, ok: true };
}

export function resolveBrainCorrection(
  doc: BrainDocument,
  id: string,
  action: "accepted" | "dismissed",
  /** Corrected wording. The memory is fixed instead of marked as wrong. */
  replacement?: string,
  at = new Date().toISOString(),
): { doc: BrainDocument; output: string; ok: boolean } {
  const current = (doc.corrections ?? []).find((row) => row.id === id);
  if (!current) return { doc, output: `Unknown correction ${id}`, ok: false };
  if (current.status !== "open") {
    return { doc, output: `Correction ${id} is already ${current.status}.`, ok: true };
  }
  let next = doc;
  if (action === "accepted") {
    const wording = replacement?.trim().slice(0, 800);
    if (wording && looksLikeRememberedSecret(wording)) {
      return { doc, output: "Refusing to store a secret. Keep tokens in Settings.", ok: false };
    }
    if (current.memoryId && wording) {
      next = {
        ...next,
        memories: next.memories.map((row) =>
          row.id === current.memoryId
            ? { ...row, claim: wording, contradictionCount: 0, updatedAt: at }
            : row,
        ),
      };
    } else if (current.memoryId) next = contradictMemory(next, current.memoryId, at);
    if (current.nodeId) {
      next = {
        ...next,
        nodes: next.nodes.map((row) =>
          row.id === current.nodeId
            ? {
                ...row,
                confidence: "low" as const,
                wrong: true,
                description: [row.description, `Flagged: ${current.reason}`]
                  .filter(Boolean)
                  .join(" "),
                updatedAt: at,
              }
            : row,
        ),
        updatedAt: at,
      };
    }
  }
  const corrections = (next.corrections ?? []).map((row) =>
    row.id === id ? { ...row, status: action, resolvedAt: at } : row,
  );
  const target = [current.memoryId, current.nodeId].filter(Boolean).join(" ");
  next = stampBrain(
    { ...next, corrections },
    {},
    "operator",
    "correct",
    `${action}:${id} ${target}`,
    at,
  );
  return {
    doc: next,
    output: action === "accepted" ? `Accepted ${id}.` : `Dismissed ${id}.`,
    ok: true,
  };
}

/** Normalize claim text for consolidate / near-duplicate matching. */
export function normalizeBrainClaim(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const NEGATIONS = new Set(["never", "not", "no", "cannot", "without", "avoid", "stop"]);
const EMPHASIS = new Set(["always", "must", "should", "do", "does", "only"]);

/** "don't" normalizes to "don t"; read the pair as one negation. */
function claimWords(text: string): string[] {
  return normalizeBrainClaim(text.replace(/n['’]t\b/gi, " not"))
    .split(" ")
    .filter(Boolean);
}

function claimNegated(words: string[]): boolean {
  return words.filter((word) => NEGATIONS.has(word)).length % 2 === 1;
}

function claimOverlap(a: string[], b: string[]): number {
  const left = new Set(a.filter((word) => word.length > 2));
  const right = new Set(b.filter((word) => word.length > 2));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

function wordsInclude(a: string[], b: string[]): boolean {
  return ` ${a.join(" ")} `.includes(` ${b.join(" ")} `);
}

/** Same statement in other words. Opposite statements and different numbers never match. */
export function claimsNearDuplicate(a: string, b: string): boolean {
  const wa = claimWords(a);
  const wb = claimWords(b);
  if (!wa.length || !wb.length) return false;
  if (claimNegated(wa) !== claimNegated(wb)) return false;
  if (wordsInclude(wa, wb) || wordsInclude(wb, wa)) return true;
  const numbers = (words: string[]) =>
    words
      .filter((word) => /\d/.test(word))
      .sort()
      .join(" ");
  if (numbers(wa) !== numbers(wb)) return false;
  return claimOverlap(wa, wb) >= 0.7;
}

/** One says to do it, the other says not to. */
export function claimsConflict(a: string, b: string): boolean {
  const wa = claimWords(a);
  const wb = claimWords(b);
  if (claimNegated(wa) === claimNegated(wb)) return false;
  const core = (words: string[]) =>
    words.filter((word) => !NEGATIONS.has(word) && !EMPHASIS.has(word));
  const ca = core(wa);
  const cb = core(wb);
  if (ca.length < 2 || cb.length < 2) return false;
  return wordsInclude(ca, cb) || wordsInclude(cb, ca) || claimOverlap(ca, cb) >= 0.7;
}

/**
 * Apply a batch of distilled observations: contradict, consolidate near-duplicates,
 * strengthen evidence, and promote ambient when evidence earns it.
 */
export function consolidateObservations(
  doc: BrainDocument,
  rows: Array<{
    text: string;
    kind?: BrainMemoryKind;
    source?: BrainMemory["source"];
    ambient?: boolean;
    contradictId?: string;
    files?: string[];
  }>,
  opts: {
    repo?: string;
    sessionId?: string;
    actor?: string;
    /** Hold learned rows for review. What the user asked to remember is kept right away. */
    review?: boolean;
    origin?: BrainMemory["origin"];
  } = {},
  at = new Date().toISOString(),
): { doc: BrainDocument; count: number; contradicted: number } {
  let next = doc;
  let count = 0;
  let contradicted = 0;
  for (const row of rows) {
    const claim = row.text.trim();
    if (!claim) continue;
    const pending =
      Boolean(opts.review) && (row.source !== "user_stated" || opts.origin === "compare");
    // A held row waits next to the memory it disagrees with; a person picks one.
    const contradictId = opts.review
      ? undefined
      : row.contradictId?.trim() || findContradictedMemoryId(next, claim, opts.repo);
    if (contradictId) {
      next = contradictMemory(next, contradictId, at);
      contradicted += 1;
    }
    const saved = rememberObservation(
      next,
      {
        text: claim,
        kind: row.kind,
        source: row.source,
        ambient: row.ambient,
        repo: opts.repo,
        sessionId: opts.sessionId,
        actor: opts.actor ?? "distiller",
        pending,
        origin: opts.origin,
        files: row.files,
      },
      at,
    );
    if (!saved.ok) continue;
    if (saved.doc !== next) count += 1;
    next = saved.doc;
  }
  next = promoteAmbientMemories(next, at);
  return { doc: next, count, contradicted };
}

/** A memory in the same repo, or one for every repo, that says the opposite. */
export function findContradictedMemoryId(
  doc: BrainDocument,
  claim: string,
  repo?: string,
): string | undefined {
  return doc.memories.find(
    (row) =>
      isLiveBrainMemory(row) &&
      (!row.repo || !repo || sameBrainScope(row.repo, repo)) &&
      claimsConflict(row.claim, claim),
  )?.id;
}

function promoteAmbientMemories(doc: BrainDocument, at: string): BrainDocument {
  let changed = false;
  const memories = doc.memories.map((row) => {
    if (row.ambient || row.status === "pending" || row.contradictionCount > 0) return row;
    if (row.source === "user_stated" || row.evidenceCount >= 2) {
      changed = true;
      return { ...row, ambient: true };
    }
    return row;
  });
  return changed ? { ...doc, memories, updatedAt: at } : doc;
}

/** Max chars of session transcript fed to the distiller (matches LLM distill prompt budget). */
export const BRAIN_DISTILL_TAIL_CHARS = 12_000;

/**
 * Build a session-tail blob for idle/close distill: newest user/assistant turns,
 * walking backward until `maxChars`. Older turns are kept when they fit.
 */
export function sessionDistillTail(
  messages: ReadonlyArray<{ role: string; content?: string }>,
  maxChars = BRAIN_DISTILL_TAIL_CHARS,
): string {
  if (maxChars <= 0) return "";
  const parts: string[] = [];
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    const text = (msg.content ?? "").trim();
    if (!text) continue;
    const labeled = `${msg.role}: ${text}`;
    if (total + labeled.length + (parts.length ? 1 : 0) > maxChars) {
      if (!parts.length) return labeled.slice(0, maxChars);
      break;
    }
    parts.push(labeled);
    total += labeled.length + (parts.length > 1 ? 1 : 0);
  }
  return parts.reverse().join("\n");
}

export function distillSessionText(
  text: string,
): Array<{ text: string; kind: BrainMemoryKind; ambient: boolean; source: BrainMemory["source"] }> {
  const out: Array<{
    text: string;
    kind: BrainMemoryKind;
    ambient: boolean;
    source: BrainMemory["source"];
  }> = [];
  const seen = new Set<string>();
  const push = (claim: string, kind: BrainMemoryKind, source: BrainMemory["source"]) => {
    const next = claim.trim().replace(/\s+/g, " ").slice(0, 800);
    if (!next || next.length < 12 || looksLikeRememberedSecret(next)) return;
    const key = next.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      text: next,
      kind,
      ambient: source === "user_stated" || kind === "convention" || kind === "gotcha",
      source,
    });
  };
  for (const line of text.split("\n")) {
    // Only the person's own words count as asking; the agent says "remember" too.
    if (/^assistant:/i.test(line)) continue;
    const claim = line.match(/\bremember(?:\s+(?:this|that))?[:\s]+(.{12,400})/i)?.[1];
    if (claim) push(claim, "decision", "user_stated");
  }
  for (const line of text.split("\n")) {
    const one = line.replace(/^\s*(?:user|assistant):\s*/i, "").trim();
    if (one.length < 12 || one.length > 400) continue;
    if (/\bwe never\b|\balways\b|\bdo not\b|\bdon't\b|\bnever do\b/i.test(one)) {
      push(one, /\bnever\b/i.test(one) ? "gotcha" : "convention", "session");
    } else if (/\bdecided\b|\bdecision\b|\bgoing with\b|\bchose\b/i.test(one)) {
      push(one, "decision", "session");
    }
    if (out.length >= 8) break;
  }
  return out.slice(0, 8).map((row) => ({ ...row }));
}

export const ORIENT_TOOL: ExtraToolDef = {
  name: "orient",
  description:
    "Return the ambient brain docs: services, APIs, and distilled memory for this repo. Call first, and again after compact.",
  parameters: {
    type: "object",
    properties: {
      repo: {
        type: "string",
        description: "Optional repo URL or folder path. Agents on a linked repo can leave it out.",
      },
    },
  },
};

export const FIND_ENTITY_TOOL: ExtraToolDef = {
  name: "find_entity",
  description:
    "Look up a service, API, or concept in the brain by name, id, or phrase. Prefer one call with q (comma-separated for a few lookups).",
  parameters: {
    type: "object",
    properties: {
      q: {
        type: "string",
        description: "Name, id, or phrase (comma-separated for a few lookups).",
      },
      type: { type: "string", description: "Optional node type such as Service or APIEndpoint." },
      limit: { type: "string", description: "Max matches (1–50, default 10)." },
    },
    required: ["q"],
  },
};

export const GET_ENTITY_TOOL: ExtraToolDef = {
  name: "get_entity",
  description: "Read a brain entity card: properties, evidence, and edges.",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "Entity id from find_entity or orient." },
    },
    required: ["id"],
  },
};

export const SEARCH_KNOWLEDGE_TOOL: ExtraToolDef = {
  name: "search_knowledge",
  description:
    "Search distilled memory and the graph like grep: symptoms, identifiers, command names, file paths.",
  parameters: {
    type: "object",
    properties: {
      q: { type: "string", description: "Search text." },
      repo: { type: "string", description: "Optional repo URL or folder path to rank first." },
    },
    required: ["q"],
  },
};

export const CORRECT_GRAPH_TOOL: ExtraToolDef = {
  name: "correct_graph",
  description:
    "Flag a wrong brain claim for the operator Inbox. Pass nodeId or memoryId plus reason. Does not mutate the graph until someone Accepts it.",
  parameters: {
    type: "object",
    properties: {
      nodeId: { type: "string", description: "Entity id from find_entity or get_entity." },
      memoryId: { type: "string", description: "Memory id (mem:…) from orient or search." },
      reason: { type: "string", description: "What is wrong, in one sentence." },
      claim: { type: "string", description: "Optional replacement wording." },
    },
    required: ["reason"],
  },
};

export const BRAIN_BRIEF_TOOL: ExtraToolDef = {
  name: "brain_brief",
  description:
    "Draft a short brain briefing (owning service, file:line evidence, decisions) for a Jira or Linear issue and post it as a comment. Pass issue (key or URL). Optional target jira|linear, title, and summary. The comment is shown for Approve before it is posted. Host-side.",
  parameters: {
    type: "object",
    properties: {
      issue: { type: "string", description: "Issue key (ENG-12) or Jira/Linear URL." },
      target: { type: "string", description: "jira or linear. Inferred from a URL when omitted." },
      title: { type: "string", description: "Issue title, when already known." },
      summary: { type: "string", description: "Issue summary, when already known." },
    },
    required: ["issue"],
  },
};

export const BRAIN_READ_TOOLS: ExtraToolDef[] = [
  ORIENT_TOOL,
  FIND_ENTITY_TOOL,
  GET_ENTITY_TOOL,
  SEARCH_KNOWLEDGE_TOOL,
  CORRECT_GRAPH_TOOL,
];

export type BrainBriefTarget = "jira" | "linear";

export function parseBrainBriefIssue(raw: string): { issue: string; target?: BrainBriefTarget } {
  const text = raw.trim();
  const linear = text.match(/linear\.app\/[^/\s]+\/issue\/([A-Z][A-Z0-9]+-\d+)/i);
  if (linear?.[1]) return { issue: linear[1].toUpperCase(), target: "linear" };
  const jira = text.match(/atlassian\.net\/browse\/([A-Z][A-Z0-9]+-\d+)/i);
  if (jira?.[1]) return { issue: jira[1].toUpperCase(), target: "jira" };
  const key = text.match(/\b([A-Z][A-Z0-9]+-\d+)\b/);
  if (key?.[1]) return { issue: key[1].toUpperCase() };
  return { issue: text };
}

export function issueFieldsFromToolOutput(output: string): { title?: string; summary?: string } {
  try {
    const json = JSON.parse(output) as Record<string, unknown>;
    const fields =
      json.fields && typeof json.fields === "object"
        ? (json.fields as Record<string, unknown>)
        : json;
    const title =
      textField(fields.summary) || textField(fields.title) || textField(json.title) || undefined;
    const description = fields.description ?? json.description;
    const summary =
      typeof description === "string" ? description.trim() : adfPlainText(description).trim();
    return { title, summary: summary || undefined };
  } catch {
    return {};
  }
}

export function formatBrainIssueBrief(input: {
  issue: string;
  title?: string;
  summary?: string;
  doc: BrainDocument;
}): string {
  const query = [input.title, input.summary].filter(Boolean).join(" ");
  const tokens = briefTokens(query, input.issue);
  const service = owningService(input.doc, tokens);
  const evidence = briefEvidence(input.doc, tokens, service);
  const decisions = briefDecisions(input.doc, tokens);
  const lines = [`Brain briefing for ${input.issue}`];
  if (input.title?.trim()) lines.push(input.title.trim());
  lines.push("", "Owning service");
  if (service) {
    const about = service.description ? ` — ${service.description}` : "";
    const ev = service.evidence ? ` (${service.evidence})` : "";
    lines.push(`${service.name}${about}${ev}`);
  } else {
    lines.push("No owning service in the brain.");
  }
  lines.push("", "Evidence");
  if (evidence.length) {
    for (const row of evidence) lines.push(`- ${row}`);
  } else {
    lines.push("No file evidence.");
  }
  lines.push("", "Decisions");
  if (decisions.length) {
    for (const row of decisions) lines.push(`- ${row}`);
  } else {
    lines.push("No matching decisions.");
  }
  return lines.join("\n");
}

export function applyBrainBriefApprovalBody(
  name: string,
  args: Record<string, unknown> | undefined,
  answer?: string,
): Record<string, unknown> | undefined {
  if (name !== "brain_brief") return args;
  const body = answer?.trim();
  if (!body) return args;
  return { ...(args ?? {}), body };
}

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function adfPlainText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const rec = node as { text?: unknown; content?: unknown };
  const own = textField(rec.text);
  const kids = Array.isArray(rec.content)
    ? rec.content.map((child) => adfPlainText(child)).filter(Boolean)
    : [];
  return [own, ...kids].filter(Boolean).join(" ");
}

function briefTokens(query: string, issue: string): string[] {
  const prefix = issue.match(/^([A-Za-z][A-Za-z0-9]+)-\d+$/)?.[1]?.toLowerCase();
  const skip = new Set(prefix ? [prefix] : []);
  return [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3 && !skip.has(token)),
    ),
  ];
}

function tokenScore(hay: string, tokens: string[]): number {
  if (!tokens.length) return 0;
  const text = hay.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (text.includes(token)) score += token.length >= 5 ? 2 : 1;
  }
  return score;
}

function nodeHay(node: BrainNode): string {
  return `${node.name} ${node.aliases?.join(" ") ?? ""} ${node.description ?? ""} ${node.evidence ?? ""}`;
}

function owningService(doc: BrainDocument, tokens: string[]): BrainNode | undefined {
  const services = doc.nodes.filter((row) => row.type === "Service" && !row.wrong);
  const ranked = services
    .map((node) => ({ node, score: tokenScore(nodeHay(node), tokens) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.node.name.localeCompare(b.node.name));
  if (ranked[0]) return ranked[0].node;
  const endpointIds = new Set(
    doc.nodes
      .filter((row) => row.type === "APIEndpoint" && tokenScore(nodeHay(row), tokens) > 0)
      .map((row) => row.id),
  );
  if (!endpointIds.size) return undefined;
  const ownerId = doc.edges.find(
    (edge) => edge.type === "OWNS" && (endpointIds.has(edge.to) || endpointIds.has(edge.from)),
  );
  if (!ownerId) return undefined;
  const id = endpointIds.has(ownerId.to) ? ownerId.from : ownerId.to;
  return services.find((row) => row.id === id);
}

function briefEvidence(doc: BrainDocument, tokens: string[], service?: BrainNode): string[] {
  const lines: string[] = [];
  const push = (label: string, evidence?: string) => {
    if (!evidence?.trim()) return;
    const line = `${label} — ${evidence.trim()}`;
    if (lines.includes(line) || lines.length >= 5) return;
    lines.push(line);
  };
  if (service) push(service.name, service.evidence);
  const ranked = doc.nodes
    .filter((row) => row.id !== service?.id && row.evidence && tokenScore(nodeHay(row), tokens) > 0)
    .sort(
      (a, b) =>
        tokenScore(nodeHay(b), tokens) - tokenScore(nodeHay(a), tokens) ||
        a.name.localeCompare(b.name),
    );
  for (const node of ranked) push(node.name, node.evidence);
  return lines;
}

function briefDecisions(doc: BrainDocument, tokens: string[]): string[] {
  return doc.memories
    .filter((row) => row.kind === "decision" && isLiveBrainMemory(row))
    .map((row) => ({ claim: row.claim.trim(), score: tokenScore(row.claim, tokens) }))
    .filter((row) => row.claim && row.score > 0)
    .sort((a, b) => b.score - a.score || a.claim.localeCompare(b.claim))
    .slice(0, 4)
    .map((row) => row.claim);
}

export function brainMcpTools(): Array<{
  name: string;
  description: string;
  inputSchema: ExtraToolDef["parameters"];
}> {
  return [
    {
      name: ORIENT_TOOL.name,
      description: ORIENT_TOOL.description,
      inputSchema: ORIENT_TOOL.parameters,
    },
    {
      name: SEARCH_KNOWLEDGE_TOOL.name,
      description: SEARCH_KNOWLEDGE_TOOL.description,
      inputSchema: SEARCH_KNOWLEDGE_TOOL.parameters,
    },
    {
      name: "remember",
      description:
        "Save a durable conclusion into the Locus brain. Send the text; the distiller files it. Do not store secrets.",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "The thing to remember." },
          repo: {
            type: "string",
            description:
              "Repo URL or folder path it applies to. Leave out when it applies everywhere.",
          },
          action: {
            type: "string",
            description: "Optional. add is the default for this MCP tool.",
          },
        },
        required: ["text"],
      },
    },
  ];
}

export function formatFindEntities(result: { status: string; matches: BrainNode[] }): string {
  if (!result.matches.length) return "No matches.";
  return result.matches
    .map((row) => {
      const bits = [row.type, row.id, row.name];
      if (row.description) bits.push("—", row.description);
      if (row.evidence) bits.push(`[${row.evidence}]`);
      return bits.join(" ");
    })
    .join("\n");
}

function typeOk(row: BrainNode, type?: string): boolean {
  if (!type?.trim()) return true;
  return row.type.toLowerCase() === type.trim().toLowerCase();
}

function entityMatches(row: BrainNode, q: string): boolean {
  const tokens = tokenize(q);
  if (!tokens.length) return false;
  const hay =
    `${row.id} ${row.name} ${row.aliases?.join(" ") ?? ""} ${row.description ?? ""} ${row.evidence ?? ""}`.toLowerCase();
  return tokens.every((token) => hay.includes(token));
}

function tokenize(q: string): string[] {
  return q
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

function scoreHay(hay: string, tokens: string[]): number {
  const lower = hay.toLowerCase();
  let n = 0;
  for (const token of tokens) {
    if (lower.includes(token)) n += 1;
  }
  return n === 0 ? 0 : n / tokens.length;
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const next = value.trim();
    if (!next) continue;
    const key = next.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(next);
  }
  return out.slice(0, 12);
}

export function stampBrain(
  doc: BrainDocument,
  patch: Partial<
    Pick<BrainDocument, "nodes" | "edges" | "memories" | "corpus" | "repos" | "activity">
  >,
  actor: string,
  verb: string,
  detail: string,
  at: string,
): BrainDocument {
  return {
    ...doc,
    ...patch,
    journal: [...doc.journal, { at, verb, actor, detail }].slice(-2000),
    updatedAt: at,
  };
}

function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}
