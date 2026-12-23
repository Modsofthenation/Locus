import type { BoardComment } from "@locus/shared";
import { useState } from "react";
import { IconClose } from "@/components/layout/Icons";
import { BoardCommentRow } from "./BoardPanel";
import type { ScreenBox } from "./BoardSelectionBar";

const WIDTH = 300;

/** The comments on one object, next to it. */
export function BoardCommentPopover(props: {
  subject: string;
  comments: BoardComment[];
  box: ScreenBox;
  stage: { width: number; height: number };
  onSubmit: (body: string) => Promise<boolean>;
  onResolve: (comment: BoardComment, resolved: boolean) => void;
  onClose: () => void;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const right = props.box.left + props.box.width + 12;
  const left = right + WIDTH < props.stage.width ? right : Math.max(8, props.box.left - WIDTH - 12);
  const top = Math.max(8, Math.min(props.box.top, props.stage.height - 260));

  async function submit() {
    if (!body.trim() || busy) return;
    setBusy(true);
    if (await props.onSubmit(body.trim())) setBody("");
    setBusy(false);
  }

  return (
    <form
      className="board-comment-pop board-float"
      role="dialog"
      aria-label={`Comments on ${props.subject}`}
      style={{ left, top, width: WIDTH }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          props.onClose();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="board-comment-pop-head">
        <strong>{props.subject}</strong>
        <button
          type="button"
          className="btn icon ghost small"
          aria-label="Close comments"
          onClick={props.onClose}
        >
          <IconClose />
        </button>
      </div>
      {props.comments.length ? (
        <div className="board-comment-pop-list">
          {props.comments.map((row) => (
            <BoardCommentRow key={row.id} comment={row} onResolve={props.onResolve} />
          ))}
        </div>
      ) : null}
      <textarea
        className="board-field"
        value={body}
        rows={2}
        autoFocus
        aria-label="Comment"
        placeholder={props.comments.length ? "Reply" : "Add a comment"}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      <div className="row-actions">
        <button type="submit" className="btn primary small" disabled={busy || !body.trim()}>
          Comment
        </button>
      </div>
    </form>
  );
}
