import { isDesignCommentOpen, summarizeDesignPins, type DesignComment } from "@locus/shared";

function when(iso?: string): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  return Number.isFinite(t)
    ? new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "";
}

/**
 * Canvas comment threads. Open pins first; an agent turn that changes the canvas resolves the
 * pins placed before it, and the operator can resolve, reopen, or delete any pin.
 */
export function DesignCommentsPanel(props: {
  pins: DesignComment[];
  busy?: boolean;
  onFocus: (pin: DesignComment) => void;
  onReply: (pin: DesignComment) => void;
  onStatus: (pin: DesignComment, status: "open" | "resolved") => void;
  onDelete: (pin: DesignComment) => void;
  onClearResolved: () => void;
}) {
  const { open, resolved } = summarizeDesignPins(props.pins);
  const numbered = props.pins.map((pin, index) => ({ pin, n: index + 1 }));
  const rows = [
    ...numbered.filter((row) => isDesignCommentOpen(row.pin)),
    ...numbered.filter((row) => !isDesignCommentOpen(row.pin)).reverse(),
  ];
  return (
    <section className="design-side-section" aria-label="Canvas comments">
      <div className="design-side-head">
        <span>Comments</span>
        <span className="meta" data-testid="design-comments-count">
          {open} open · {resolved} resolved
        </span>
      </div>
      {rows.length ? (
        <ul className="design-comment-list">
          {rows.map(({ pin, n }) => {
            const isOpen = isDesignCommentOpen(pin);
            return (
              <li
                key={pin.id ?? `${pin.selector}-${n}`}
                className={`design-comment${isOpen ? "" : " is-resolved"}`}
              >
                <button
                  type="button"
                  className="design-comment-target"
                  title="Show on the canvas"
                  onClick={() => props.onFocus(pin)}
                >
                  <span className="design-comment-n" aria-hidden="true">
                    {isOpen ? n : "✓"}
                  </span>
                  <span className="design-comment-copy">
                    <code>{pin.selector}</code>
                    {pin.text ? <span className="meta">“{pin.text}”</span> : null}
                    <span className="meta">
                      {pin.viewport}
                      {pin.group ? " · group" : ""}
                      {isOpen
                        ? pin.createdAt
                          ? ` · ${when(pin.createdAt)}`
                          : ""
                        : ` · resolved by ${pin.resolvedBy === "agent" ? "agent" : "you"}${pin.resolvedAt ? ` ${when(pin.resolvedAt)}` : ""}`}
                    </span>
                  </span>
                </button>
                <div className="design-comment-actions">
                  {isOpen ? (
                    <button
                      type="button"
                      className="btn small ghost"
                      disabled={props.busy}
                      onClick={() => props.onReply(pin)}
                    >
                      Reply
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={props.busy || !pin.id}
                    onClick={() => props.onStatus(pin, isOpen ? "resolved" : "open")}
                  >
                    {isOpen ? "Resolve" : "Reopen"}
                  </button>
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={props.busy || !pin.id}
                    aria-label={`Delete comment ${n}`}
                    title="Delete"
                    onClick={() => props.onDelete(pin)}
                  >
                    ✕
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="hint">
          Use Comment and click the canvas to pin a note. Shift-click to pick several elements and
          comment on all of them at once.
        </p>
      )}
      {resolved ? (
        <button
          type="button"
          className="btn small ghost"
          disabled={props.busy}
          onClick={props.onClearResolved}
        >
          Clear resolved
        </button>
      ) : null}
    </section>
  );
}
