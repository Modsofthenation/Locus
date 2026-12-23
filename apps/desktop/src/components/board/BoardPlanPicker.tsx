import { Modal } from "@/components/layout/Modal";
import { useStore } from "@/state/store";

/** Choose which session's plan becomes stickies in a frame. */
export function BoardPlanPicker(props: {
  onPick: (sessionId: string) => void;
  onClose: () => void;
}) {
  const { state } = useStore();
  const rows = state.sessions.filter((row) => row.plan?.items?.length).slice(0, 24);
  return (
    <Modal
      label="Add a plan"
      className="board-card-picker"
      dialogTestId="board-pin-plan"
      onClose={props.onClose}
    >
      <h2>Add a plan</h2>
      <p className="modal-lead">Each step of the plan becomes a sticky in this frame.</p>
      {rows.length ? (
        <ul className="board-card-list">
          {rows.map((row) => (
            <li key={row.id}>
              <button type="button" onClick={() => props.onPick(row.id)}>
                {row.title}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">No session has a plan yet. Run a frame as a plan first.</p>
      )}
      <div className="row-actions">
        <button type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
