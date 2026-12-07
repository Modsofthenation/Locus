/** Reviews → Reviewers → a reviewer → Triggers and filters. */
import { useEffect, useState } from "react";
import {
  estimateTokens,
  parseSlackPathPrompts,
  parseSlackRequesters,
  SLACK_REVIEWER_PATH_PROMPT_MAX,
  SLACK_REVIEWER_PATH_PROMPTS_MAX,
  type SlackReviewerPathPrompt,
  type AiProvider,
  type SlackMember,
  type SlackReviewer,
} from "@locus/shared";
import { SlackUserMultiSelect } from "./SlackUserMultiSelect";
import { PathRuleExtras } from "./SlackReviewerRepoSettings";
import { SettingsToggleRow } from "./SettingsBits";
import { ListField } from "./SlackReviewerFields";
import { SlackCommandsField } from "./SlackReviewerSlackCommands";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/** Which PRs and requests get a review: repos, branches, labels, people, path instructions. */
export function SlackReviewerTriggersSection(props: {
  reviewer: SlackReviewer;
  modelProviders: AiProvider[];
  members?: { rows: SlackMember[]; loading: boolean; error: string | null };
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch, modelProviders } = props;
  return (
    <details className="slack-reviewer-details">
      <summary>Triggers and filters</summary>
      <ListField
        label="Repositories"
        value={reviewer.repos}
        placeholder={"acme/api\nacme/web-*"}
        hint="owner/repo, one per line, * as a wildcard. Empty reviews any repo a Git account can read. Links to other repos are ignored silently."
        testId={`slack-reviewer-repos-${reviewer.id}`}
        onCommit={(repos) => onPatch({ repos })}
      />
      <ListField
        label="Base branches"
        value={reviewer.baseBranches}
        placeholder={"main\nrelease/*"}
        hint="Review only PRs into these branches, one per line, * as a wildcard. Empty reviews PRs into any branch. Others are ignored silently."
        testId={`slack-reviewer-base-branches-${reviewer.id}`}
        onCommit={(baseBranches) => onPatch({ baseBranches })}
      />
      <ListField
        label="Skip PRs with these labels"
        value={reviewer.skipLabels}
        placeholder={"no-review\nskip-review"}
        hint="A PR carrying one of these labels (any case) gets a short Skipped reply and no review. [skip review] or [no review] in the PR title works too. Labels are read on GitHub, Gitea, Forgejo, GitLab and Azure DevOps; Bitbucket PRs have none."
        testId={`slack-reviewer-skip-labels-${reviewer.id}`}
        onCommit={(skipLabels) => onPatch({ skipLabels })}
      />
      <ListField
        label="Who can ask for a review"
        value={reviewer.allowedRequesters}
        placeholder={"U0123ABCD\nU0456EFGH"}
        hint="Slack member IDs, one per line. Empty: anyone in the channel. Posts, re-review and retry requests, and questions from anyone else are ignored silently. Anyone can still dismiss a finding."
        testId={`slack-reviewer-requesters-${reviewer.id}`}
        onCommit={(ids) => onPatch({ allowedRequesters: parseSlackRequesters(ids) })}
      />
      <SlackUserMultiSelect
        label="Don't review for these people"
        value={reviewer.excludedUsers}
        users={props.members?.rows ?? []}
        loading={props.members?.loading}
        error={props.members?.error}
        placeholder="Search Slack members…"
        hint="Their posts, @-mentions, and re-review, retry or question replies are ignored silently, even if they are listed above. With Review new PRs nobody posted on, PRs they author are skipped too, for authors mapped under PR authors in Slack (shown when Mention the PR author is on). Anyone can still dismiss a finding."
        testId={`slack-reviewer-excluded-${reviewer.id}`}
        onChange={(ids) => onPatch({ excludedUsers: parseSlackRequesters(ids) })}
      />
      <SlackCommandsField reviewer={reviewer} onPatch={onPatch} />
      <PathPromptsField
        reviewerId={reviewer.id}
        value={reviewer.pathPrompts}
        providers={modelProviders}
        onCommit={(pathPrompts) => onPatch({ pathPrompts })}
      />
      <SettingsToggleRow
        label="Review new PRs nobody posted"
        hint="Every 5 minutes by default (Polling in Diagnostics), lists the open PRs of the repositories above and reviews each one opened or marked ready since the reviewer started watching (no backlog). It posts the PR to the channel first and replies in that post's thread. Exact owner/repo entries are polled; a * in the repo name is matched against the repos your Git account can list, and a * in the owner is never polled."
        on={reviewer.autoReview}
        testId={`slack-reviewer-auto-${reviewer.id}`}
        onChange={(autoReview) => onPatch({ autoReview })}
      />
      {reviewer.autoReview && !reviewer.repos.length ? (
        <p className="hint warn-text">
          Add at least one owner/repo above. With no repositories nothing is polled.
        </p>
      ) : null}
      <SettingsToggleRow
        label="Skip draft PRs"
        on={reviewer.skipDrafts}
        onChange={(skipDrafts) => onPatch({ skipDrafts })}
      />
      <SettingsToggleRow
        label="Review again after new commits"
        hint="Off: a PR is reviewed once, ever."
        on={reviewer.rereviewOnNewCommits}
        onChange={(rereviewOnNewCommits) => onPatch({ rereviewOnNewCommits })}
      />
    </details>
  );
}

