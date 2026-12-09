/** Reviews → Reviewers → a reviewer → Slack preview and Status messages. */
import {
  DEFAULT_SLACK_REVIEWER_STATUS,
  formatSlackReviewerMessage,
  renderSlackReviewerStatus,
  type SlackReviewer,
  type SlackReviewerStatusTemplates,
  type SlackReviewOutcome,
} from "@locus/shared";
import { APP_VERSION } from "@/lib/appInfo";
import {
  SLACK_PREVIEW_PR,
  SlackReviewerPreview,
  slackPreviewHtml,
  slackPreviewVars,
} from "./SlackReviewerPreview";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

const STATUS_LABELS: Record<keyof SlackReviewerStatusTemplates, string> = {
  started: "Started",
  commented: "Left comments",
  approved: "Approved",
  changesRequested: "Requested changes",
  clean: "No issues",
  failed: "Failed",
  skipped: "Skipped",
  queued: "Queued",
  dismissed: "Dismissed a finding",
  partDone: "Finished one part of a large PR",
};

const STATUS_PLACEHOLDERS =
  "{pr} {url} {title} {author} {sha} {model} {provider} {files} {tokens} {checkout} {comments} {summary} {findings} {progress} {risk} {reviewers} {overlaps} {walkthrough} {testPlan} {usage} {reason} {ahead} {dismissed} {part}";

/** Sample model and provider for previews. */
type SampleModel = { model: string; provider: string };

/** How the reviewer's messages look in Slack. */
export function SlackReviewerPreviewSection(props: {
  reviewer: SlackReviewer;
  sampleModel: SampleModel;
  me?: { name?: string; avatarUrl?: string };
}) {
  const { reviewer, sampleModel } = props;
  return (
    <details className="slack-reviewer-details">
      <summary>Slack preview</summary>
      <SlackReviewerPreview reviewer={reviewer} model={sampleModel} me={props.me} />
    </details>
  );
}

/** Each status message's template, with a preview. */
export function SlackReviewerStatusSection(props: {
  reviewer: SlackReviewer;
  sampleModel: SampleModel;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch, sampleModel } = props;
  return (
    <details className="slack-reviewer-details">
      <summary>Status messages</summary>
      <p className="hint">
        Placeholders: {STATUS_PLACEHOLDERS}. Slack formatting works: *bold*, _italic_, `code`,
        :emoji:.
      </p>
      {(Object.keys(STATUS_LABELS) as Array<keyof SlackReviewerStatusTemplates>).map((key) => (
        <StatusTemplateField
          key={key}
          name={key}
          value={reviewer.status[key]}
          model={sampleModel}
          cloneRepo={reviewer.cloneRepo}
          includeLocusVersion={reviewer.includeLocusVersion}
          onChange={(value) =>
            onPatch((row) => ({ ...row, status: { ...row.status, [key]: value } }))
          }
        />
      ))}
    </details>
  );
}

function StatusTemplateField(props: {
  name: keyof SlackReviewerStatusTemplates;
  value: string;
  model: { model: string; provider: string };
  cloneRepo?: boolean;
  includeLocusVersion: boolean;
  onChange: (value: string) => void;
}) {
  const fallback = DEFAULT_SLACK_REVIEWER_STATUS[props.name];
  const custom = props.value !== fallback;
  const outcome: SlackReviewOutcome =
    props.name === "started" ||
    props.name === "queued" ||
    props.name === "dismissed" ||
    props.name === "partDone"
      ? "commented"
      : props.name;
  const text = renderSlackReviewerStatus(
    props.value || fallback,
    SLACK_PREVIEW_PR,
    slackPreviewVars(outcome, props.model, { cloneRepo: props.cloneRepo }),
  );
  return (
    <div className="field slack-reviewer-template">
      <label>
        {STATUS_LABELS[props.name]}
        {custom ? (
          <button
            type="button"
            className="btn small ghost"
            onClick={() => props.onChange(fallback)}
          >
            Reset
          </button>
        ) : null}
      </label>
      <textarea
        rows={2}
        value={props.value}
        data-testid={`slack-reviewer-status-${props.name}`}
        onChange={(e) => props.onChange(e.target.value)}
        onBlur={() => {
          if (!props.value.trim()) props.onChange(fallback);
        }}
      />
      <div
        className="slack-md pr-md slack-reviewer-template-preview"
        data-testid={`slack-reviewer-status-preview-${props.name}`}
        dangerouslySetInnerHTML={{
          __html: slackPreviewHtml(
            formatSlackReviewerMessage(text, props.includeLocusVersion, APP_VERSION),
          ),
        }}
      />
    </div>
  );
}
