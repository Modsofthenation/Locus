import { useState } from "react";
import type { PullComment } from "@locus/shared";
import { formatAgo } from "@/lib/timeAgo";
import type { PullThread } from "@/lib/pullThreads";
import { Markdown } from "./codebaseShared";

/** A text box with its own buttons. Ctrl+Enter sends with the first one. */
export function Composer(props: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  submitLabel: string;
  busy: boolean;
  /** Let an empty box send, for an approval. */
  allowEmpty?: boolean;
  autoFocus?: boolean;
  rows?: number;
  secondary?: { label: string; onClick: () => void };
  onCancel?: () => void;
}) {
  const off = props.busy || (!props.allowEmpty && !props.value.trim());
  return (
    <div className="cb-composer">
      <textarea
        aria-label={props.label}
        value={props.value}
        rows={props.rows ?? 3}
        autoFocus={props.autoFocus}
        placeholder={props.placeholder}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !off) {
            event.preventDefault();
            props.onSubmit();
          }
          if (event.key === "Escape" && props.onCancel) {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
      />
      <div className="row-actions">
        <button type="button" className="btn small primary" disabled={off} onClick={props.onSubmit}>
          {props.submitLabel}
        </button>
        {props.secondary ? (
          <button
            type="button"
            className="btn small"
            disabled={off}
            onClick={props.secondary.onClick}
          >
            {props.secondary.label}
          </button>
        ) : null}
        {props.onCancel ? (
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function CommentRow({ comment }: { comment: PullComment }) {
  return (
    <div className="cb-comment">
      <p className="cb-comment-by">
        <strong>{comment.author || "comment"}</strong>
        <span className="hint">{formatAgo(comment.createdAt)}</span>
      </p>
      <Markdown text={comment.body} />
    </div>
  );
}

/** One line-comment thread with a reply box. `onReply` resolves to true once it is sent. */
export function ThreadCard(props: {
  thread: PullThread;
  busy: boolean;
  onReply?: (body: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const { onReply } = props;
  return (
    <div className="cb-thread" data-testid="pr-thread">
      {props.thread.comments.map((row) => (
        <CommentRow key={row.id} comment={row} />
      ))}
      {onReply && open ? (
        <Composer
          label="Reply"
          placeholder="Reply to this thread."
          rows={2}
          autoFocus
          value={body}
          onChange={setBody}
          busy={props.busy}
          submitLabel="Reply"
          onSubmit={() => {
            void onReply(body.trim()).then((sent) => {
              if (!sent) return;
              setBody("");
              setOpen(false);
            });
          }}
          onCancel={() => setOpen(false)}
        />
      ) : onReply ? (
        <button type="button" className="btn small ghost" onClick={() => setOpen(true)}>
          Reply
        </button>
      ) : null}
    </div>
  );
}
