import { useState, type ReactNode } from "react";
import { brainScopeLabel, type BrainMemory } from "@locus/shared";
import { brainMemorySource, type BrainReviewLists } from "@/lib/brainKnowledge";
import { formatAgo } from "@/lib/timeAgo";
import { BrainSessionLink, KIND_LABEL, type MemoryAct } from "./BrainDetail";

function Origin({ memory }: { memory: BrainMemory }) {
  return (
    <p className="brain-item-meta">
      <span>{KIND_LABEL[memory.kind]}</span>
      <span>{memory.repo ? brainScopeLabel(memory.repo) : "Every repo"}</span>
      <span>
        {brainMemorySource(memory)} <BrainSessionLink sessionId={memory.sessionId} />
      </span>
      <time dateTime={memory.createdAt}>{formatAgo(memory.createdAt)}</time>
    </p>
  );
}

/** One memory with its actions, and a box to reword it before keeping it. */
export function BrainReviewCard(props: {
  memory: BrainMemory;
  busy: boolean;
  act: MemoryAct;
  note?: string;
  children: ReactNode;
}) {
  const { memory } = props;
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <article className="brain-card" data-testid="brain-review-card">
      {draft === null ? (
        <p className="brain-card-claim">{memory.claim}</p>
      ) : (
        <textarea
          aria-label="Memory text"
          autoFocus
          rows={3}
          maxLength={800}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      )}
      {props.note ? <p className="hint">{props.note}</p> : null}
      <Origin memory={memory} />
      <div className="brain-row-actions">
        {draft === null ? (
          <>
            {props.children}
            <button
              type="button"
              className="btn small ghost"
              disabled={props.busy}
              onClick={() => setDraft(memory.claim)}
            >
              Edit
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn small primary"
              disabled={props.busy || !draft.trim()}
              onClick={() =>
                void props
                  .act(
                    memory.id,
                    draft.trim() === memory.claim ? "keep" : "edit",
                    draft.trim() === memory.claim ? undefined : { claim: draft },
                  )
                  .then((ok) => ok && setDraft(null))
              }
            >
              Save and keep
            </button>
            <button type="button" className="btn small ghost" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </>
        )}
      </div>
    </article>
  );
}

function Section(props: { title: string; lead: string; count: number; children: ReactNode }) {
  if (!props.count) return null;
  return (
    <section className="brain-review-section">
      <h3>
        {props.title} ({props.count})
      </h3>
      <p className="hint">{props.lead}</p>
      {props.children}
    </section>
  );
}

export function BrainReview(props: {
  lists: BrainReviewLists;
  busy: boolean;
  act: MemoryAct;
  onResolve: (id: string, action: "accepted" | "dismissed", claim?: string) => void;
}) {
  const { lists, busy, act } = props;
  const button = (label: string, onClick: () => void, primary = false) => (
    <button
      type="button"
      className={`btn small${primary ? " primary" : ""}`}
      disabled={busy}
      onClick={onClick}
    >
      {label}
    </button>
  );
  if (!lists.total) {
    return (
      <div className="brain-review">
        <div className="brain-review-empty" role="status">
          <h3>Nothing to review</h3>
          <p className="hint">
            What agents learn in sessions waits here before other agents get it. So do memories that
            disagree, claims an agent flagged, and memories whose files changed.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="brain-review" data-testid="brain-review">
      <Section
        title="Disagreements"
        lead="These say opposite things. Pick one; the other is deleted."
        count={lists.conflicts.length}
      >
        {lists.conflicts.map(({ newer, older }) => (
          <div key={newer.id} className="brain-conflict">
            {[older, newer].map((row) => (
              <article key={row.id} className="brain-card">
                <p className="eyebrow">{row === older ? "Older" : "Newer"}</p>
                <p className="brain-card-claim">{row.claim}</p>
                <Origin memory={row} />
                <div className="brain-row-actions">
                  {button("Keep this one", () => void act(row.id, "prefer"))}
                </div>
              </article>
            ))}
            <div className="brain-row-actions">
              {button("Keep both", () => void act(newer.id, "keepBoth"))}
            </div>
          </div>
        ))}
      </Section>
      <Section
        title="New from sessions"
        lead="Agents do not get these until you keep them."
        count={lists.learned.length}
      >
        {lists.learned.map((row) => (
          <BrainReviewCard key={row.id} memory={row} busy={busy} act={act}>
            {button("Keep", () => void act(row.id, "keep"), true)}
            {button("Discard", () => void act(row.id, "delete"))}
          </BrainReviewCard>
        ))}
      </Section>
      <Section
        title="Flagged by agents"
        lead="An agent says these are wrong."
        count={lists.flagged.length}
      >
        {lists.flagged.map(({ correction, memory, node }) => (
          <article key={correction.id} className="brain-card">
            <p className="brain-card-claim">
              {memory?.claim ?? node?.name ?? correction.memoryId ?? correction.nodeId}
            </p>
            <p>{correction.reason}</p>
            {correction.claim ? <p className="hint">Suggested: {correction.claim}</p> : null}
            <div className="brain-row-actions">
              {correction.claim && memory
                ? button("Use the suggestion", () =>
                    props.onResolve(correction.id, "accepted", correction.claim),
                  )
                : null}
              {button("Mark as wrong", () => props.onResolve(correction.id, "accepted"))}
              {button("It is right", () => props.onResolve(correction.id, "dismissed"))}
            </div>
          </article>
        ))}
      </Section>
      <Section
        title="Files changed"
        lead="Files these are about changed since they were saved."
        count={lists.changed.length}
      >
        {lists.changed.map((row) => (
          <BrainReviewCard
            key={row.id}
            memory={row}
            busy={busy}
            act={act}
            note={`Changed: ${row.staleFiles?.join(", ")}`}
          >
            {button("Still right", () => void act(row.id, "confirm"), true)}
            {button("Mark as wrong", () => void act(row.id, "wrong"))}
          </BrainReviewCard>
        ))}
      </Section>
    </div>
  );
}
