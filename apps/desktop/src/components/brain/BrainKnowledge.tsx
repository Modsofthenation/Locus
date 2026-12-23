import { useMemo, useState } from "react";
import {
  brainEvidencePath,
  brainScopeLabel,
  openBrainConflicts,
  type BrainDocument,
  type BrainIndexedRepo,
  type BrainMemory,
  type BrainNode,
} from "@locus/shared";
import { IconChevron, IconPin } from "@/components/layout/Icons";
import { SearchField } from "@/components/layout/SearchField";
import { FilterChips } from "@/components/layout/sidebar/FilterChips";
import {
  brainGroups,
  brainNodeKind,
  searchBrainRows,
  type BrainFilter,
} from "@/lib/brainKnowledge";
import { KIND_LABEL } from "./BrainDetail";

export type BrainSelection = { kind: "preview" | "memory" | "node" | "corpus"; id: string } | null;

const HITS_SHOWN = 100;

function badge(row: BrainMemory, disputed: ReadonlySet<string>): string | undefined {
  if (row.status === "pending") return "To review";
  if (row.contradictionCount > 0) return "Wrong";
  if (disputed.has(row.id)) return "Disagrees with another";
  if (row.staleFiles?.length) return "Files changed";
  return undefined;
}

export function BrainKnowledge(props: {
  doc: BrainDocument;
  repo: BrainIndexedRepo | null;
  query: string;
  onQuery: (query: string) => void;
  selected: BrainSelection;
  onSelect: (next: BrainSelection) => void;
}) {
  const { doc, repo, query, selected, onSelect } = props;
  const [filter, setFilter] = useState<BrainFilter>("all");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(HITS_SHOWN);
  const searching = Boolean(query.trim());
  const groups = useMemo(() => brainGroups(doc, repo, filter), [doc, repo, filter]);
  const hits = useMemo(
    () => (searching ? searchBrainRows(doc, query, repo, filter) : []),
    [doc, query, repo, filter, searching],
  );
  const changed = useMemo(
    () => brainGroups(doc, repo, "changed").reduce((n, row) => n + row.memories.length, 0),
    [doc, repo],
  );

  const disputed = useMemo(
    () => new Set(openBrainConflicts(doc).flatMap((row) => [row.id, row.conflictsWith!])),
    [doc],
  );

  const isOn = (kind: string, id: string) => selected?.kind === kind && selected.id === id;
  const memoryRow = (row: BrainMemory, where?: string) => {
    const note = badge(row, disputed);
    return (
      <button
        key={row.id}
        type="button"
        className={`brain-item${isOn("memory", row.id) ? " on" : ""}${row.contradictionCount > 0 ? " is-wrong" : ""}`}
        aria-current={isOn("memory", row.id) || undefined}
        onClick={() => onSelect({ kind: "memory", id: row.id })}
      >
        <span className="brain-item-text">{row.claim}</span>
        <span className="brain-item-meta">
          {row.pinned ? (
            <span className="brain-item-pin" title="Always sent to agents">
              <IconPin filled />
              <span className="sr-only">Always sent</span>
            </span>
          ) : null}
          {note ? <span className="brain-badge">{note}</span> : null}
          <span>{KIND_LABEL[row.kind]}</span>
          {where ? <span>{where}</span> : null}
        </span>
      </button>
    );
  };
  const nodeRow = (row: BrainNode, where?: string) => (
    <button
      key={row.id}
      type="button"
      className={`brain-item${isOn("node", row.id) ? " on" : ""}${row.wrong ? " is-wrong" : ""}`}
      aria-current={isOn("node", row.id) || undefined}
      onClick={() => onSelect({ kind: "node", id: row.id })}
    >
      <span className="brain-item-text">{row.name}</span>
      <span className="brain-item-meta">
        {row.wrong ? <span className="brain-badge">Wrong</span> : null}
        <span>{brainNodeKind(row)}</span>
        <span className="brain-item-detail">{row.description || brainEvidencePath(row)}</span>
        {where ? <span>{where}</span> : null}
      </span>
    </button>
  );
  // With one repo in view its name on every row says nothing.
  const where = (tag?: string) => (repo || !tag ? undefined : brainScopeLabel(tag));

  return (
    <div className="brain-list" data-testid="brain-knowledge">
      <div className="brain-list-head">
        <SearchField
          className="search"
          placeholder="Search memories, packages, and APIs"
          aria-label="Search Brain"
          value={query}
          onChange={(e) => {
            setShown(HITS_SHOWN);
            props.onQuery(e.currentTarget.value);
          }}
        />
        <FilterChips<BrainFilter>
          label="Show"
          className="brain-chips"
          value={filter}
          options={[
            { value: "all", label: "All" },
            { value: "memories", label: "Memories" },
            { value: "packages", label: "Packages" },
            { value: "apis", label: "APIs" },
            ...(changed || filter === "changed"
              ? [{ value: "changed" as const, label: "Files changed", count: changed }]
              : []),
          ]}
          onChange={(next) => {
            setShown(HITS_SHOWN);
            setFilter(next);
          }}
        />
      </div>
      <div className="brain-list-body">
        {searching ? (
          <>
            <p className="hint" role="status">
              {hits.length === 0
                ? "No matches."
                : `${hits.length} ${hits.length === 1 ? "match" : "matches"}`}
            </p>
            {hits.slice(0, shown).map((hit) =>
              hit.kind === "memory" ? (
                memoryRow(hit.row, where(hit.row.repo))
              ) : hit.kind === "node" ? (
                nodeRow(hit.row, where(hit.row.repo))
              ) : (
                <button
                  key={hit.row.id}
                  type="button"
                  className={`brain-item${isOn("corpus", hit.row.id) ? " on" : ""}`}
                  onClick={() => onSelect({ kind: "corpus", id: hit.row.id })}
                >
                  <span className="brain-item-text">{hit.row.text}</span>
                  <span className="brain-item-meta">
                    <span>{hit.row.source}</span>
                  </span>
                </button>
              ),
            )}
            {hits.length > shown ? (
              <button
                type="button"
                className="btn small ghost"
                onClick={() => setShown(shown + HITS_SHOWN)}
              >
                Show more
              </button>
            ) : null}
          </>
        ) : (
          <>
            <button
              type="button"
              className={`brain-item brain-item-preview${!selected || selected.kind === "preview" ? " on" : ""}`}
              onClick={() => onSelect({ kind: "preview", id: "" })}
            >
              <span className="brain-item-text">What agents get</span>
              <span className="brain-item-meta">
                <span>The exact text Brain adds to a prompt</span>
              </span>
            </button>
            {groups.length === 0 ? <p className="hint">Nothing here yet.</p> : null}
            {groups.map((group) => (
              <section key={group.id || "every"} className="brain-group">
                <h3>{group.label}</h3>
                {group.memories.map((row) => memoryRow(row))}
                {group.packages.map((row) => nodeRow(row))}
                {group.routes.map((entry) => {
                  const key = `${group.id}|${entry.prefix}`;
                  const expanded = open.has(key);
                  return (
                    <div key={entry.prefix}>
                      <button
                        type="button"
                        className="brain-item brain-item-fold"
                        aria-expanded={expanded}
                        onClick={() =>
                          setOpen((prev) => {
                            const next = new Set(prev);
                            if (!next.delete(key)) next.add(key);
                            return next;
                          })
                        }
                      >
                        <IconChevron expanded={expanded} />
                        <span className="brain-item-text">{entry.prefix}</span>
                        <span className="brain-item-meta">
                          {entry.routes.length} {entry.routes.length === 1 ? "route" : "routes"}
                        </span>
                      </button>
                      {expanded ? (
                        <div className="brain-nested">
                          {entry.routes.map((row) => nodeRow(row))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
