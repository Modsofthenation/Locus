import type { PullRequestDetail } from "@locus/shared";
import { patchReviewDraft, type ReviewDraft, type ReviewEvent } from "@/lib/codebaseNav";
import { plural } from "./codebaseShared";
import { Composer } from "./PullThread";

const EVENTS: Array<[ReviewEvent, string]> = [
  ["COMMENT", "Comment"],
  ["APPROVE", "Approve"],
  ["REQUEST_CHANGES", "Request changes"],
];

/** The verdict and summary, sent together with any line comments waiting in the draft. */
export function PullReviewForm(props: {
  pull: PullRequestDetail;
  draft: ReviewDraft;
  busy: boolean;
  onSubmit: () => void;
}) {
  const { pull, draft } = props;
  const count = draft.comments.length;
  const patch = (next: Partial<ReviewDraft>) => patchReviewDraft(pull.repoId, pull.number, next);
  return (
    <section className="pr-composer review" data-testid="pr-review-form">
      <h3>
        Your review
        {count ? (
          <span className="hint">{plural(count, "line comment")} waiting to send</span>
        ) : null}
      </h3>
      <div className="review-events" role="group" aria-label="Review event">
        {EVENTS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={draft.event === id ? "active" : ""}
            aria-pressed={draft.event === id}
            onClick={() => patch({ event: id })}
          >
            {label}
          </button>
        ))}
      </div>
      <Composer
        label="Review"
        placeholder={
          draft.event === "APPROVE"
            ? "Add a note (optional)."
            : "Summarize the review for the author."
        }
        value={draft.body}
        onChange={(body) => patch({ body })}
        busy={props.busy}
        allowEmpty={draft.event === "APPROVE" || (draft.event === "COMMENT" && count > 0)}
        submitLabel="Submit review"
        onSubmit={props.onSubmit}
      />
    </section>
  );
}
