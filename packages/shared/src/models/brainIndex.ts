import {
  brainNodeId,
  brainNodeMatchesIndexedRepo,
  stampBrain,
  type BrainConfidence,
  type BrainDocument,
  type BrainEdge,
  type BrainEdgeType,
  type BrainIndexedRepo,
  type BrainNode,
  type BrainNodeType,
} from "./brain.js";

/** Bump when extraction changes, so existing indexes ask for a re-index. */
export const BRAIN_INDEX_VERSION = 2;

export interface ExtractedClaim {
  type: BrainNodeType;
  name: string;
  aliases?: string[];
  description?: string;
  evidence?: string;
  confidence?: BrainConfidence;
  /** Route only: the package it belongs to. */
  owns?: string;
  /** Package only: other packages in this repo it depends on. */
  uses?: string[];
}

type SourceFile = { path: string; text: string };

const TEST_PATH =
  /(?:^|\/)(?:__tests__|__mocks__|__fixtures__|tests?|specs?|e2e|fixtures?|testdata)\/|\.(?:test|spec|e2e|stories|bench)\.[a-z]+$|_(?:test|spec)\.(?:go|py|rb)$|(?:^|\/)(?:test_[^/]*|conftest)\.py$/i;

/** Tests declare throwaway routes and packages, so they are not evidence of real ones. */
export function isBrainTestPath(path: string): boolean {
  return TEST_PATH.test(path);
}

const MANIFEST = /(?:^|\/)(?:package\.json|go\.mod|pyproject\.toml|Cargo\.toml)$/;
const COMPOSE = /(?:^|\/)(?:docker-)?compose\.ya?ml$/i;
const ROUTE_SOURCE = /\.(?:tsx?|jsx?|mjs|cjs|py|go|rb)$/i;

/** Files the extractor can learn something from. */
export function isBrainSourcePath(path: string): boolean {
  if (isBrainTestPath(path)) return false;
  return MANIFEST.test(path) || COMPOSE.test(path) || ROUTE_SOURCE.test(path);
}

interface Manifest {
  dir: string;
  path: string;
  name: string;
  description?: string;
  deps: string[];
  workspaces: boolean;
}

function readManifest(file: SourceFile): Manifest | undefined {
  if (!MANIFEST.test(file.path)) return undefined;
  const dir = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
  const base = { dir, path: file.path, deps: [], workspaces: false };
  if (file.path.endsWith("package.json")) {
    try {
      const json = JSON.parse(file.text) as Record<string, unknown>;
      const name = typeof json.name === "string" ? json.name.trim() : "";
      if (!name) return undefined;
      const deps = ["dependencies", "peerDependencies", "optionalDependencies"].flatMap((key) =>
        json[key] && typeof json[key] === "object" ? Object.keys(json[key]) : [],
      );
      return {
        ...base,
        name,
        description:
          typeof json.description === "string" ? json.description.trim() || undefined : undefined,
        deps,
        workspaces: Boolean(json.workspaces),
      };
    } catch {
      return undefined;
    }
  }
  if (file.path.endsWith("go.mod")) {
    const name = file.text.match(/^module\s+(\S+)/m)?.[1];
    const deps = [...file.text.matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/\S+)\s+v/gm)].map(
      (row) => row[1]!,
    );
    return name ? { ...base, name, deps } : undefined;
  }
  const section = file.text.match(
    /^\[(?:package|project|tool\.poetry)\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m,
  )?.[1];
  const name = section?.match(/^name\s*=\s*["']([^"']+)["']/m)?.[1];
  if (!name) return undefined;
  return {
    ...base,
    name,
    description: section?.match(/^description\s*=\s*["']([^"']+)["']/m)?.[1],
  };
}

/** The package whose folder holds a file: the deepest manifest above it. */
function ownerOf(path: string, manifests: Manifest[]): Manifest | undefined {
  let best: Manifest | undefined;
  for (const row of manifests) {
    if (row.dir && !path.startsWith(`${row.dir}/`)) continue;
    if (!best || row.dir.length > best.dir.length) best = row;
  }
  return best;
}

