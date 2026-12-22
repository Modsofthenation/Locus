/** Reviews → Reviewers → a reviewer → Token budget. */
import { useEffect, useState } from "react";
import {
  clampSlackReviewerCost,
  DEFAULT_REVIEW_IGNORE_GLOBS,
  SLACK_REVIEWER_LIMITS,
  type SlackReviewer,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";
import { ListField, NumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/** Diff and output budgets, the cost cap, large PRs in parts, and ignored paths. */
export function SlackReviewerBudgetSection(props: {
  reviewer: SlackReviewer;
  /** The model this reviewer will use (`previewReviewerModel`). */
  preview?: { provider: { name: string }; cli: boolean };
  /** A CLI agent's prompt ceiling on this OS, in characters. */
  cliLimit: number;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch, preview, cliLimit } = props;
  const approxTokens = Math.round(reviewer.maxDiffChars / 4).toLocaleString("en-US");
  return (
    <details className="slack-reviewer-details">
      <summary>Token budget{reviewer.unlimitedTokens ? " · no limits" : ""}</summary>
      <SettingsToggleRow
        label="No token limits"
        hint="Send the whole diff and allow the longest reply. Lockfiles and generated files are still skipped."
        on={reviewer.unlimitedTokens}
        testId={`slack-reviewer-unlimited-${reviewer.id}`}
        onChange={(unlimitedTokens) => onPatch({ unlimitedTokens })}
      />
      {reviewer.unlimitedTokens ? (
        <p className="hint warn-text" data-testid={`slack-reviewer-unlimited-note-${reviewer.id}`}>
          Every changed file is sent in full, and replies can run to{" "}
          {SLACK_REVIEWER_LIMITS.maxOutputTokens[1].toLocaleString("en-US")} tokens. A large PR can
          cost many times a normal review, and a PR bigger than the model&apos;s context window
          fails instead of being reviewed in part. Daily budget caps still apply.
        </p>
      ) : (
        <p className="hint">
          One review sends about {approxTokens} tokens of diff at most, plus the prompt. Files over
          budget are listed by name and the model is told the review is partial.
        </p>
      )}
      {preview?.cli ? (
        <p className="hint" data-testid={`slack-reviewer-cli-budget-${reviewer.id}`}>
          {preview.provider.name} gets the prompt on the command line, so the diff is kept under
          about {cliLimit.toLocaleString("en-US")} characters even with no limits. Max output tokens
          doesn&apos;t apply to CLI agents. When a CLI reports no token counts (Kiro meters in
          credits), usage and cost are estimated from the prompt and reply and marked
          &quot;estimated&quot;; that misses files the CLI read on its own. The cost cap stops a CLI
          run only when the CLI reports usage while it runs; otherwise only the time limit bounds
          it, and the run is stopped rather than asked to answer early.
        </p>
      ) : null}
      <div className="grid-2">
        <NumberField
          label="Diff budget (characters)"
          field="maxDiffChars"
          value={reviewer.maxDiffChars}
          disabled={reviewer.unlimitedTokens}
          hint={reviewer.unlimitedTokens ? "No limit" : `≈ ${approxTokens} tokens`}
          onCommit={(maxDiffChars) => onPatch({ maxDiffChars })}
        />
        <NumberField
          label="Per-file budget (characters)"
          field="maxFileChars"
          value={reviewer.maxFileChars}
          disabled={reviewer.unlimitedTokens}
          hint={reviewer.unlimitedTokens ? "No limit" : undefined}
          onCommit={(maxFileChars) => onPatch({ maxFileChars })}
        />
        <NumberField
          label="Context lines around changes"
          field="contextLines"
          value={reviewer.contextLines}
          onCommit={(contextLines) => onPatch({ contextLines })}
        />
        <NumberField
          label="Max output tokens"
          field="maxOutputTokens"
          value={reviewer.maxOutputTokens}
          disabled={reviewer.unlimitedTokens}
          hint={
            reviewer.unlimitedTokens
              ? `${SLACK_REVIEWER_LIMITS.maxOutputTokens[1].toLocaleString("en-US")} (maximum)`
              : undefined
          }
          onCommit={(maxOutputTokens) => onPatch({ maxOutputTokens })}
        />
      </div>
      <CostField
        value={reviewer.maxCostUsd}
        testId={`slack-reviewer-cost-${reviewer.id}`}
        onCommit={(maxCostUsd) => onPatch({ maxCostUsd })}
      />
      {!reviewer.unlimitedTokens || preview?.cli ? (
        <SettingsToggleRow
          label="Review large PRs in parts"
          hint={
            reviewer.unlimitedTokens
              ? `${preview?.provider.name ?? "This CLI agent"} still gets the prompt on the command line, so a large PR doesn't fit in one call even with No token limits. With this on it is reviewed in up to 12 parts, one model call each, and the findings merged, instead of listing the rest by name. Each part's result is posted in the thread as it finishes. Files in the same folder, and their tests, stay in the same part. Costs about one normal review per part; the cost cap covers them all.`
              : "A PR over the diff budget is reviewed in up to 12 parts, one model call each, and the findings merged, instead of listing the rest by name. Each part's result is posted in the thread as it finishes. Files in the same folder, and their tests, stay in the same part. Costs about one normal review per part; the cost cap covers them all."
          }
          on={reviewer.splitLargePrs}
          testId={`slack-reviewer-split-${reviewer.id}`}
          onChange={(splitLargePrs) => onPatch({ splitLargePrs })}
        />
      ) : null}
      {reviewer.splitLargePrs && (!reviewer.unlimitedTokens || preview?.cli) ? (
        <SettingsToggleRow
          label="Post each part's comments as it finishes"
          hint="Each part's message in the thread also lists the comments that part found, so feedback arrives part by part instead of only at the end. These are unverified until the final reply, which still lists the merged, numbered comments (for won't fix #n); the PR review is posted once at the end."
          on={reviewer.postPartFindings}
          testId={`slack-reviewer-part-findings-${reviewer.id}`}
          onChange={(postPartFindings) => onPatch({ postPartFindings })}
        />
      ) : null}
      {reviewer.splitLargePrs && (!reviewer.unlimitedTokens || preview?.cli) ? (
        <SettingsToggleRow
          label="Post a partial review when a part fails"
          hint="When one part's model call fails (after its retry), the other parts carry on and their comments are posted, marked as a partial review that names the files left out. It never approves, and the merge gate stays pending. Reply retry in the thread, or push new commits, and the next review covers the missed files. Off: one failed part fails the whole review."
          on={reviewer.partialReviews}
          testId={`slack-reviewer-partial-${reviewer.id}`}
          onChange={(partialReviews) => onPatch({ partialReviews })}
        />
      ) : null}
      <ListField
        label="Also ignore these paths"
        value={reviewer.ignorePaths}
        placeholder={"**/testdata/**\ndocs/**"}
        hint={`Globs, one per line. Always ignored: ${DEFAULT_REVIEW_IGNORE_GLOBS.slice(0, 12).join(", ")}, and ${DEFAULT_REVIEW_IGNORE_GLOBS.length - 12} more (build output, vendored code, media).`}
        onCommit={(ignorePaths) => onPatch({ ignorePaths })}
      />
    </details>
  );
}

function CostField(props: { value: number; testId?: string; onCommit: (value: number) => void }) {
  const [text, setText] = useState(props.value ? String(props.value) : "");
  useEffect(() => setText(props.value ? String(props.value) : ""), [props.value]);
  const commit = () => {
    const next = clampSlackReviewerCost(text);
    setText(next ? String(next) : "");
    if (next !== props.value) props.onCommit(next);
  };
  return (
    <div className="field">
      <label htmlFor={props.testId}>Cost cap per review (USD)</label>
      <input
        id={props.testId}
        type="number"
        inputMode="decimal"
        min={0}
        step={0.05}
        value={text}
        placeholder="No cap"
        data-testid={props.testId}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      <span className="hint">
        When a review&apos;s estimated spend reaches this, it stops reading the repo and answers
        with what it has. Needs a known price for the model. Empty for no cap.
      </span>
    </div>
  );
}
