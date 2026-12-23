import { useCallback, useMemo, useState } from "react";
import {
  MAX_REVIEW_COMMENTS,
  parseDiffLayout,
  type PatchFile,
  type PatchHunk,
  type PullRequestDetail,
  type PullReviewCommentInput,
} from "@locus/shared";
import { PatchCard, type DiffLineRef } from "@/components/chat/PatchCard";
import { patchReviewDraft, type ReviewDraft } from "@/lib/codebaseNav";
import { hunkHasLine, pullThreads } from "@/lib/pullThreads";
import { Composer, ThreadCard } from "./PullThread";
import { PrFileExplorer } from "./PullFileTree";

export function jumpToFile(path: string) {
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(path)
      : path.replace(/"/g, '\\"');
  const node = document.querySelector(`[data-patch-path="${escaped}"]`);
  node?.scrollIntoView?.({ block: "start", behavior: "smooth" });
}

/** The changed files with their review threads, and a composer under the picked line. */
export function PullFiles(props: {
  pull: PullRequestDetail;
  files: PatchFile[];
  diff: { additions: number; deletions: number };
  focusPath: string | null;
  onFocusPath: (path: string) => void;
  selected: DiffLineRef | null;
  onSelect: (ref: DiffLineRef | null) => void;
  body: string;
  onBody: (value: string) => void;
  draft: ReviewDraft;
  busy: boolean;
  layout: ReturnType<typeof parseDiffLayout>;
  viewedPaths: Set<string>;
  onLayoutChange: (layout: ReturnType<typeof parseDiffLayout>) => void;
  onToggleViewed: (path: string, viewed: boolean) => void;
  onOpenInIde: (focus: { path: string; line?: number }) => void;
  onCommentNow: () => void;
  onReply: (threadId: string | undefined, at: PullReviewCommentInput) => Promise<boolean>;
}) {
  const { pull, files, selected, draft, busy, body, onBody, onSelect, onReply, onCommentNow } =
    props;
  const threads = useMemo(() => pullThreads(pull.comments), [pull.comments]);
  const [showViewed, setShowViewed] = useState(true);
  const shown = useMemo(
    () => (showViewed ? files : files.filter((file) => !props.viewedPaths.has(file.path))),
    [files, showViewed, props.viewedPaths],
  );
  const viewed = files.filter((file) => props.viewedPaths.has(file.path)).length;
  const full = draft.comments.length >= MAX_REVIEW_COMMENTS;

  const setPending = useCallback(
    (comments: PullReviewCommentInput[]) =>
      patchReviewDraft(pull.repoId, pull.number, { comments }),
    [pull.repoId, pull.number],
  );

  const addToReview = useCallback(() => {
    if (!selected) return;
    setPending([...draft.comments, { ...selected, body: body.trim() }]);
    onBody("");
    onSelect(null);
  }, [selected, draft.comments, body, setPending, onBody, onSelect]);

  const hunkFooter = useCallback(
    (path: string, hunk: PatchHunk) => {
      const here = threads.filter(
        (row) => row.path === path && hunkHasLine(hunk, row.line, row.side),
      );
      const waiting = draft.comments.flatMap((row, index) =>
        row.path === path && hunkHasLine(hunk, row.line, row.side ?? "RIGHT")
          ? [{ row, index }]
          : [],
      );
      const picking =
        selected?.path === path && hunkHasLine(hunk, selected.line, selected.side)
          ? selected
          : null;
      if (!here.length && !waiting.length && !picking) return null;
      return (
        <div className="cb-hunk-notes">
          {here.map((thread) => (
            <div key={thread.id} className="cb-hunk-note">
              <p className="cb-note-line">
                {thread.side === "LEFT" ? "Old line" : "Line"} {thread.line}
              </p>
              <ThreadCard
                thread={thread}
                busy={busy}
                onReply={(text) =>
                  onReply(thread.comments[0]?.threadId, {
                    path,
                    line: thread.line!,
                    side: thread.side,
                    body: text,
                  })
                }
              />
            </div>
          ))}
          {waiting.map(({ row, index }) => (
            <div key={`pending-${index}`} className="cb-hunk-note is-pending">
              <p className="cb-note-line">
                {row.side === "LEFT" ? "Old line" : "Line"} {row.line} · in your review, not sent
              </p>
              <p className="cb-pending-body">{row.body}</p>
              <button
                type="button"
                className="btn small ghost"
                onClick={() => setPending(draft.comments.filter((_, at) => at !== index))}
              >
                Remove
              </button>
            </div>
          ))}
          {picking ? (
            <section className="pr-inline-comment cb-hunk-note">
              <header>
                <span>
                  Commenting on {picking.path}:{picking.line} (
                  {picking.side === "LEFT" ? "old" : "new"})
                </span>
              </header>
              <Composer
                label="Line comment"
                placeholder="Comment on this line."
                autoFocus
                value={body}
                onChange={onBody}
                busy={busy}
                submitLabel={full ? "Review is full" : "Add to review"}
                onSubmit={() => {
                  if (!full) addToReview();
                }}
                secondary={{ label: "Comment now", onClick: onCommentNow }}
                onCancel={() => onSelect(null)}
              />
            </section>
          ) : null}
        </div>
      );
    },
    [
      threads,
      draft.comments,
      selected,
      busy,
      body,
      full,
      onBody,
      onSelect,
      onReply,
      onCommentNow,
      addToReview,
      setPending,
    ],
  );

  return (
    <div className="pr-files">
      <PrFileExplorer
        files={files}
        focusPath={selected?.path ?? props.focusPath}
        onSelect={(path) => {
          props.onFocusPath(path);
          jumpToFile(path);
        }}
        diff={props.diff}
      />
      <div className="pr-file-diff">
        {files.length ? (
          <div className="cb-viewed">
            <progress max={files.length} value={viewed} aria-label="Files viewed" />
            <span>
              {viewed} of {files.length} viewed
            </span>
            {viewed ? (
              <button
                type="button"
                className="linkish"
                aria-pressed={!showViewed}
                onClick={() => setShowViewed((now) => !now)}
              >
                {showViewed ? "Hide viewed files" : "Show all files"}
              </button>
            ) : null}
          </div>
        ) : null}
        {files.length && !shown.length ? (
          <p className="hint cb-pad">Every file is marked viewed.</p>
        ) : (
          <PatchCard
            files={shown}
            density="review"
            focusPath={props.focusPath ?? shown[0]?.path ?? null}
            selected={selected}
            onLineSelect={onSelect}
            layout={props.layout}
            viewedPaths={props.viewedPaths}
            onLayoutChange={props.onLayoutChange}
            onToggleViewed={props.onToggleViewed}
            onOpenSymbol={(path, line) => props.onOpenInIde({ path, line })}
            hunkFooter={hunkFooter}
          />
        )}
      </div>
    </div>
  );
}
