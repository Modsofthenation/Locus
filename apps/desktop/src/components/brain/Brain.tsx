import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  brainIndexedRepoKey,
  brainIndexedRepoLabel,
  emptyBrain,
  shortRepoName,
  type BrainDocument,
} from "@locus/shared";
import { EmptyHero } from "@/components/layout/EmptyHero";
import { IconFolder } from "@/components/layout/Icons";
import { Select } from "@/components/layout/Select";
import { HostFolderPicker } from "@/components/workspace/HostFolderField";
import { api } from "@/lib/api";
import { brainReviewLists, brainScopeTag, findBrainRepo } from "@/lib/brainKnowledge";
import { loadBrainViewPrefs, saveBrainViewPrefs, type BrainView } from "@/lib/brainViewPrefs";
import { useBrainRepo } from "@/lib/useBrainRepo";
import { useStore } from "@/state/store";
import { BrainContextPreview } from "./BrainContextPreview";
import { BrainMemoryDetail, BrainNodeDetail, type MemoryAct } from "./BrainDetail";
import { BrainKnowledge, type BrainSelection } from "./BrainKnowledge";
import { BrainMap } from "./BrainMap";
import { BrainReview } from "./BrainReview";
import "./brain.css";

export function BrainPane() {
  const { state, dispatch } = useStore();
  const [doc, setDoc] = useState<BrainDocument | null>(null);
  const [view, setView] = useState<BrainView>(() => loadBrainViewPrefs().view);
  const [repoKey, pickRepo] = useBrainRepo();
  const [query, setQuery] = useState("");
  const [note, setNote] = useState("");
  const [selected, setSelected] = useState<BrainSelection>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const paused = state.config?.brain?.ingestPaused === true;
  const updatedAt = state.brain?.updatedAt;
  const shownAt = useRef<string | undefined>(undefined);
  const show = useCallback(
    (next: BrainDocument) => {
      shownAt.current = next.updatedAt;
      setDoc(next);
      dispatch({ type: "brain", brain: next });
    },
    [dispatch],
  );

  // Another window, an agent, or the sidebar changed the brain.
  useEffect(() => {
    if (shownAt.current && shownAt.current === updatedAt) return;
    let cancelled = false;
    void api
      .brain()
      .then((next) => {
        if (!cancelled) show(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load the brain");
      });
    return () => {
      cancelled = true;
    };
  }, [updatedAt, show]);

  // Compares every checkout with the disk, which also finds memories whose files changed.
  useEffect(() => {
    let cancelled = false;
    void api
      .brainRepos()
      .then((next) => {
        if (!cancelled) dispatch({ type: "brainRepos", repos: next.repos });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [updatedAt, dispatch]);

  const brain = useMemo(() => doc ?? emptyBrain(), [doc]);
  const repo = useMemo(() => findBrainRepo(brain, repoKey), [brain, repoKey]);
  const review = useMemo(() => brainReviewLists(brain, repo), [brain, repo]);
  // With every repo in view, show what agents on the last indexed one get.
  const sample = repo ?? brain.repos.at(-1) ?? null;
  const empty = !brain.nodes.length && !brain.memories.length;

  useEffect(() => {
    if (doc && repoKey !== null && !findBrainRepo(doc, repoKey)) pickRepo(null);
  }, [doc, repoKey, pickRepo]);

  function open(next: BrainView): void {
    setView(next);
    setSelected(null);
    saveBrainViewPrefs({ ...loadBrainViewPrefs(), view: next });
  }

  async function run(call: () => Promise<BrainDocument>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      show(await call());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const act: MemoryAct = (id, action, edit) => run(() => api.brainMemory(id, action, edit));

  async function add(e: FormEvent): Promise<void> {
    e.preventDefault();
    const text = note.trim();
    if (text && (await run(() => api.brainRemember(text, brainScopeTag(repo))))) setNote("");
  }

  const picker = (
    <HostFolderPicker
      open={picking}
      title="Index a folder"
      confirmLabel="Index"
      lead="Brain reads its packages and API routes. The code stays on this machine."
      onClose={() => setPicking(false)}
      onPick={(path) => {
        setPicking(false);
        void run(() => api.brainBuild({ path }));
      }}
    />
  );
  const problem = error ? (
    <p className="error-row" role="alert">
      {error}
    </p>
  ) : null;
  const addForm = (
    <form className="brain-add" onSubmit={(e) => void add(e)}>
      <input
        aria-label="New memory"
        placeholder={`Something agents should know about ${repo ? brainIndexedRepoLabel(repo) : "every repo"}`}
        value={note}
        maxLength={800}
        disabled={paused}
        onChange={(e) => setNote(e.target.value)}
      />
      <button type="submit" className="btn" disabled={busy || paused || !note.trim()}>
        Add
      </button>
    </form>
  );

  if (!doc) {
    return (
      <div className="brain-pane brain-center">{problem ?? <p className="hint">Loading…</p>}</div>
    );
  }

  if (empty) {
    return (
      <div className="brain-pane brain-empty brain-center">
        <div className="brain-start">
          <EmptyHero
            title="Give agents a shared memory"
            lead="Index a repo so agents start with its packages and APIs. Add rules once and every agent follows them."
          />
          <div className="brain-start-actions">
            {state.repos.slice(0, 3).map((row) => (
              <button
                key={row.id}
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void run(() => api.brainBuild({ repo: row.checkout.url }))}
              >
                Index {shortRepoName(row.checkout.url, row.name)}
              </button>
            ))}
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => setPicking(true)}
            >
              <IconFolder /> <span>{busy ? "Working…" : "Index a folder…"}</span>
            </button>
          </div>
          {addForm}
          {problem}
        </div>
        {picker}
      </div>
    );
  }

  const memory =
    selected?.kind === "memory" ? brain.memories.find((row) => row.id === selected.id) : undefined;
  const node =
    selected?.kind === "node" ? brain.nodes.find((row) => row.id === selected.id) : undefined;
  const corpus =
    selected?.kind === "corpus" ? brain.corpus.find((row) => row.id === selected.id) : undefined;
  const openNode = (id: string) => setSelected({ kind: "node", id });
  const detail = memory ? (
    <BrainMemoryDetail
      doc={brain}
      memory={memory}
      repo={brainScopeTag(sample)}
      busy={busy}
      act={act}
      onReview={() => open("review")}
    />
  ) : node ? (
    <BrainNodeDetail
      doc={brain}
      node={node}
      busy={busy}
      onOpen={openNode}
      onMark={(id, wrong) => void run(() => api.brainNode(id, wrong))}
    />
  ) : corpus ? (
    <div className="brain-detail">
      <p className="eyebrow">{corpus.source}</p>
      <p className="brain-corpus">{corpus.text}</p>
    </div>
  ) : view === "knowledge" ? (
    <BrainContextPreview
      doc={brain}
      repo={brainScopeTag(sample)}
      label={sample ? brainIndexedRepoLabel(sample) : "any repo"}
      onOpen={(id) => setSelected({ kind: "memory", id })}
    />
  ) : null;
  // On a narrow pane the detail takes the list's place, so a row has to be picked first.
  // Opening a package on the map lists its routes there, so only a route covers the map.
  const picked =
    view === "map"
      ? node?.type === "APIEndpoint"
      : Boolean(memory || node || corpus || selected?.kind === "preview");

  return (
    <div className="brain-pane">
      <div className="brain-head">
        <div className="brain-tabs" role="tablist" aria-label="Brain view">
          {(
            [
              ["knowledge", "Knowledge"],
              ["review", review.total ? `Review (${review.total})` : "Review"],
              ["map", "Map"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`brain-tab-${id}`}
              className={`brain-tab${view === id ? " on" : ""}`}
              aria-selected={view === id}
              aria-controls="brain-panel"
              onClick={() => open(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {brain.repos.length ? (
          <Select
            align="right"
            ariaLabel="Repo"
            className="brain-scope"
            value={repoKey ?? ""}
            options={[
              { value: "", label: "All repos" },
              ...brain.repos.map((row) => ({
                value: brainIndexedRepoKey(row),
                label: brainIndexedRepoLabel(row),
              })),
            ]}
            onChange={(key) => {
              setSelected(null);
              pickRepo(key || null);
            }}
          />
        ) : null}
      </div>
      {paused ? (
        <p className="brain-callout" role="status">
          Learning is paused. Agents still get what is here, but nothing new is saved. Resume it
          from the Brain menu.
        </p>
      ) : null}
      {problem}
      {view === "knowledge" ? addForm : null}
      <div
        id="brain-panel"
        role="tabpanel"
        aria-labelledby={`brain-tab-${view}`}
        className={`brain-split${detail && view !== "review" ? "" : " is-single"}${picked ? " has-picked" : ""}`}
      >
        {view === "knowledge" ? (
          <BrainKnowledge
            doc={brain}
            repo={repo}
            query={query}
            onQuery={setQuery}
            selected={selected}
            onSelect={setSelected}
          />
        ) : view === "review" ? (
          <BrainReview
            lists={review}
            busy={busy}
            act={act}
            onResolve={(id, action, claim) =>
              void run(() => api.brainCorrect({ id, action, claim }))
            }
          />
        ) : (
          <BrainMap
            doc={brain}
            repo={repo}
            selectedId={node?.id}
            onSelect={(id) => setSelected(id ? { kind: "node", id } : null)}
          />
        )}
        {detail && view !== "review" ? (
          <aside className="brain-side" aria-label="Details">
            <button
              type="button"
              className="btn small ghost brain-back"
              onClick={() => setSelected(null)}
            >
              Back
            </button>
            {detail}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
