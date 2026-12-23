import { useMemo } from "react";
import type { PullRequestDetail, PullReviewCommentInput } from "@locus/shared";
import { useKeptText, type ReviewDraft } from "@/lib/codebaseNav";
import { pullThreads, type PullThread } from "@/lib/pullThreads";
import { formatAgo } from "@/lib/timeAgo";
import { Markdown } from "./codebaseShared";
import { CommentRow, Composer, ThreadCard } from "./PullThread";
import { PullReviewForm } from "./PullReviewForm";

const REVIEW_SAID = {
  approved: "approved",
  changes_requested: "requested changes",
  commented: "reviewed",
  dismissed: "had a review dismissed",
} as const;

/** Comments, line threads and reviews in the order they happened, then the two boxes to write in. */
export function PullConversation(props: {
  pull: PullRequestDetail;
  draft: ReviewDraft;
  busy: boolean;
  openingLabel?: string;
  onComment: (body: string) => Promise<boolean>;
  onReply: (threadId: string | undefined, at: PullReviewCommentInput) => Promise<boolean>;
  onSubmitReview: () => void;
  onOpenLoc: (path?: string, line?: number, side?: "LEFT" | "RIGHT") => void;
  onOpenInIde: (focus: { path?: string; line?: number }) => void;
}) {
  const { pull, busy } = props;
  const [body, setBody] = useKeptText(`comment:${pull.repoId}:${pull.number}`);
  const items = useMemo(() => {
    const reviews = (pull.reviews ?? []).filter(
      // A bare "commented" review only carries line comments, and those are listed themselves.
      (row) => row.state !== "commented" || row.body?.trim(),
    );
    return [
      ...pull.comments
        .filter((row) => !row.path)
        .map((row) => ({ at: row.createdAt, comment: row })),
      ...pullThreads(pull.comments).map((thread) => ({
        at: thread.comments[0]!.createdAt,
        thread,
      })),
      ...reviews.map((review) => ({ at: review.createdAt ?? "", review })),
    ].sort((a, b) => a.at.localeCompare(b.at));
  }, [pull.comments, pull.reviews]);

  function threadHead(thread: PullThread) {
    return (
      <header>
        <button
          type="button"
          className="pr-loc"
          onClick={() => props.onOpenLoc(thread.path, thread.line, thread.side)}
        >
          {thread.path}
          {thread.line ? `:${thread.line}` : ""}
        </button>
        <button
          type="button"
          className="btn small ghost pr-open-ide"
          disabled={busy}
          onClick={() =>
            props.onOpenInIde({
              path: thread.path,
              line: thread.side === "LEFT" ? undefined : thread.line,
            })
          }
        >
          {props.openingLabel ?? "Open in IDE"}
        </button>
      </header>
    );
  }

  return (
    <div className="cb-stack pr-thread">
      {items.length ? (
        <ul className="pr-comments">
          {items.map((item) =>
            "thread" in item ? (
              <li key={`thread:${item.thread.id}`} className="pr-card">
                {threadHead(item.thread)}
                <ThreadCard
                  thread={item.thread}
                  busy={busy}
                  onReply={
                    item.thread.line
                      ? (text) =>
                          props.onReply(item.thread.comments[0]?.threadId, {
                            path: item.thread.path,
                            line: item.thread.line!,
                            side: item.thread.side,
                            body: text,
                          })
                      : undefined
                  }
                />
              </li>
            ) : "review" in item ? (
              <li key={`review:${item.review.id}`} className="cb-reviewed">
                <p>
                  <span
                    className={`check-dot ${
                      item.review.state === "approved"
                        ? "ok"
                        : item.review.state === "changes_requested"
                          ? "bad"
                          : "muted"
                    }`}
                    aria-hidden
                  />
                  <strong>{item.review.author ?? "Someone"}</strong>{" "}
                  {REVIEW_SAID[item.review.state]}
                  <span className="hint">
                    {item.review.createdAt ? formatAgo(item.review.createdAt) : ""}
                  </span>
                </p>
                {item.review.body ? <Markdown text={item.review.body} /> : null}
              </li>
            ) : (
              <li key={`comment:${item.comment.id}`} className="pr-card">
                <CommentRow comment={item.comment} />
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="hint">No comments or reviews yet.</p>
      )}
      <section className="pr-composer">
        <h3>Comment</h3>
        <Composer
          label="Comment"
          placeholder="Comment on the whole pull request. To comment on a line, click it in Files."
          value={body}
          onChange={setBody}
          busy={busy}
          submitLabel="Comment"
          onSubmit={() => {
            void props.onComment(body.trim()).then((sent) => {
              if (sent) setBody(undefined);
            });
          }}
        />
      </section>
      <PullReviewForm pull={pull} draft={props.draft} busy={busy} onSubmit={props.onSubmitReview} />
    </div>
  );
}
