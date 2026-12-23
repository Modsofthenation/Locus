import { useEffect, useMemo, useState } from "react";
import {
  BRAIN_MEMORY_KINDS,
  brainAgentContext,
  brainEvidencePath,
  brainIndexedRepoLabel,
  brainMemoryHistory,
  brainScopeLabel,
  sameBrainScope,
  type BrainDocument,
  type BrainMemory,
  type BrainMemoryAction,
  type BrainMemoryEdit,
  type BrainMemoryKind,
  type BrainNode,
} from "@locus/shared";
import { Select } from "@/components/layout/Select";
import {
  brainMemorySource,
  brainNodeKind,
  brainNodeLinks,
  brainScopeTag,
} from "@/lib/brainKnowledge";
import { askConfirm } from "@/lib/dialog";
import { formatAgo } from "@/lib/timeAgo";
import { useStore } from "@/state/store";

export type MemoryAct = (
  id: string,
  action: BrainMemoryAction,
  edit?: BrainMemoryEdit,
) => Promise<boolean>;

export const KIND_LABEL: Record<BrainMemoryKind, string> = {
  decision: "Decision",
  gotcha: "Gotcha",
  convention: "Convention",
  note: "Note",
};

/** Opens the chat a memory came from, when it still exists. */
export function BrainSessionLink({ sessionId }: { sessionId?: string }) {
  const { state, dispatch } = useStore();
  const session = sessionId ? state.sessions.find((row) => row.id === sessionId) : undefined;
  if (!session) return null;
  return (
    <button
      type="button"
      className="brain-link"
      onClick={() => dispatch({ type: "select", id: session.id })}
    >
      {session.title}
    </button>
  );
}

export function BrainMemoryDetail(props: {
  doc: BrainDocument;
  memory: BrainMemory;
  repo?: string;
  busy: boolean;
  act: MemoryAct;
  onReview: () => void;
}) {
  const { doc, memory, busy, act } = props;
  const [draft, setDraft] = useState(memory.claim);
  useEffect(() => setDraft(memory.claim), [memory.id, memory.claim]);
  const status = useMemo(() => {
    const context = brainAgentContext(doc, memory.repo ?? props.repo);
    const sent = context.sent.find((row) => row.id === memory.id);
    if (sent) return `Sent to agents. ${sent.reason}.`;
    const held = context.held.find((row) => row.id === memory.id);
    return `Not sent to agents. ${held?.reason ?? "It belongs to another repo"}.`;
  }, [doc, memory, props.repo]);
  const history = useMemo(() => brainMemoryHistory(doc, memory.id), [doc, memory.id]);
  const wrong = memory.contradictionCount > 0;
  const dirty = draft.trim() !== memory.claim && Boolean(draft.trim());

  const scopes = doc.repos.map((row) => ({
    value: brainScopeTag(row)!,
    label: brainIndexedRepoLabel(row),
  }));
  const current = memory.repo
    ? (scopes.find((row) => sameBrainScope(row.value, memory.repo!)) ?? {
        value: memory.repo,
        label: brainScopeLabel(memory.repo),
      })
    : undefined;
  if (current && !scopes.includes(current)) scopes.push(current);

  async function remove() {
    const ok = await askConfirm({
      title: "Delete this memory?",
      body: "Agents stop getting it, and Brain does not learn it from sessions again.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (ok) await act(memory.id, "delete");
  }

  return (
    <div className="brain-detail" data-testid="brain-memory-detail">
      <h3>Memory</h3>
      <p className={`brain-status${wrong ? " is-wrong" : ""}`}>{status}</p>
      {memory.staleFiles?.length ? (
        <div className="brain-callout" role="status">
          <p>
            {memory.staleFiles.join(", ")} changed since this was saved. Check that it still holds.
          </p>
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() => void act(memory.id, "confirm")}
          >
            Still right
          </button>
        </div>
      ) : null}
      {memory.conflictsWith && doc.memories.some((row) => row.id === memory.conflictsWith) ? (
        <div className="brain-callout" role="status">
          <p>Another memory says the opposite.</p>
          <button type="button" className="btn small" onClick={props.onReview}>
            Compare them
          </button>
        </div>
      ) : null}
      <label className="brain-field">
        <span>What agents read</span>
        <textarea
          value={draft}
          rows={4}
          maxLength={800}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      {dirty ? (
        <div className="brain-row-actions">
          <button
            type="button"
            className="btn small primary"
            disabled={busy}
            onClick={() => void act(memory.id, "edit", { claim: draft })}
          >
            Save
          </button>
          <button type="button" className="btn small ghost" onClick={() => setDraft(memory.claim)}>
            Cancel
          </button>
        </div>
      ) : null}
      <div className="brain-field-pair">
        <div className="brain-field">
          <span>Applies to</span>
          <Select
            ariaLabel="Applies to"
            value={current?.value ?? ""}
            disabled={busy}
            options={[{ value: "", label: "Every repo" }, ...scopes]}
            onChange={(repo) => void act(memory.id, "edit", { repo })}
          />
        </div>
        <div className="brain-field">
          <span>Kind</span>
          <Select
            ariaLabel="Kind"
            value={memory.kind}
            disabled={busy}
            options={BRAIN_MEMORY_KINDS.map((value) => ({ value, label: KIND_LABEL[value] }))}
            onChange={(kind) => void act(memory.id, "edit", { kind })}
          />
        </div>
      </div>
      <label className="brain-check">
        <input
          type="checkbox"
          checked={Boolean(memory.pinned)}
          disabled={busy || wrong}
          onChange={(e) => void act(memory.id, e.target.checked ? "pin" : "unpin")}
        />
        <span>Always send to agents</span>
      </label>
      <dl className="brain-facts">
        <dt>From</dt>
        <dd>
          {brainMemorySource(memory)} <BrainSessionLink sessionId={memory.sessionId} />
        </dd>
        <dt>Last sent to an agent</dt>
        <dd>{formatAgo(memory.lastSentAt)}</dd>
        <dt>Found by agents’ search</dt>
        <dd>
          {memory.foundCount
            ? `${memory.foundCount} ${memory.foundCount === 1 ? "time" : "times"}, last ${formatAgo(memory.lastFoundAt)}`
            : "never"}
        </dd>
        {memory.files?.length ? (
          <>
            <dt>About</dt>
            <dd>{memory.files.map((file) => file.path).join(", ")}</dd>
          </>
        ) : null}
      </dl>
      <div className="brain-row-actions">
        {wrong ? (
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() => void act(memory.id, "restore")}
          >
            Restore
          </button>
        ) : (
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() => void act(memory.id, "wrong")}
          >
            Mark as wrong
          </button>
        )}
        <button
          type="button"
          className="btn small ghost danger"
          disabled={busy}
          onClick={() => void remove()}
        >
          Delete
        </button>
      </div>
      <details open={history.length > 0 && history.length < 4}>
        <summary>History</summary>
        <ul className="brain-history">
          {history.length ? (
            history.map((row, i) => (
              <li key={i}>
                <span>{row.text}</span> <time dateTime={row.at}>{formatAgo(row.at)}</time>
              </li>
            ))
          ) : (
            <li>
              <span>Saved</span>{" "}
              <time dateTime={memory.createdAt}>{formatAgo(memory.createdAt)}</time>
            </li>
          )}
        </ul>
      </details>
    </div>
  );
}

