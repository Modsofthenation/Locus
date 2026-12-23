import { type BoardRunTarget } from "@locus/shared";
import { useState } from "react";
import { Modal } from "@/components/layout/Modal";
import { Select } from "@/components/layout/Select";
import { useStore } from "@/state/store";

export type BoardRunInput = {
  frameId?: string;
  objectIds?: string[];
  target: BoardRunTarget;
  repoId?: string;
  note?: string;
};

const TARGETS: { id: BoardRunTarget; title: string; detail: string }[] = [
  { id: "agent", title: "Agent", detail: "Starts building now" },
  { id: "plan", title: "Plan", detail: "Writes a plan for you to accept" },
  { id: "design", title: "Design", detail: "Draws an HTML prototype" },
];

export function BoardRunDialog(props: {
  title: string;
  onRun: (input: Pick<BoardRunInput, "target" | "repoId" | "note">) => Promise<boolean>;
  onClose: () => void;
}) {
  const { state } = useStore();
  const [target, setTarget] = useState<BoardRunTarget>("agent");
  const [repoId, setRepoId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    const ok = await props.onRun({
      target,
      repoId: target === "design" ? undefined : repoId || undefined,
      note: note.trim() || undefined,
    });
    if (ok) props.onClose();
    else setBusy(false);
  }

  return (
    <Modal label={`Run ${props.title}`} className="board-run-dialog" onClose={props.onClose}>
      <h2>Run {props.title}</h2>
      <p className="modal-lead">
        Locus gets the text, links, and open comments. A card with live status lands on the board.
      </p>
      <div className="board-run-targets" role="radiogroup" aria-label="What to start">
        {TARGETS.map((row) => (
          <button
            key={row.id}
            type="button"
            role="radio"
            aria-checked={target === row.id}
            className={target === row.id ? "active" : ""}
            onClick={() => setTarget(row.id)}
          >
            <strong>{row.title}</strong>
            <span>{row.detail}</span>
          </button>
        ))}
      </div>
      {target !== "design" && state.repos.length ? (
        <div className="field">
          <label>Repository</label>
          <Select
            ariaLabel="Repository"
            value={repoId}
            options={[
              { value: "", label: "None" },
              ...state.repos.map((row) => ({ value: row.id, label: row.name })),
            ]}
            onChange={setRepoId}
          />
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="board-run-note">Instructions (optional)</label>
        <textarea
          id="board-run-note"
          className="board-field"
          rows={3}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
      <div className="row-actions">
        <button type="button" className="btn" disabled={busy} onClick={props.onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          data-testid="board-run-start"
          disabled={busy}
          onClick={() => void run()}
        >
          {busy ? "Starting…" : "Start"}
        </button>
      </div>
    </Modal>
  );
}
