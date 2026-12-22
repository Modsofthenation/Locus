import { suggestedChecks } from "@/lib/chatEvidence";
import { categories } from "@/lib/chatChecks";
import { useContext } from "react";
import { ConversationContext } from "./ConversationControls";
import { FileActions } from "./ChatActivity";
import { verdictLabel, verdictTone } from "@/lib/riskGate";
import { useState } from "react";
import {
  formatTurnDuration,
  splitUsageText,
  turnOutcomeHeadline,
  turnTestsLabel,
  type TurnOutcome,
} from "@/lib/turnOutcome";
import { PatchStackCard } from "./PatchStackCard";

const FILES_SHOWN = 5;

/**
 * Summary under the last reply of a finished turn: what changed, whether tests
 * passed, what it cost, and the next step (review, merge a worktree, open the PR,
 * continue, or undo the turn).
 */
export function TurnOutcomeCard({
  sessionId,
  outcome,
  onOpenPath,
  onContinue,
  onUndo,
  usageText,
  onMerge,
  mergeLabel = "Merge",
}: {
  sessionId: string;
  outcome: TurnOutcome;
  /** Tokens and cost for the turn, formatted like the composer's usage line. */
  usageText?: string;
  /** Worktree agents in a parallel group: merge this branch into the base checkout. */
  onMerge?: () => Promise<void>;
  mergeLabel?: string;
  onOpenPath: (path: string, line?: number) => void;
  onContinue: () => void;
  onUndo?: (checkpointId: string) => void;
}) {
  const controls = useContext(ConversationContext);
  const [reviewing, setReviewing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string>();
  const duration = formatTurnDuration(outcome.durationMs);
  const meta = [usageText, duration].filter(Boolean).join(" · ");
  // Tokens and time stay quiet until the card is hovered or focused; spend over $0 stays visible.
  const usage = splitUsageText(usageText);
  const quiet = [usage.tokens, usage.paid ? undefined : usage.cost, duration]
    .filter(Boolean)
    .join(" · ");

  async function merge() {
    if (!onMerge) return;
    setMerging(true);
    setMergeError(undefined);
    try {
      await onMerge();
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : String(err));
    } finally {
      setMerging(false);
    }
  }
  const tests = turnTestsLabel(outcome.tests);
  const outdated = outcome.checks?.filter((c) => c.outdated) ?? [];
  const failedChecks = outcome.checks?.filter((c) => !c.passed).length ?? 0;
  const requested = suggestedChecks(
    outcome.files.map((f) => f.path),
    outcome.request,
  );
  const missing = requested.filter((name) => !outcome.checks?.some((c) => c.category === name));
  const unsupported = outcome.claimsTests && !tests?.ok;
  const shown = outcome.files.slice(0, FILES_SHOWN);
  const more = outcome.files.length - shown.length;
  const canReview = outcome.patches.length > 0 || outcome.files.length > 0;

  function review() {
    if (outcome.patches.length) {
      setReviewing((open) => !open);
      return;
    }
    const first = outcome.files[0];
    if (first) onOpenPath(first.path);
  }

  return (
    <section className="turn-outcome" data-testid="turn-outcome" aria-label="Turn summary">
      <header className="turn-outcome-head">
        <span className="turn-outcome-title">{turnOutcomeHeadline(outcome)}</span>
        {tests ? (
          <button
            type="button"
            title="Show recorded commands"
            onClick={(event) => {
              const details = event.currentTarget.closest("section")?.querySelector("details");
              if (details) {
                details.open = true;
                details.focus();
              }
            }}
            className={`turn-outcome-tests ${tests.outdated ? "outdated" : tests.ok ? "ok" : "failed"}`}
            data-testid="turn-outcome-tests"
          >
            {tests.outdated ? "↻" : tests.ok ? "✓" : "✕"} {tests.text}
          </button>
        ) : null}
        {outcome.verdict ? (
          <span
            className={`turn-outcome-tests ${verdictTone(outcome.verdict) === "ok" ? "ok" : "failed"}`}
            data-testid="turn-outcome-verdict"
            title={outcome.verdict.reasons.join("\n") || undefined}
          >
            {verdictLabel(outcome.verdict)}
          </span>
        ) : null}
        {outcome.commands ? (
          <span className="turn-outcome-meta">
            {outcome.commands === 1 ? "1 command" : `${outcome.commands} commands`}
          </span>
        ) : null}
        {meta ? (
          <span
            className="turn-outcome-meta turn-outcome-usage"
            data-testid="turn-outcome-usage"
            title={`This turn: ${meta}`}
            aria-label={`This turn: ${meta}`}
          >
            {usage.paid ? (
              <span className="turn-outcome-cost" data-testid="turn-outcome-cost">
                This turn {usage.cost}
              </span>
            ) : null}
            {quiet ? (
              <span className="usage-quiet" data-testid="turn-outcome-usage-detail">
                {usage.paid ? " · " : "This turn · "}
                {quiet}
              </span>
            ) : null}
          </span>
        ) : null}
      </header>
      {unsupported && <p role="status">The recorded commands do not confirm that tests passed.</p>}
      {(outcome.files.length > 0 || !!outcome.checks?.length) && (
        <details
          className="chat-verification"
          tabIndex={-1}
          open={outdated.length > 0 || failedChecks > 0 || undefined}
        >
          <summary>
            Verification · {outdated.length > 0 && outdated.length + " outdated · "}
            {failedChecks > 0 ? failedChecks + " failed · " : ""}
            {missing.length
              ? missing.length +
                (missing.length === 1 ? " suggested check not run" : " suggested checks not run")
              : outcome.checks?.length
                ? "View recorded results"
                : "No checks recorded"}
          </summary>
          <small>Suggestions use the request and file types. Only recorded commands count.</small>
          {categories.map((name) => {
            const runs = outcome.checks?.filter((c) => c.category === name);
            return runs?.length ? (
              runs.map((run) => (
                <details key={run.command}>
                  <summary>
                    {name} ·{" "}
                    {run.outdated ? "Passed before latest edits" : run.passed ? "Passed" : "Failed"}{" "}
                    · <code>{run.command}</code>
                  </summary>
                  {controls && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() =>
                        controls.insert(
                          "Please rerun this check against the current changes and report the result.\n" +
                            run.command,
                        )
                      }
                    >
                      Draft rerun
                    </button>
                  )}
                  <pre>{run.output}</pre>
                </details>
              ))
            ) : (
              <div key={name}>
                {name} · {missing.includes(name) ? "Not run" : "Not applicable by default"}
                {missing.includes(name) && controls && (
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() =>
                      controls.insert(
                        "Check the current changes using the project's " +
                          name.toLowerCase() +
                          " workflow. Report the command, result and any limitations.",
                      )
                    }
                  >
                    Draft check
                  </button>
                )}
              </div>
            );
          })}
        </details>
      )}
      {shown.length ? (
        <ul className="turn-outcome-files">
          {shown.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                className="link"
                draggable
                onDragStart={(e) =>
                  e.dataTransfer.setData("application/x-locus-context", "@" + file.path)
                }
                title={
                  outcome.patches
                    .filter((p) => p.path === file.path)
                    .flatMap((p) =>
                      p.hunks.flatMap((h) =>
                        h.rows
                          .filter((r) => r.kind !== "ctx")
                          .map((r) => (r.kind === "add" ? "+ " : "− ") + r.text),
                      ),
                    )
                    .slice(0, 10)
                    .join("\n")
                    .slice(0, 650) || file.path
                }
                onClick={() => onOpenPath(file.path)}
              >
                <bdi dir="ltr">{file.path}</bdi>
              </button>
              <FileActions sessionId={sessionId} path={file.path} />
              {file.additions || file.deletions ? (
                <span className="turn-outcome-stat">
                  <span className="add">+{file.additions}</span>{" "}
                  <span className="del">−{file.deletions}</span>
                </span>
              ) : null}
            </li>
          ))}
          {more > 0 ? <li className="turn-outcome-more">+{more} more</li> : null}
        </ul>
      ) : null}
      <div className="turn-outcome-actions">
        {controls && (failedChecks || outdated.length || missing.length) ? (
          <button
            type="button"
            className="btn small"
            onClick={() =>
              controls.insert(
                "Inspect the current changes and " +
                  (failedChecks
                    ? "investigate failed checks, fix confirmed problems and rerun them."
                    : outdated.length
                      ? "rerun outdated checks."
                      : "verify relevant changes (" + missing.join(", ") + ").") +
                  " Report evidence and remaining gaps.",
              )
            }
          >
            {failedChecks
              ? "Investigate failures"
              : outdated.length
                ? "Recheck changes"
                : "Draft verification"}
          </button>
        ) : null}
        {canReview ? (
          <button
            type="button"
            className="btn small primary"
            aria-expanded={outcome.patches.length ? reviewing : undefined}
            onClick={review}
          >
            {reviewing ? "Hide changes" : "Review changes"}
          </button>
        ) : null}
        {controls && canReview && (
          <details className="reply-actions">
            <summary>More actions</summary>
            <div className="chat-row">
              <button type="button" className="btn small" onClick={controls.reviewChanges}>
                Review &amp; commit
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() =>
                  controls.insert(
                    "Run the application locally and show how I can preview the changes.",
                  )
                }
              >
                Draft run request
              </button>
              {outcome.files.some((f) => /\.(tsx?|jsx?|html|css|vue|svelte)$/i.test(f.path)) && (
                <button type="button" className="btn small" onClick={controls.previewApp}>
                  Open previews
                </button>
              )}
            </div>
          </details>
        )}
        {controls && outcome.tests.length > 0 && (
          <button
            className="btn small"
            onClick={() =>
              controls.insert(
                "Re-run these tests and summarise any failures.\n" +
                  outcome.tests.map((t) => t.command).join("\n"),
              )
            }
          >
            Draft test run
          </button>
        )}
        {controls && outcome.files.length > 0 && !outcome.prUrl && (
          <button
            className="btn small"
            onClick={() =>
              controls.insert(
                "Review the current diff and prepare a pull request for the changes. Confirm the destination with me before publishing.",
              )
            }
          >
            Draft PR request
          </button>
        )}
        {onMerge ? (
          <button
            type="button"
            className="btn small"
            disabled={merging}
            title="Commit this agent's work and merge its branch into the base checkout"
            onClick={() => void merge()}
          >
            {merging ? "Merging…" : mergeLabel}
          </button>
        ) : null}
        {outcome.prUrl ? (
          <a className="btn small" href={outcome.prUrl} target="_blank" rel="noreferrer">
            Open PR
          </a>
        ) : null}
        <button type="button" className="btn small" onClick={onContinue}>
          Continue
        </button>
        {outcome.undoCheckpointId && onUndo ? (
          <button
            type="button"
            className="btn small ghost"
            title="Restore the chat and workspace to before this turn"
            onClick={() => onUndo(outcome.undoCheckpointId!)}
          >
            Undo this turn
          </button>
        ) : null}
      </div>
      {mergeError ? (
        <p className="turn-outcome-error" role="alert">
          {mergeError}
        </p>
      ) : null}
      {reviewing && outcome.patches.length ? (
        <PatchStackCard
          files={outcome.patches}
          meta={{ repoId: sessionId, number: 1, headSha: outcome.assistantId }}
          onOpenPath={onOpenPath}
        />
      ) : null}
    </section>
  );
}