export function extractBrainClaims(
  files: SourceFile[],
  opts: { repo?: string; name?: string } = {},
): ExtractedClaim[] {
  const claims: ExtractedClaim[] = [];
  const at = (path: string, line: number) => `${opts.repo ? `${opts.repo}:` : ""}${path}:${line}`;
  const sources = files.filter((row) => !isBrainTestPath(row.path));
  const byName = new Map<string, Manifest>();
  for (const manifest of sources
    .map(readManifest)
    .filter((row): row is Manifest => Boolean(row))
    .sort((a, b) => a.dir.length - b.dir.length || a.path.localeCompare(b.path))) {
    if (!byName.has(manifest.name)) byName.set(manifest.name, manifest);
  }
  const manifests = [...byName.values()];
  for (const row of manifests) {
    const uses = row.deps.filter((dep) => dep !== row.name && byName.has(dep));
    claims.push({
      // The root of a workspace holds packages; it is not one of them.
      type: row.workspaces && manifests.length > 1 ? "Repository" : "Service",
      name: row.name,
      description: row.description,
      evidence: at(row.path, 1),
      confidence: "high",
      ...(uses.length ? { uses: [...new Set(uses)] } : {}),
    });
  }
  const routes: ExtractedClaim[] = [];
  for (const file of sources) {
    const owner = ownerOf(file.path, manifests)?.name ?? opts.name;
    for (const route of extractHttpRoutes(file.path, file.text)) {
      routes.push({
        type: "APIEndpoint",
        name: `${route.method} ${route.path}`,
        evidence: at(file.path, route.line),
        confidence: "high",
        owns: owner,
      });
    }
    for (const service of extractComposeServices(file.path, file.text)) {
      if (byName.has(service.name)) continue;
      claims.push({
        type: "Service",
        name: service.name,
        evidence: at(file.path, service.line),
        confidence: "medium",
      });
    }
  }
  if (!manifests.length && opts.name && routes.length) {
    claims.push({ type: "Service", name: opts.name, confidence: "low" });
  }
  return [...claims, ...routes];
}

interface RoutePattern {
  re: RegExp;
  method: (match: RegExpExecArray) => string;
  path: number;
  /** The framework allows routes without a leading slash. */
  bare?: boolean;
}

const verb = (match: RegExpExecArray) => match[1]!.toUpperCase();

