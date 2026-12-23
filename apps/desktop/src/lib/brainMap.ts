import type { BrainEdge, BrainNode } from "@locus/shared";

export const BRAIN_MAP_CARD = { width: 192, height: 62, gapX: 64, gapY: 14 };

export interface BrainMapCard {
  node: BrainNode;
  x: number;
  y: number;
  routes: number;
}

export interface BrainMapLayout {
  cards: BrainMapCard[];
  links: Array<{ id: string; from: string; to: string; path: string }>;
  width: number;
  height: number;
}

/**
 * Packages in columns, each to the left of everything it uses. What everyone depends on ends
 * up on the right.
 */
export function layoutBrainMap(nodes: BrainNode[], edges: BrainEdge[]): BrainMapLayout {
  const packages = nodes.filter((row) => row.type === "Service" && !row.wrong);
  const ids = new Set(packages.map((row) => row.id));
  const links = edges.filter((row) => row.type !== "OWNS" && ids.has(row.from) && ids.has(row.to));
  const routes = new Map<string, number>();
  const apis = new Set(
    nodes.filter((row) => row.type === "APIEndpoint" && !row.wrong).map((r) => r.id),
  );
  for (const edge of edges) {
    if (edge.type === "OWNS" && apis.has(edge.to))
      routes.set(edge.from, (routes.get(edge.from) ?? 0) + 1);
  }
  const usedBy = new Map<string, string[]>();
  for (const edge of links) usedBy.set(edge.to, [...(usedBy.get(edge.to) ?? []), edge.from]);
  const column = new Map<string, number>();
  const columnOf = (id: string, path: Set<string>): number => {
    const known = column.get(id);
    if (known !== undefined) return known;
    // Packages that use each other share a column rather than chase each other rightwards.
    if (path.has(id)) return 0;
    const seen = new Set(path).add(id);
    const at = Math.max(0, ...(usedBy.get(id) ?? []).map((from) => columnOf(from, seen) + 1));
    column.set(id, at);
    return at;
  };
  for (const row of packages) columnOf(row.id, new Set());

  const columns: BrainNode[][] = [];
  for (const row of packages) (columns[column.get(row.id)!] ??= []).push(row);
  const { width, height, gapX, gapY } = BRAIN_MAP_CARD;
  const rows = Math.max(0, ...columns.map((col) => col?.length ?? 0));
  const total = Math.max(0, rows * (height + gapY) - gapY);
  const cards: BrainMapCard[] = [];
  let used = 0;
  for (const col of columns) {
    if (!col) continue;
    const top = (total - (col.length * (height + gapY) - gapY)) / 2;
    col
      .sort(
        (a, b) => (routes.get(b.id) ?? 0) - (routes.get(a.id) ?? 0) || a.name.localeCompare(b.name),
      )
      .forEach((node, i) => {
        cards.push({
          node,
          x: used * (width + gapX),
          y: top + i * (height + gapY),
          routes: routes.get(node.id) ?? 0,
        });
      });
    used += 1;
  }
  // A link that only repeats a longer route through other packages is noise here. The details
  // of each package still list everything it uses.
  const next = new Map<string, string[]>();
  for (const edge of links) {
    if (column.get(edge.to)! > column.get(edge.from)!)
      next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to]);
  }
  const reached = new Map<string, Set<string>>();
  const reach = (id: string): Set<string> => {
    const known = reached.get(id);
    if (known) return known;
    const all = new Set<string>();
    for (const to of next.get(id) ?? []) {
      all.add(to);
      for (const further of reach(to)) all.add(further);
    }
    reached.set(id, all);
    return all;
  };
  const direct = links.filter(
    (edge) =>
      !(next.get(edge.from) ?? []).some((via) => via !== edge.to && reach(via).has(edge.to)),
  );
  const at = new Map(cards.map((card) => [card.node.id, card]));
  return {
    cards,
    links: direct.map((edge) => {
      const from = at.get(edge.from)!;
      const to = at.get(edge.to)!;
      const x1 = from.x + width;
      const y1 = from.y + height / 2;
      const y2 = to.y + height / 2;
      const bend = Math.max(gapX / 2, (to.x - x1) / 2);
      return {
        id: edge.id,
        from: edge.from,
        to: edge.to,
        path: `M${x1},${y1} C${x1 + bend},${y1} ${to.x - bend},${y2} ${to.x},${y2}`,
      };
    }),
    width: Math.max(0, used * (width + gapX) - gapX),
    height: total,
  };
}
