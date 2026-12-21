import {
  slackReviewerRecommendations,
  type SlackReviewer,
  type SlackReviewerStats,
} from "@locus/shared";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/**
 * Features worth turning on for this reviewer, from the signals its reviews saw (CI red, diff
 * over budget, UI files, exported APIs). Turn on applies the settings; Hide stops the tip for good.
 * Both are reviewer edits, saved with the reviewer like any other setting.
 */
export function SlackReviewerSuggestions(props: {
  reviewer: SlackReviewer;
  stats: SlackReviewerStats;
  testId: string;
  onPatch: (patch: Patch) => void;
}) {
  const tips = slackReviewerRecommendations(props.reviewer, props.stats);
  if (!tips.length) return null;
  return (
    <div className="slack-accuracy-suggestions" data-testid={`${props.testId}-suggestions`}>
      <h5>Suggestions</h5>
      {tips.map((tip) => (
        <p key={tip.id} className="hint" data-testid={`${props.testId}-tip-${tip.id}`}>
          <strong>{tip.title}.</strong> {tip.reason}{" "}
          <button
            type="button"
            className="btn small"
            data-testid={`${props.testId}-tip-on-${tip.id}`}
            onClick={() => props.onPatch((row) => ({ ...row, ...tip.patch }))}
          >
            Turn on
          </button>{" "}
          <button
            type="button"
            className="btn small ghost"
            data-testid={`${props.testId}-tip-hide-${tip.id}`}
            onClick={() =>
              props.onPatch((row) => ({
                ...row,
                hiddenTips: [...new Set([...(row.hiddenTips ?? []), tip.id])],
              }))
            }
          >
            Hide
          </button>
        </p>
      ))}
    </div>
  );
}