const JS_ROUTES: RoutePattern[] = [
  {
    // Express / Fastify / Hono
    re: /\b(?:app|router|r|fastify|server)\.(get|post|put|patch|delete|options|head|all)\(\s*["'`]([^"'`]+)["'`]/gi,
    method: verb,
    path: 2,
  },
];

const ROUTES: Array<{ ext: RegExp; patterns: RoutePattern[] }> = [
  { ext: /\.(?:tsx?|jsx?|mjs|cjs)$/i, patterns: JS_ROUTES },
  {
    ext: /\.py$/i,
    patterns: [
      {
        // Flask / FastAPI decorators
        re: /@\w+\.(get|post|put|patch|delete|options|head|route)\(\s*["']([^"']+)["']/gi,
        method: (match) => (verb(match) === "ROUTE" ? "GET" : verb(match)),
        path: 2,
      },
      {
        // Django
        re: /\b(?:path|re_path|url)\(\s*r?["']([^"']+)["']/g,
        method: () => "GET",
        path: 1,
        bare: true,
      },
    ],
  },
  {
    ext: /\.rb$/i,
    patterns: [
      {
        re: /^\s*(get|post|put|patch|delete)\s+["']([^"']+)["']/gim,
        method: verb,
        path: 2,
        bare: true,
      },
    ],
  },
  {
    ext: /\.go$/i,
    patterns: [
      {
        // chi / net/http
        re: /\.(Get|Post|Put|Patch|Delete|HandleFunc|Handle)\(\s*"([^"]+)"/g,
        method: (match) => (/^Handle/.test(match[1]!) ? "GET" : verb(match)),
        path: 2,
      },
      { re: /\.Method\(\s*"([A-Z]+)"\s*,\s*"([^"]+)"/g, method: verb, path: 2 },
    ],
  },
];

const ROUTES_PER_FILE = 500;

export function extractHttpRoutes(
  path: string,
  text: string,
): Array<{ method: string; path: string; line: number }> {
  const patterns = ROUTES.find((row) => row.ext.test(path))?.patterns;
  if (!patterns) return [];
  const out: Array<{ method: string; path: string; line: number }> = [];
  for (const pattern of patterns) {
    let line = 1;
    let cursor = 0;
    for (const match of text.matchAll(pattern.re)) {
      let method = pattern.method(match);
      let route = match[pattern.path]!.trim();
      // Go 1.22 puts the method in the pattern: HandleFunc("POST /items", …)
      const inline = route.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)$/);
      if (inline) {
        method = inline[1]!;
        route = inline[2]!;
      }
      if (!route.startsWith("/")) {
        if (!pattern.bare || !route) continue;
        route = `/${route}`;
      }
      if (/\$\{|[*(\s]/.test(route)) continue;
      for (; cursor < match.index; cursor += 1) if (text[cursor] === "\n") line += 1;
      out.push({ method, path: route, line });
      if (out.length >= ROUTES_PER_FILE) return out;
    }
  }
  return out;
}

export function extractComposeServices(
  path: string,
  text: string,
): Array<{ name: string; line: number }> {
  if (!COMPOSE.test(path)) return [];
  const out: Array<{ name: string; line: number }> = [];
  let inServices = false;
  for (const [i, line] of text.split("\n").entries()) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (inServices && /^[^\s#]/.test(line)) break;
    const hit = inServices ? line.match(/^ {2}([A-Za-z0-9._-]+):\s*$/) : null;
    if (hit?.[1]) out.push({ name: hit[1], line: i + 1 });
  }
  return out.slice(0, 40);
}

const isIndexer = (actor: string) => actor.startsWith("indexer");

/**
 * Replace everything the indexer knows about one checkout with a fresh extraction.
 * Routes and packages that are gone leave the graph. What people marked as wrong stays marked.
 */
export function applyBrainIndex(
  doc: BrainDocument,
  input: {
    repo: BrainIndexedRepo;
    scope: string;
    claims: ExtractedClaim[];
    actor: string;
  },
  at = new Date().toISOString(),
): { doc: BrainDocument; added: number; removed: number } {
  const mine = (row: BrainNode) =>
    isIndexer(row.createdBy) && brainNodeMatchesIndexedRepo(row, input.repo);
  const before = new Map<string, BrainNode>();
  const nodes = new Map<string, BrainNode>();
  const key = (type: string, name: string) => `${type}|${name.toLowerCase()}`;
  for (const row of doc.nodes) {
    if (mine(row)) before.set(key(row.type, row.name), row);
    else nodes.set(row.id, row);
  }
  const taken = new Set([...before.values()].map((row) => row.id));
  const ids = new Map<string, string>();
  let added = 0;
  for (const claim of input.claims) {
    const claimKey = key(claim.type, claim.name);
    if (ids.has(claimKey)) continue;
    const old = before.get(claimKey);
    const id =
      old && !nodes.has(old.id)
        ? old.id
        : brainNodeId((want) => nodes.get(want), claim.type, claim.name, input.scope);
    if (!taken.has(id)) added += 1;
    ids.set(claimKey, id);
    nodes.set(id, {
      id,
      type: claim.type,
      name: claim.name,
      aliases: old?.aliases,
      description: claim.description ?? (old?.wrong ? old.description : undefined),
      evidence: claim.evidence,
      confidence: old?.wrong ? "low" : (claim.confidence ?? "medium"),
      repo: input.scope,
      ...(old?.wrong ? { wrong: true } : {}),
      createdBy: old?.createdBy ?? input.actor,
      updatedBy: input.actor,
      createdAt: old?.createdAt ?? at,
      updatedAt: at,
    });
  }
  const kept = new Set(ids.values());
  const gone = new Set([...taken].filter((id) => !kept.has(id) && !nodes.has(id)));

  const edges = new Map<string, BrainEdge>();
  for (const row of doc.edges) {
    const rebuilt = isIndexer(row.createdBy) && (taken.has(row.from) || taken.has(row.to));
    if (!rebuilt && !gone.has(row.from) && !gone.has(row.to)) edges.set(row.id, row);
  }
  const packageId = (name: string) =>
    ids.get(key("Service", name)) ?? ids.get(key("Repository", name));
  const link = (type: BrainEdgeType, from: string | undefined, to: string, evidence?: string) => {
    if (!from || from === to) return;
    const id = `${type}:${from}>${to}`;
    edges.set(id, {
      id,
      type,
      from,
      to,
      evidence,
      confidence: "high",
      createdBy: input.actor,
      createdAt: at,
    });
  };
  const root = input.claims.find((row) => row.type === "Repository");
  for (const claim of input.claims) {
    const id = ids.get(key(claim.type, claim.name))!;
    if (claim.type === "APIEndpoint" && claim.owns)
      link("OWNS", packageId(claim.owns), id, claim.evidence);
    if (claim.type === "Service" && root) link("OWNS", packageId(root.name), id, claim.evidence);
    for (const used of claim.uses ?? []) {
      const to = packageId(used);
      if (to) link("USES", id, to, claim.evidence);
    }
  }

  const corrections = (doc.corrections ?? []).map((row) =>
    row.status === "open" && !row.memoryId && row.nodeId && gone.has(row.nodeId)
      ? { ...row, status: "dismissed" as const, resolvedAt: at }
      : row,
  );
  const repos = [
    ...doc.repos.filter(
      (row) =>
        row.path !== input.repo.path &&
        !(row.url && brainNodeMatchesIndexedRepo({ repo: row.url }, input.repo)),
    ),
    input.repo,
  ];
  return {
    doc: stampBrain(
      { ...doc, corrections },
      { nodes: [...nodes.values()], edges: [...edges.values()], repos },
      input.actor,
      "index",
      `${input.scope} +${added} -${gone.size}`,
      at,
    ),
    added,
    removed: gone.size,
  };
}

/** Forget one checkout: its indexed claims and its entry. Memories stay. */
export function removeBrainRepo(
  doc: BrainDocument,
  repo: BrainIndexedRepo,
  at = new Date().toISOString(),
): BrainDocument {
  const cleared = applyBrainIndex(doc, { repo, scope: "", claims: [], actor: "operator" }, at).doc;
  return { ...cleared, repos: cleared.repos.filter((row) => row !== repo) };
}
