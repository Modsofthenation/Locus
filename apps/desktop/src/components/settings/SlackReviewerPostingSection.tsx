/** Reviews → Reviewers → a reviewer → Posting and severity, with the reaction legend. */
import { useEffect, useState, type ReactNode } from "react";
import {
  slackReactionNameOrEmpty,
  parseSlackReactionNames,
  slackReviewReactionPresetOf,
  SLACK_REVIEW_REACTION_PRESETS,
  SLACK_REVIEW_REACTION_PRESET_IDS,
  type SlackReviewReactionMap,
  type SlackReviewer,
  type SlackReviewerForgeMode,
  type SlackReviewSeverity,
  type SlackReviewConfidence,
  SLACK_REVIEW_CATEGORIES,
} from "@locus/shared";
import { Select, type SelectOption } from "@/components/layout/Select";
import { SlackReviewerTriageFields } from "./SlackReviewerTriageFields";
import { SlackReviewerMergeGateFields } from "./SlackReviewerMergeGateFields";
import { SettingsToggleRow } from "./SettingsBits";
import { NumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

export const FORGE_MODE_OPTIONS: SelectOption<SlackReviewerForgeMode>[] = [
  {
    value: "comment",
    label: "Comment only",
    hint: "A COMMENT review with inline findings. Never approves.",
  },
  {
    value: "verdict",
    label: "Approve or request changes",
    hint: "APPROVE when nothing blocking, REQUEST_CHANGES on a blocker or major.",
  },
  { value: "none", label: "Slack only", hint: "Nothing is posted to the PR." },
];

const SEVERITY_OPTIONS: SelectOption<SlackReviewSeverity>[] = [
  { value: "blocker", label: "Blockers only" },
  { value: "major", label: "Major and up" },
  { value: "minor", label: "Minor and up" },
  { value: "nit", label: "Everything, including nits" },
];

const CONFIDENCE_OPTIONS: SelectOption<SlackReviewConfidence>[] = [
  { value: "low", label: "Any confidence", hint: "Post suspicions too" },
  { value: "medium", label: "Medium and up", hint: "Drop findings the model marks low" },
  { value: "high", label: "High only", hint: "Only findings the model can prove" },
];

/** Where and how findings are posted, which are left out, and the reactions on the post. */
export function SlackReviewerPostingSection(props: {
  reviewer: SlackReviewer;
  canPostAsBot?: boolean;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  return (
    <details className="slack-reviewer-details">
      <summary>Posting and severity</summary>
      <div className="grid-2">
        <div className="field">
          <label>Post thread replies as</label>
          <Select
            ariaLabel="Post thread replies as"
            testId={`slack-reviewer-post-as-${reviewer.id}`}
            value={reviewer.postAs}
            options={[
              {
                value: "bot",
                label: "Locus bot",
                hint:
                  props.canPostAsBot === false
                    ? "No bot token: reinstall the Slack app with bot chat:write"
                    : "Teammates see the Locus app",
              },
              { value: "user", label: "Me", hint: "Posts appear under your name" },
            ]}
            onChange={(postAs) => onPatch({ postAs })}
          />
        </div>
        <div className="field">
          <label>On the pull request</label>
          <Select
            ariaLabel="On the pull request"
            testId={`slack-reviewer-forge-mode-${reviewer.id}`}
            value={reviewer.forgeMode}
            options={FORGE_MODE_OPTIONS}
            onChange={(forgeMode) => onPatch({ forgeMode })}
          />
        </div>
        <div className="field">
          <label>Report findings</label>
          <Select
            ariaLabel="Report findings"
            value={reviewer.minSeverity}
            options={SEVERITY_OPTIONS}
            onChange={(minSeverity) => onPatch({ minSeverity })}
          />
        </div>
        <div className="field">
          <label>Model confidence</label>
          <Select
            ariaLabel="Model confidence"
            testId={`slack-reviewer-min-confidence-${reviewer.id}`}
            value={reviewer.minConfidence}
            options={CONFIDENCE_OPTIONS}
            onChange={(minConfidence) => onPatch({ minConfidence })}
          />
        </div>
        <NumberField
          label="Max comments per review"
          field="maxComments"
          value={reviewer.maxComments}
          onCommit={(maxComments) => onPatch({ maxComments })}
        />
      </div>
      <div className="field" data-testid={`slack-reviewer-skip-categories-${reviewer.id}`}>
        <label>Leave out</label>
        <div className="slack-reviewer-skill-chips" role="group" aria-label="Leave out">
          {SLACK_REVIEW_CATEGORIES.map((category) => {
            const on = reviewer.skipCategories.includes(category);
            return (
              <button
                key={category}
                type="button"
                className={`btn small ghost${on ? " on" : ""}`}
                aria-pressed={on}
                data-testid={`slack-reviewer-skip-${category}-${reviewer.id}`}
                onClick={() =>
                  onPatch({
                    skipCategories: on
                      ? reviewer.skipCategories.filter((row) => row !== category)
                      : SLACK_REVIEW_CATEGORIES.filter(
                          (row) => row === category || reviewer.skipCategories.includes(row),
                        ),
                  })
                }
              >
                {category}
              </button>
            );
          })}
        </div>
        <span className="hint">
          Findings of the kinds picked here are never posted. Blockers always are. Confidence and
          kind come from the model; the most severe and most certain findings fill the comment cap
          first.
        </span>
      </div>
      {reviewer.forgeMode === "verdict" ? (
        <p className="hint warn-text">
          This reviewer can approve PRs. Keep branch protection that still needs a human approval.
        </p>
      ) : null}
      <SlackReviewerTriageFields reviewer={reviewer} onPatch={onPatch} />
      <SlackReviewerMergeGateFields reviewer={reviewer} onPatch={onPatch} />
      <SettingsToggleRow
        label="Include Locus version in Slack messages"
        on={reviewer.includeLocusVersion}
        testId={`slack-reviewer-include-locus-version-${reviewer.id}`}
        onChange={(includeLocusVersion) => onPatch({ includeLocusVersion })}
      />
      <SettingsToggleRow
        label="React on the original post"
        hint="Keeps the post's reaction stack in step with the review: picked up, comments, and per-round re-reviews. Uses your Slack account (reactions:write)."
        on={reviewer.reactions}
        onChange={(reactions) => onPatch({ reactions })}
      />
      {reviewer.reactions ? (
        <ReactionProtocolFields
          reviewerId={reviewer.id}
          map={reviewer.reactionMap}
          forgeMode={reviewer.forgeMode}
          onChange={(reactionMap) => onPatch({ reactionMap })}
        />
      ) : null}
    </details>
  );
}

/** One emoji name (`robot_face`) or a comma separated list, committed on blur. */
function EmojiField(props: {
  label: string;
  value: string | string[];
  placeholder?: string;
  hint?: ReactNode;
  testId?: string;
  onCommit: (value: string | string[]) => void;
}) {
  const many = Array.isArray(props.value);
  const shown = many ? (props.value as string[]).join(", ") : (props.value as string);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const next = many ? parseSlackReactionNames(text) : slackReactionNameOrEmpty(text);
    const nextText = Array.isArray(next) ? next.join(", ") : next;
    setText(nextText);
    if (nextText !== shown) props.onCommit(next);
  };
  return (
    <div className="field">
      <label>{props.label}</label>
      <input
        type="text"
        spellCheck={false}
        value={text}
        placeholder={props.placeholder ?? "none"}
        aria-label={props.label}
        data-testid={props.testId}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      {props.hint ? <span className="hint">{props.hint}</span> : null}
    </div>
  );
}

/** Which emoji mean what on the PR post: a preset, then every name editable. */
function ReactionProtocolFields(props: {
  reviewerId: string;
  map: SlackReviewReactionMap;
  forgeMode: SlackReviewerForgeMode;
  onChange: (map: SlackReviewReactionMap) => void;
}) {
  const { map } = props;
  const preset = slackReviewReactionPresetOf(map);
  const set = (patch: Partial<SlackReviewReactionMap>) => props.onChange({ ...map, ...patch });
  const id = props.reviewerId;
  return (
    <div className="slack-reviewer-reactions" data-testid={`slack-reviewer-reactions-${id}`}>
      <div className="field">
        <label>Reaction legend</label>
        <div className="slack-reviewer-preview-chips" role="group" aria-label="Reaction legend">
          {SLACK_REVIEW_REACTION_PRESET_IDS.map((row) => (
            <button
              key={row}
              type="button"
              className={`btn small ghost${row === preset ? " on" : ""}`}
              aria-pressed={row === preset}
              data-testid={`slack-reviewer-reactions-preset-${row}-${id}`}
              onClick={() => props.onChange({ ...SLACK_REVIEW_REACTION_PRESETS[row].map })}
            >
              {SLACK_REVIEW_REACTION_PRESETS[row].label}
            </button>
          ))}
          {preset ? null : <span className="hint">Custom</span>}
        </div>
        <span className="hint">
          {preset
            ? SLACK_REVIEW_REACTION_PRESETS[preset].hint
            : "Edited from a preset. Pick one to start over."}{" "}
          Emoji names without colons; custom workspace emoji work if they exist there.
        </span>
      </div>
      <div className="grid-2">
        <EmojiField
          label="Picked up (kept)"
          value={map.pickup}
          placeholder="robot_face"
          testId={`slack-reviewer-reactions-pickup-${id}`}
          onCommit={(pickup) => set({ pickup: pickup as string })}
        />
        <EmojiField
          label="While reviewing (removed after)"
          value={map.working}
          placeholder="eyes"
          testId={`slack-reviewer-reactions-working-${id}`}
          onCommit={(working) => set({ working: working as string })}
        />
        <EmojiField
          label="Left comments, by round"
          value={map.commented}
          placeholder="speech_balloon, speech_balloon_plus1"
          hint="First review, then each re-review that still has comments. The last one repeats."
          testId={`slack-reviewer-reactions-commented-${id}`}
          onCommit={(commented) => set({ commented: commented as string[] })}
        />
        {props.forgeMode === "verdict" ? (
          <EmojiField
            label="Requested changes, by round"
            value={map.changesRequested}
            placeholder="speech_balloon"
            testId={`slack-reviewer-reactions-changes-${id}`}
            onCommit={(changesRequested) => set({ changesRequested: changesRequested as string[] })}
          />
        ) : null}
        {props.forgeMode === "verdict" ? (
          <EmojiField
            label="Approved"
            value={map.approved}
            hint="Leave empty when the tick should come from a human."
            testId={`slack-reviewer-reactions-approved-${id}`}
            onCommit={(approved) => set({ approved: approved as string })}
          />
        ) : null}
        <EmojiField
          label="No issues"
          value={map.clean}
          testId={`slack-reviewer-reactions-clean-${id}`}
          onCommit={(clean) => set({ clean: clean as string })}
        />
        <EmojiField
          label="Review failed"
          value={map.failed}
          testId={`slack-reviewer-reactions-failed-${id}`}
          onCommit={(failed) => set({ failed: failed as string })}
        />
        <EmojiField
          label="Merged or declined (stop)"
          value={map.stop}
          placeholder="mergedparrot, x"
          hint="Left by people. A post with one is not reviewed, and its thread stops being watched."
          testId={`slack-reviewer-reactions-stop-${id}`}
          onCommit={(stop) => set({ stop: stop as string[] })}
        />
      </div>
      <EmojiField
        label="Comments addressed"
        value={map.addressed}
        placeholder="lower_left_ballpoint_pen, lower_left_fountain_pen, ballpoint_pen_plus1"
        hint="Left by the author once they push fixes."
        testId={`slack-reviewer-reactions-addressed-${id}`}
        onCommit={(addressed) => set({ addressed: addressed as string[] })}
      />
      <SettingsToggleRow
        label="Re-review when comments are marked addressed"
        hint="A new pen on a post this reviewer commented on reviews the new commits in its thread, like replying “re-review”. Checked when the thread is polled (up to 10 minutes with Socket Mode on)."
        on={map.rereviewOnAddressed}
        testId={`slack-reviewer-reactions-rereview-${id}`}
        onChange={(rereviewOnAddressed) => set({ rereviewOnAddressed })}
      />
    </div>
  );
}