const LINKS_SHOWN = 12;

function NodeLinks(props: { title: string; nodes: BrainNode[]; onOpen: (id: string) => void }) {
  const [all, setAll] = useState(false);
  if (!props.nodes.length) return null;
  const shown = all ? props.nodes : props.nodes.slice(0, LINKS_SHOWN);
  return (
    <>
      <h4>
        {props.title} ({props.nodes.length})
      </h4>
      <ul className="brain-why">
        {shown.map((row) => (
          <li key={row.id}>
            <button type="button" onClick={() => props.onOpen(row.id)}>
              <span>{row.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length < props.nodes.length ? (
        <button type="button" className="btn small ghost" onClick={() => setAll(true)}>
          Show all
        </button>
      ) : null}
    </>
  );
}

export function BrainNodeDetail(props: {
  doc: BrainDocument;
  node: BrainNode;
  busy: boolean;
  onMark: (id: string, wrong: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const { node } = props;
  const links = useMemo(() => brainNodeLinks(props.doc, node.id), [props.doc, node.id]);
  const where = brainEvidencePath(node);
  return (
    <div className="brain-detail" data-testid="brain-node-detail">
      <p className="eyebrow">{brainNodeKind(node)}</p>
      <h3 className="brain-node-name">{node.name}</h3>
      {node.wrong ? (
        <p className="brain-status is-wrong">Marked as wrong. Agents do not see it.</p>
      ) : null}
      {node.description ? <p>{node.description}</p> : null}
      <dl className="brain-facts">
        {where ? (
          <>
            <dt>Where</dt>
            <dd>
              <code>{where}</code>
            </dd>
          </>
        ) : null}
        {node.repo ? (
          <>
            <dt>Repo</dt>
            <dd>{brainScopeLabel(node.repo)}</dd>
          </>
        ) : null}
        <dt>Indexed</dt>
        <dd>{formatAgo(node.updatedAt)}</dd>
      </dl>
      <NodeLinks title="Part of" nodes={links.within} onOpen={props.onOpen} />
      <NodeLinks title="Uses" nodes={links.uses} onOpen={props.onOpen} />
      <NodeLinks title="Used by" nodes={links.usedBy} onOpen={props.onOpen} />
      <NodeLinks title="Contains" nodes={links.holds} onOpen={props.onOpen} />
      <div className="brain-row-actions">
        <button
          type="button"
          className="btn small"
          disabled={props.busy}
          onClick={() => props.onMark(node.id, !node.wrong)}
        >
          {node.wrong ? "Restore" : "Mark as wrong"}
        </button>
      </div>
    </div>
  );
}
