import { useEffect, useMemo, useState } from "react";
import {
  brainEvidencePath,
  brainIndexedRepoKey,
  brainIndexedRepoLabel,
  brainRoutePrefix,
  filterBrainGraph,
  type BrainDocument,
  type BrainIndexedRepo,
  type BrainNode,
} from "@locus/shared";
import { BRAIN_MAP_CARD, layoutBrainMap } from "@/lib/brainMap";

/** At this many routes a package opens on its groups instead of one long list. */
const GROUP_AT = 24;

export function BrainMap(props: {
  doc: BrainDocument;
  repo: BrainIndexedRepo | null;
  selectedId?: string;
  onSelect: (nodeId: string | null) => void;
}) {
  const { doc, repo, onSelect } = props;
  const [openId, setOpenId] = useState<string | null>(null);
  const [prefix, setPrefix] = useState<string | null>(null);
  const repos = repo ? [repo] : doc.repos;
  const opened = openId ? doc.nodes.find((row) => row.id === openId) : undefined;
  useEffect(() => {
    setOpenId(null);
    setPrefix(null);
  }, [repo]);

  const routes = useMemo(() => {
    if (!openId) return [];
    const owned = new Set(
      doc.edges.filter((row) => row.type === "OWNS" && row.from === openId).map((row) => row.to),
    );
    return doc.nodes
      .filter((row) => owned.has(row.id) && row.type === "APIEndpoint" && !row.wrong)
      .sort((a, b) => a.name.replace(/^\S+/, "").localeCompare(b.name.replace(/^\S+/, "")));
  }, [doc, openId]);

  function open(node: BrainNode) {
    setPrefix(null);
    setOpenId(node.id);
    onSelect(node.id);
  }

  if (opened) {
    const groups = new Map<string, BrainNode[]>();
    for (const row of routes) {
      const key = brainRoutePrefix(row.name);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const grouped = prefix === null && routes.length > GROUP_AT && groups.size > 1;
    const listed = prefix === null ? routes : (groups.get(prefix) ?? []);
    return (
      <div className="brain-map">
        <nav className="brain-crumbs" aria-label="Map">
          <button
            type="button"
            className="brain-link"
            onClick={() => {
              setOpenId(null);
              onSelect(null);
            }}
          >
            All packages
          </button>
          <span aria-hidden>/</span>
          {prefix === null ? (
            <span aria-current="page">{opened.name}</span>
          ) : (
            <>
              <button type="button" className="brain-link" onClick={() => setPrefix(null)}>
                {opened.name}
              </button>
              <span aria-hidden>/</span>
              <span aria-current="page">{prefix}</span>
            </>
          )}
        </nav>
        {routes.length === 0 ? <p className="hint">This package has no API routes.</p> : null}
        {grouped ? (
          <div className="brain-map-groups">
            {[...groups]
              .sort((a, b) => b[1].length - a[1].length)
              .map(([key, rows]) => (
                <button
                  key={key}
                  type="button"
                  className="brain-map-group"
                  onClick={() => setPrefix(key)}
                >
                  <strong>{key}</strong>
                  <span>
                    {rows.length} {rows.length === 1 ? "route" : "routes"}
                  </span>
                </button>
              ))}
          </div>
        ) : (
          <div className="brain-map-routes">
            {listed.map((row) => (
              <button
                key={row.id}
                type="button"
                className={`brain-item${props.selectedId === row.id ? " on" : ""}`}
                onClick={() => onSelect(row.id)}
              >
                <span className="brain-item-text">{row.name}</span>
                <span className="brain-item-meta">
                  <span className="brain-item-detail">{brainEvidencePath(row)}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="brain-map" data-testid="brain-map">
      {repos.length === 0 ? (
        <p className="hint">Index a repo to see how its packages fit together.</p>
      ) : (
        <p className="hint">
          Each package sits to the left of the ones it uses, with only direct links drawn. Open one
          to see its routes.
        </p>
      )}
      {repos.map((row) => (
        <RepoMap
          key={brainIndexedRepoKey(row)}
          doc={doc}
          repo={row}
          selectedId={props.selectedId}
          onOpen={open}
        />
      ))}
    </div>
  );
}

function RepoMap(props: {
  doc: BrainDocument;
  repo: BrainIndexedRepo;
  selectedId?: string;
  onOpen: (node: BrainNode) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const layout = useMemo(() => {
    const graph = filterBrainGraph(props.doc, props.repo);
    return layoutBrainMap(graph.nodes, graph.edges);
  }, [props.doc, props.repo]);
  const focus = hover ?? props.selectedId;
  const near = new Set(
    layout.links.flatMap((row) =>
      row.from === focus || row.to === focus ? [row.from, row.to] : [],
    ),
  );
  return (
    <section className="brain-map-repo">
      <h3>{brainIndexedRepoLabel(props.repo)}</h3>
      {layout.cards.length === 0 ? <p className="hint">No packages found.</p> : null}
      <div className="brain-map-scroll">
        <div className="brain-map-stage" style={{ width: layout.width, height: layout.height }}>
          <svg width={layout.width} height={layout.height} aria-hidden>
            {layout.links.map((row) => (
              <path
                key={row.id}
                d={row.path}
                className={`brain-map-link${row.from === focus || row.to === focus ? " on" : near.size ? " dim" : ""}`}
              />
            ))}
          </svg>
          {layout.cards.map((card) => (
            <button
              key={card.node.id}
              type="button"
              className={`brain-map-card${near.size && !near.has(card.node.id) ? " dim" : ""}${props.selectedId === card.node.id ? " on" : ""}`}
              style={{
                left: card.x,
                top: card.y,
                width: BRAIN_MAP_CARD.width,
                height: BRAIN_MAP_CARD.height,
              }}
              title={card.node.description ?? card.node.name}
              onMouseEnter={() => setHover(card.node.id)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(card.node.id)}
              onBlur={() => setHover(null)}
              onClick={() => props.onOpen(card.node)}
            >
              <strong>{card.node.name}</strong>
              <span>
                {card.routes
                  ? `${card.routes} ${card.routes === 1 ? "route" : "routes"}`
                  : "No routes"}
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
