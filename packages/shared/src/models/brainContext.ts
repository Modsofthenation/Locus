import {
  brainEvidencePath,
  brainIndexedRepoLabel,
  isLiveBrainMemory,
  normalizeBrainScopeKey,
  type BrainDocument,
  type BrainMemory,
  type BrainNode,
} from "./brain.js";

/** Room for memories nobody pinned. Pinned ones are always sent. */
export const BRAIN_CONTEXT_MEMORY_CHARS = 5_000;
const CONTEXT_MEMORIES = 40;
const CONTEXT_PACKAGES = 24;
const CONTEXT_ROUTES = 32;

export interface BrainContextRow {
  id: string;
  reason: string;
}

export interface BrainAgentContext {
  /** Exactly what goes into the prompt. */
  text: string;
  /** Memories in the text, in order, and why each one is there. */
  sent: BrainContextRow[];
  /** Memories for this repo that are left out, and why. */
  held: BrainContextRow[];
}

/** The keys a repo goes by here: what the caller passed plus the matching checkout's. */
function scopeKeys(doc: BrainDocument, repo?: string): Set<string> {
  const keys = new Set<string>();
  const want = repo?.trim() ? normalizeBrainScopeKey(repo) : undefined;
  if (want) keys.add(want);
  const own = (row: BrainDocument["repos"][number]) =>
    [row.url, row.path].filter((tag): tag is string => Boolean(tag)).map(normalizeBrainScopeKey);
  // With a single indexed repo there is nothing to confuse it with.
  const indexed = want
    ? doc.repos.find((row) => own(row).includes(want))
    : doc.repos.length === 1
      ? doc.repos[0]
      : undefined;
  if (indexed) for (const tag of own(indexed)) keys.add(tag);
  return keys;
}

function whySent(row: BrainMemory): string {
  if (row.pinned) return "Always sent";
  if (row.source === "user_stated") return "You saved it";
  if (row.source === "agent") return "An agent saved it";
  if (row.evidenceCount >= 2) return `Came up ${row.evidenceCount} times`;
  return `Learned ${row.kind}`;
}

/** Strong enough to send without being asked for. The rest is found by search. */
export function memoryEntersOrient(row: BrainMemory): boolean {
  if (!isLiveBrainMemory(row)) return false;
  if (row.pinned || row.source === "user_stated") return true;
  if (row.ambient && row.evidenceCount >= 1) return true;
  return row.evidenceCount >= 2;
}

/** `/api/sessions/:id/chat` files under `/api/sessions`. */
export function brainRoutePrefix(name: string): string {
  const path = name.replace(/^[A-Z]+\s+/, "");
  const parts = path.split("/").filter(Boolean);
  const fixed: string[] = [];
  for (const part of parts) {
    if (/^[:{<[]/.test(part) || fixed.length >= 2) break;
    fixed.push(part);
  }
  return `/${fixed.join("/")}`;
}

function packageLine(row: BrainNode): string {
  const where = brainEvidencePath(row);
  return `- ${row.name}${row.description ? ` — ${row.description}` : ""}${where ? ` (${where})` : ""}`;
}

/** What an agent on `repo` gets from the Brain, and why. */
export function brainAgentContext(doc: BrainDocument, repo?: string): BrainAgentContext {
  if (!doc.nodes.length && !doc.memories.length) {
    return {
      text: [
        "# Brain",
        "Empty brain — index a repo in Brain (or `locus brain build`) to list its packages and APIs.",
        "Call search_knowledge for distilled memory. Grep remains the source of truth for the tree.",
      ].join("\n"),
      sent: [],
      held: [],
    };
  }
  const keys = scopeKeys(doc, repo);
  const here = (tag?: string) => !tag || keys.has(normalizeBrainScopeKey(tag));
  const nodes = doc.nodes.filter((row) => !row.wrong && here(row.repo));
  const packages = nodes.filter((row) => row.type === "Service");
  const routes = nodes.filter((row) => row.type === "APIEndpoint");
  const memories = doc.memories.filter((row) => here(row.repo));

  const sent: BrainContextRow[] = [];
  const held: BrainContextRow[] = [];
  const lines: string[] = [];
  const overruled = new Set(
    memories
      .filter((row) => row.conflictsWith && isLiveBrainMemory(row))
      .map((r) => r.conflictsWith),
  );
  const newest = (row: BrainMemory) => row.updatedAt ?? row.createdAt;
  const ordered = memories
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        Number(Boolean(b.row.pinned)) - Number(Boolean(a.row.pinned)) ||
        newest(b.row).localeCompare(newest(a.row)) ||
        b.i - a.i,
    );
  let room = BRAIN_CONTEXT_MEMORY_CHARS;
  let count = 0;
  for (const { row } of ordered) {
    const hold = (reason: string) => held.push({ id: row.id, reason });
    if (row.status === "pending") hold("Waiting for review");
    else if (row.contradictionCount > 0) hold("Marked as wrong");
    else if (overruled.has(row.id)) hold("A newer memory says the opposite");
    else if (!memoryEntersOrient(row)) hold("Seen once, so agents only find it by search");
    else {
      const line = `- ${row.claim}${row.staleFiles?.length ? " (its source files changed since; verify)" : ""} [${row.id}]`;
      if (!row.pinned && (count >= CONTEXT_MEMORIES || line.length > room)) {
        hold("No room left; newer memories went first");
        continue;
      }
      if (!row.pinned) {
        room -= line.length;
        count += 1;
      }
      lines.push(line);
      sent.push({ id: row.id, reason: whySent(row) });
    }
  }

  const out = ["# Brain"];
  if (!keys.size && doc.repos.length > 1) {
    out.push(
      `Several repos are indexed: ${doc.repos.map(brainIndexedRepoLabel).join(", ")}. Call orient with repo to read one.`,
    );
  } else {
    out.push(
      `${packages.length} packages · ${routes.length} API routes · ${lines.length} memories for this repo`,
    );
  }
  if (lines.length) out.push("", "## Memory", ...lines);
  if (packages.length) {
    out.push("", "## Packages and services");
    out.push(...packages.slice(0, CONTEXT_PACKAGES).map(packageLine));
    if (packages.length > CONTEXT_PACKAGES)
      out.push(`- … ${packages.length - CONTEXT_PACKAGES} more (find_entity)`);
  }
  if (routes.length) {
    out.push("", "## APIs");
    if (routes.length <= CONTEXT_ROUTES) {
      for (const row of routes) {
        const where = brainEvidencePath(row);
        out.push(`- ${row.name}${where ? ` (${where})` : ""}`);
      }
    } else {
      const groups = new Map<string, number>();
      for (const row of routes) {
        const prefix = brainRoutePrefix(row.name);
        groups.set(prefix, (groups.get(prefix) ?? 0) + 1);
      }
      const ranked = [...groups].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      for (const [prefix, n] of ranked.slice(0, CONTEXT_ROUTES))
        out.push(`- ${prefix} — ${n} ${n === 1 ? "route" : "routes"}`);
      if (ranked.length > CONTEXT_ROUTES)
        out.push(`- … ${ranked.length - CONTEXT_ROUTES} more prefixes`);
    }
  }
  out.push(
    "",
    "Call find_entity / search_knowledge to pull more. Grep the tree to verify. Flag anything wrong with correct_graph.",
  );
  return { text: out.join("\n"), sent, held };
}

export function renderOrientDoc(doc: BrainDocument, repo?: string): string {
  return brainAgentContext(doc, repo).text;
}
