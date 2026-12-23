import {
  brainEvidencePath,
  brainIndexedRepoKey,
  brainIndexedRepoLabel,
  brainNodeMatchesIndexedRepo,
  brainRoutePrefix,
  brainScopeLabel,
  isLiveBrainMemory,
  normalizeBrainScopeKey,
  openBrainConflicts,
  openBrainCorrections,
  type BrainCorpusRow,
  type BrainCorrection,
  type BrainDocument,
  type BrainIndexedRepo,
  type BrainMemory,
  type BrainNode,
} from "@locus/shared";

export type BrainFilter = "all" | "memories" | "packages" | "apis" | "changed";

export interface BrainRouteGroup {
  prefix: string;
  routes: BrainNode[];
}

export interface BrainGroup {
  id: string;
  label: string;
  memories: BrainMemory[];
  packages: BrainNode[];
  routes: BrainRouteGroup[];
}

export function brainScopeTag(repo: BrainIndexedRepo | null): string | undefined {
  return repo?.url?.trim() || repo?.path?.trim() || undefined;
}

export function findBrainRepo(doc: BrainDocument, key: string | null): BrainIndexedRepo | null {
  return key == null ? null : (doc.repos.find((row) => brainIndexedRepoKey(row) === key) ?? null);
}

/** A row belongs to the open scope when it is untagged, or tagged with that repo. */
export function inBrainScope(row: { repo?: string }, repo: BrainIndexedRepo | null): boolean {
  return !repo || !row.repo || brainNodeMatchesIndexedRepo(row, repo);
}

const MANIFEST = /(?:package\.json|go\.mod|pyproject\.toml|Cargo\.toml)(?::\d+)?$/;

export function brainNodeKind(node: BrainNode): string {
  if (node.type === "APIEndpoint") return "API";
  if (node.type === "Repository") return "Repo";
  if (node.type !== "Service") return node.type;
  return MANIFEST.test(node.evidence ?? "") ? "Package" : "Service";
}

export function brainMemorySource(row: BrainMemory): string {
  if (row.origin === "compare") return "From the attempt you picked in Compare";
  if (row.source === "user_stated") return "Saved by you";
  if (row.source === "agent") return "Saved by an agent";
  if (row.source === "indexer") return "Found while indexing";
  return "Learned from a session";
}

/** Memories in use, grouped by repo with the ones for every repo first. */
export function brainGroups(
  doc: BrainDocument,
  repo: BrainIndexedRepo | null,
  filter: BrainFilter = "all",
): BrainGroup[] {
  const groups = new Map<string, BrainGroup>();
  const labels = new Map<string, { id: string; label: string }>();
  for (const row of doc.repos) {
    const named = { id: brainIndexedRepoKey(row), label: brainIndexedRepoLabel(row) };
    for (const tag of [row.url, row.path]) if (tag) labels.set(normalizeBrainScopeKey(tag), named);
  }
  const groupFor = (tag?: string): BrainGroup => {
    const scope = tag ? normalizeBrainScopeKey(tag) : "";
    const named = tag
      ? (labels.get(scope) ?? { id: scope, label: brainScopeLabel(tag) })
      : { id: "", label: "Every repo" };
    const known = groups.get(named.id);
    if (known) return known;
    const next: BrainGroup = { ...named, memories: [], packages: [], routes: [] };
    groups.set(named.id, next);
    return next;
  };
  if (filter === "all" || filter === "memories" || filter === "changed") {
    for (const row of doc.memories) {
      if (row.status === "pending" || !inBrainScope(row, repo)) continue;
      if (filter === "changed" && !row.staleFiles?.length) continue;
      groupFor(row.repo).memories.push(row);
    }
  }
  const prefixes = new Map<string, BrainRouteGroup>();
  for (const node of doc.nodes) {
    if (!inBrainScope(node, repo)) continue;
    if (node.type === "APIEndpoint") {
      if (filter !== "all" && filter !== "apis") continue;
      const group = groupFor(node.repo);
      const prefix = brainRoutePrefix(node.name);
      const key = `${group.id}|${prefix}`;
      const known = prefixes.get(key);
      if (known) known.routes.push(node);
      else {
        const next = { prefix, routes: [node] };
        prefixes.set(key, next);
        group.routes.push(next);
      }
    } else if (filter === "all" || filter === "packages") {
      groupFor(node.repo).packages.push(node);
    }
  }
  const newest = (row: BrainMemory) => row.updatedAt ?? row.createdAt;
  for (const group of groups.values()) {
    group.memories.sort(
      (a, b) =>
        Number(!isLiveBrainMemory(a)) - Number(!isLiveBrainMemory(b)) ||
        Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
        newest(b).localeCompare(newest(a)),
    );
    group.routes.sort((a, b) => a.prefix.localeCompare(b.prefix));
  }
  return [...groups.values()].sort(
    (a, b) => Number(Boolean(a.id)) - Number(Boolean(b.id)) || a.label.localeCompare(b.label),
  );
}