/**
 * `pathPrompts`: one glob + instructions per row, add / remove. Rows missing a glob or text stay on
 * screen while being typed but are not saved until both are filled.
 */
function PathPromptsField(props: {
  reviewerId: string;
  value: SlackReviewerPathPrompt[];
  providers?: AiProvider[];
  onCommit: (value: SlackReviewerPathPrompt[]) => void;
}) {
  const [rows, setRows] = useState<SlackReviewerPathPrompt[]>(props.value);
  const saved = JSON.stringify(props.value);
  useEffect(() => {
    // Saved elsewhere (another tab, a reload): show it, unless it is what these rows already save.
    setRows((current) =>
      JSON.stringify(parseSlackPathPrompts(current)) === saved ? current : props.value,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const commit = (next: SlackReviewerPathPrompt[]) => {
    const parsed = parseSlackPathPrompts(next);
    if (JSON.stringify(parsed) !== saved) props.onCommit(parsed);
  };
  const update = (index: number, patch: Partial<SlackReviewerPathPrompt>) =>
    setRows((list) => list.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const tokens = estimateTokens(
    parseSlackPathPrompts(rows)
      .map((row) => row.prompt)
      .join("\n\n"),
  );
  return (
    <div className="field" data-testid={`slack-reviewer-path-prompts-${props.reviewerId}`}>
      <label>Instructions per path</label>
      {rows.map((row, index) => (
        <div key={index} className="slack-reviewer-path-prompt">
          <input
            type="text"
            spellCheck={false}
            aria-label={`Path glob ${index + 1}`}
            placeholder="migrations/**"
            value={row.glob}
            data-testid={`slack-reviewer-path-glob-${index}`}
            onChange={(e) => update(index, { glob: e.target.value })}
            onBlur={() => commit(rows)}
          />
          <textarea
            rows={2}
            aria-label={`Instructions for path ${index + 1}`}
            placeholder="Check every migration can run on a live table without a long lock, and has a down step."
            maxLength={SLACK_REVIEWER_PATH_PROMPT_MAX}
            value={row.prompt}
            data-testid={`slack-reviewer-path-prompt-${index}`}
            onChange={(e) => update(index, { prompt: e.target.value })}
            onBlur={() => commit(rows)}
          />
          <button
            type="button"
            className="btn small ghost"
            onClick={() => {
              const next = rows.filter((_, i) => i !== index);
              setRows(next);
              commit(next);
            }}
          >
            Remove
          </button>
          <PathRuleExtras
            row={row}
            index={index}
            providers={props.providers ?? []}
            onChange={(patch, save) => {
              const next = rows.map((item, i) => (i === index ? { ...item, ...patch } : item));
              setRows(next);
              if (save) commit(next);
            }}
            onBlur={() => commit(rows)}
          />
        </div>
      ))}
      {rows.length < SLACK_REVIEWER_PATH_PROMPTS_MAX ? (
        <button
          type="button"
          className="btn small ghost"
          data-testid={`slack-reviewer-path-prompt-add-${props.reviewerId}`}
          onClick={() => setRows((list) => [...list, { glob: "", prompt: "" }])}
        >
          Add path instructions
        </button>
      ) : null}
      <span className="hint">
        When the PR changes a file matching the glob (same syntax as the ignore list), the text is
        sent with that review as extra instructions for those files. It goes in the review message,
        not the system prompt, so the cached prefix is unchanged
        {tokens ? `; ~${tokens.toLocaleString("en-US")} tokens when every row matches` : ""}. /name
        skills in it are sent too. A row can also set the floor for findings on its files (the
        lowest matching floor wins), force the double-check, or move the review to another model.
      </span>
    </div>
  );
}
