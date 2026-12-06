/** Reviews → Reviewers → a reviewer → Per repo and per request. */
import type { AiProvider, SlackReviewer } from "@locus/shared";
import {
  ModelRoutesField,
  RepoOverridesField,
  RequestModelsField,
} from "./SlackReviewerRepoSettings";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/** Repo overrides, model routes and models a request may ask for. */
export function SlackReviewerPerRepoSection(props: {
  reviewer: SlackReviewer;
  modelProviders: AiProvider[];
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch, modelProviders } = props;
  return (
    <details className="slack-reviewer-details">
      <summary>Per repo and per request</summary>
      <RepoOverridesField
        reviewer={reviewer}
        providers={modelProviders}
        onCommit={(repoOverrides) => onPatch({ repoOverrides })}
      />
      <ModelRoutesField
        reviewer={reviewer}
        providers={modelProviders}
        onCommit={(modelRoutes) => onPatch({ modelRoutes })}
      />
      <RequestModelsField
        reviewer={reviewer}
        providers={modelProviders}
        onCommit={(requestModels) => onPatch({ requestModels })}
      />
    </details>
  );
}