export type BrainHit =
  | { kind: "memory"; row: BrainMemory }
  | { kind: "node"; row: BrainNode }
  | { kind: "corpus"; row: BrainCorpusRow };

/**
 * Everything whose text has every word of the query, as typed. Unlike the agents' search this
 * shows unreviewed and wrong rows too, so people can find them and change their mind.
 */
export function searchBrainRows(
  doc: BrainDocument,
  query: string,
  repo: BrainIndexedRepo | null,
  filter: BrainFilter = "all",
): BrainHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: Array<{ hit: BrainHit; rank: number }> = [];
  const add = (hit: BrainHit, title: string, rest: string, base: number) => {
    const head = title.toLowerCase();
    const all = `${head} ${rest.toLowerCase()}`;
    if (!words.every((word) => all.includes(word))) return;
    hits.push({ hit, rank: base + (words.every((word) => head.includes(word)) ? 0 : 1) });
  };
  if (filter === "all" || filter === "memories" || filter === "changed") {
    for (const row of doc.memories) {
      if (!inBrainScope(row, repo)) continue;
      if (filter === "changed" && !row.staleFiles?.length) continue;
      add({ kind: "memory", row }, row.claim, row.kind, isLiveBrainMemory(row) ? 0 : 2);
    }
  }
  for (const row of doc.nodes) {
    const api = row.type === "APIEndpoint";
    if (filter !== "all" && filter !== (api ? "apis" : "packages")) continue;
    if (!inBrainScope(row, repo)) continue;
    const rest = `${row.description ?? ""} ${brainEvidencePath(row) ?? ""}`;
    add({ kind: "node", row }, row.name, rest, api ? 1 : 0.5);
  }
  if (filter === "all") {
    for (const row of doc.corpus) add({ kind: "corpus", row }, row.text, row.source, 3);
  }
  return hits.sort((a, b) => a.rank - b.rank).map((row) => row.hit);
}

export interface BrainReviewLists {
  /** `newer` disagrees with `older`. */
  conflicts: Array<{ newer: BrainMemory; older: BrainMemory }>;
  learned: BrainMemory[];
  flagged: Array<{ correction: BrainCorrection; memory?: BrainMemory; node?: BrainNode }>;
  changed: BrainMemory[];
  total: number;
}

export function brainReviewLists(
  doc: BrainDocument,
  repo: BrainIndexedRepo | null,
): BrainReviewLists {
  const memories = new Map(doc.memories.map((row) => [row.id, row]));
  const nodes = new Map(doc.nodes.map((row) => [row.id, row]));
  const pending = doc.memories.filter((row) => row.status === "pending" && inBrainScope(row, repo));
  const conflicts: BrainReviewLists["conflicts"] = [];
  const learned: BrainMemory[] = [];
  for (const newer of [
    ...pending,
    ...openBrainConflicts(doc).filter((row) => inBrainScope(row, repo)),
  ]) {
    const older = newer.conflictsWith ? memories.get(newer.conflictsWith) : undefined;
    if (older && isLiveBrainMemory(older)) conflicts.push({ newer, older });
    else if (newer.status === "pending") learned.push(newer);
  }
  const flagged = openBrainCorrections(doc)
    .map((correction) => ({
      correction,
      memory: correction.memoryId ? memories.get(correction.memoryId) : undefined,
      node: correction.nodeId ? nodes.get(correction.nodeId) : undefined,
    }))
    .filter((row) => inBrainScope(row.memory ?? row.node ?? {}, repo));
  const changed = doc.memories.filter(
    (row) => row.staleFiles?.length && isLiveBrainMemory(row) && inBrainScope(row, repo),
  );
  return {
    conflicts,
    learned: learned.reverse(),
    flagged,
    changed,
    total: conflicts.length + learned.length + flagged.length + changed.length,
  };
}

export interface BrainLinks {
  uses: BrainNode[];
  usedBy: BrainNode[];
  holds: BrainNode[];
  within: BrainNode[];
}

export function brainNodeLinks(doc: BrainDocument, id: string): BrainLinks {
  const nodes = new Map(doc.nodes.map((row) => [row.id, row]));
  const links: BrainLinks = { uses: [], usedBy: [], holds: [], within: [] };
  for (const edge of doc.edges) {
    const out = edge.from === id;
    if (!out && edge.to !== id) continue;
    const other = nodes.get(out ? edge.to : edge.from);
    if (!other) continue;
    const owns = edge.type === "OWNS";
    links[owns ? (out ? "holds" : "within") : out ? "uses" : "usedBy"].push(other);
  }
  return links;
}
