/** Reviews → Reviewers → a reviewer → Execution and verification. */
import type { AiProvider, SlackReviewer } from "@locus/shared";
import { SlackReviewerVerifyFields } from "./SlackReviewerAccuracy";
import { SlackReviewerAnalyzersField } from "./SlackReviewerAnalyzers";
import { SlackReviewerSpecialistFields } from "./SlackReviewerTriageFields";
import { SlackReviewerProveFields } from "./SlackReviewerProveFields";
import { SlackReviewerVisualFields } from "./SlackReviewerVisualFields";
import { SettingsToggleRow } from "./SettingsBits";
import { NumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/**
 * Concurrency, the clone and its tools, analyzers, the double-check, proving findings with a
 * test, and specialist passes.
 */
export function SlackReviewerExecutionSection(props: {
  reviewer: SlackReviewer;
  modelProviders: AiProvider[];
  /** The model this reviewer will use (`previewReviewerModel`). */
  preview?: { provider: { name: string }; cli: boolean };
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch, modelProviders, preview } = props;
  return (
    <details className="slack-reviewer-details">
      <summary>Execution and verification</summary>
      <NumberField
        label="Reviews at once"
        field="maxConcurrentReviews"
        value={reviewer.maxConcurrentReviews}
        hint="How many PRs this reviewer reviews in parallel (1–4). Two reviews of the same PR never overlap. More at once means more spend at once."
        onCommit={(maxConcurrentReviews) => onPatch({ maxConcurrentReviews })}
      />
      <SettingsToggleRow
        label="Clone the repo and check around the diff"
        hint={
          preview?.cli
            ? "The PR head is cloned (shallow, read-only) and the CLI agent runs inside it, so it can read callers, types and tests the diff doesn't show. Nothing from the PR is run."
            : "The PR head is cloned (shallow, read-only) and the model gets read_file, grep, find_files, list_dir, find_definition and find_references over it (and git history, below), so it can check callers, types and tests the diff doesn't show before it answers. Nothing from the PR is run. Costs more tokens than a diff-only review. Off: one completion over the diff."
        }
        on={reviewer.cloneRepo}
        testId={`slack-reviewer-clone-${reviewer.id}`}
        onChange={(cloneRepo) => onPatch({ cloneRepo })}
      />
      {reviewer.cloneRepo && !preview?.cli ? (
        <NumberField
          label="Lookup rounds"
          field="maxToolRounds"
          value={reviewer.maxToolRounds}
          hint="Rounds of reading and searching before the model must answer. Each round re-sends the conversation so far."
          onCommit={(maxToolRounds) => onPatch({ maxToolRounds })}
        />
      ) : null}
      {reviewer.cloneRepo && !preview?.cli ? (
        <>
          <SettingsToggleRow
            label="Read git history"
            hint="Adds git_log and git_blame, so the model can see why code exists and catch a change that reverts an earlier fix. The first call fetches more history into the clone (with the same token, never on the command line). find_definition and find_references, from a heuristic symbol index, are always there."
            on={reviewer.historyTools}
            testId={`slack-reviewer-history-${reviewer.id}`}
            onChange={(historyTools) => onPatch({ historyTools })}
          />
          {reviewer.historyTools ? (
            <NumberField
              label="History depth"
              field="historyDepth"
              value={reviewer.historyDepth}
              hint="Commits fetched behind the PR head the first time the model asks for history (10–1,000)."
              onCommit={(historyDepth) => onPatch({ historyDepth })}
            />
          ) : null}
          <SettingsToggleRow
            label="Use language servers"
            hint="find_definition and find_references come from a real parse instead of the symbol index, and the model gets diagnostics: type and compiler errors on the changed lines. TypeScript and JavaScript work out of the box; Python, Go and Rust need pylsp, gopls or rust-analyzer installed on this machine. They run sandboxed, with nothing installed or built; without a sandbox they are skipped."
            on={reviewer.languageServers}
            testId={`slack-reviewer-lsp-${reviewer.id}`}
            onChange={(languageServers) => onPatch({ languageServers })}
          />
          <SlackReviewerAnalyzersField
            reviewerId={reviewer.id}
            value={reviewer.analyzers}
            onCommit={(analyzers) => onPatch({ analyzers })}
          />
        </>
      ) : null}
      <SlackReviewerVerifyFields
        reviewer={reviewer}
        providers={modelProviders}
        cli={preview?.cli}
        onPatch={onPatch}
      />
      {reviewer.verifyFindings && reviewer.cloneRepo ? (
        <NumberField
          label="Check lookup rounds"
          field="verifyToolRounds"
          value={reviewer.verifyToolRounds}
          hint="Rounds the check may read and search the clone before it answers, with an API model. 0: it sees only the code around each line. CLI agents check without the clone."
          onCommit={(verifyToolRounds) => onPatch({ verifyToolRounds })}
        />
      ) : null}
      <SlackReviewerProveFields reviewer={reviewer} cli={preview?.cli} onPatch={onPatch} />
      <SlackReviewerVisualFields reviewer={reviewer} cli={preview?.cli} onPatch={onPatch} />
      <SlackReviewerSpecialistFields reviewer={reviewer} onPatch={onPatch} />
    </details>
  );
}
