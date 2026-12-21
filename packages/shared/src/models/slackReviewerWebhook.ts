/**
 * Forge webhooks that wake Slack reviewers (`POST /api/hooks/slack-reviewers`). A webhook is only a
 * wake-up: it names the repo, and the reviewer runs its usual `autoReview` read for it at once
 * instead of waiting for the next poll. Polling stays on as a slow fallback, so a missed or
 * misconfigured webhook delays a review rather than losing it.
 *
 * Pure helpers; signature checks and the route are in `apps/server/src/http/slackReviewerWebhookRoutes.ts`.
 */
import { slackAutoReviewRepos, expandSlackAutoReviewGlobs } from "./slackReviewerAuto.js";
import type { SlackReviewer } from "./slackReviewer.js";

/** Largest body the route reads. Forge PR payloads embed the PR body and can pass 64 KB. */
export const SLACK_REVIEWER_WEBHOOK_MAX_BYTES = 2 * 1024 * 1024;

/**
 * While a reviewer has had a webhook in this window, its `autoReview` poll slows to
 * `SLACK_REVIEWER_WEBHOOK_FALLBACK_POLL_MS`: the webhook carries the news, the poll is a safety net.
 */
export const SLACK_REVIEWER_WEBHOOK_LIVE_MS = 60 * 60_000;
export const SLACK_REVIEWER_WEBHOOK_FALLBACK_POLL_MS = 15 * 60_000;

export type SlackReviewerWebhookForge = "github" | "gitlab" | "gitea" | "bitbucket";

export interface SlackReviewerWebhookEvent {
  forge: SlackReviewerWebhookForge;
  /** The forge's event name, e.g. `pull_request`, `Merge Request Hook`, `pullrequest:created`. */
  event: string;
  /** `owner/repo` (GitLab: the full `group/subgroup/project` path). */
  repo?: string;
  /** A ping or test delivery: answered OK, wakes nothing. */
  ping?: boolean;
  /**
   * The event can change what `autoReview` would do: a PR opened, reopened, marked ready or
   * pushed to, or a comment on a PR (for "@locus review"). Other events are acknowledged only.
   */
  relevant: boolean;
}

type Headers = Record<string, string | undefined>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const GITHUB_PULL_ACTIONS = new Set([
  "opened",
  "reopened",
  "ready_for_review",
  "synchronize",
  "converted_to_draft",
]);
const GITLAB_MR_ACTIONS = new Set(["open", "reopen", "update"]);

/**
 * Read which forge sent a delivery, which repo it is about and whether it matters to a reviewer.
 * Header names are matched case-insensitively. Undefined when no forge header is present.
 */
export function parseSlackReviewerWebhook(
  rawHeaders: Headers,
  body: unknown,
): SlackReviewerWebhookEvent | undefined {
  const headers: Headers = {};
  for (const [key, value] of Object.entries(rawHeaders)) headers[key.toLowerCase()] = value;
  const payload = record(body) ?? {};
  const repository = record(payload.repository);

  const gitea = headers["x-gitea-event"] ?? headers["x-forgejo-event"] ?? headers["x-gogs-event"];
  const github = headers["x-github-event"];
  if (gitea || github) {
    const event = (gitea ?? github)!.trim();
    const forge: SlackReviewerWebhookForge = gitea ? "gitea" : "github";
    const repo = str(repository?.full_name);
    if (event === "ping")
      return { forge, event, ping: true, relevant: false, ...(repo ? { repo } : {}) };
    const action = str(payload.action);
    let relevant = false;
    if (event === "pull_request") relevant = !action || GITHUB_PULL_ACTIONS.has(action);
    else if (event === "issue_comment") {
      // GitHub sets `issue.pull_request` on PR comments; Gitea sets `is_pull`.
      const issue = record(payload.issue);
      relevant = Boolean(issue?.pull_request || issue?.is_pull || payload.is_pull);
      if (action && action !== "created") relevant = false;
    } else if (event === "pull_request_review_comment" || event === "pull_request_comment") {
      relevant = !action || action === "created";
    }
    return { forge, event, relevant, ...(repo ? { repo } : {}) };
  }

  const gitlab = headers["x-gitlab-event"];
  if (gitlab) {
    const event = gitlab.trim();
    const project = record(payload.project);
    const repo = str(project?.path_with_namespace);
    const attrs = record(payload.object_attributes);
    let relevant = false;
    if (event === "Merge Request Hook") {
      const action = str(attrs?.action);
      relevant = !action || GITLAB_MR_ACTIONS.has(action);
    } else if (event === "Note Hook") {
      relevant = str(attrs?.noteable_type) === "MergeRequest";
    }
    const ping = event === "System Hook" || payload.object_kind === "test";
    return {
      forge: "gitlab",
      event,
      relevant,
      ...(ping ? { ping } : {}),
      ...(repo ? { repo } : {}),
    };
  }

  const bitbucket = headers["x-event-key"];
  if (bitbucket) {
    const event = bitbucket.trim();
    const repo = str(repository?.full_name);
    if (event === "diagnostics:ping")
      return { forge: "bitbucket", event, ping: true, relevant: false };
    const relevant = /^pullrequest:(created|updated|comment_created)$/.test(event);
    return { forge: "bitbucket", event, relevant, ...(repo ? { repo } : {}) };
  }
  return undefined;
}

/**
 * The reviewers a delivery about `repo` should wake: enabled, `autoReview` on, and `repo` in
 * their list, exactly (case-insensitive) or through a `*` entry such as `acme/*`.
 */
export function slackReviewersForWebhookRepo(
  reviewers: SlackReviewer[],
  repo: string,
): SlackReviewer[] {
  const wanted = repo.trim().toLowerCase();
  if (!wanted) return [];
  return reviewers.filter((reviewer) => {
    if (!reviewer.autoReview || !reviewer.repos.length) return false;
    const { exact, globs } = slackAutoReviewRepos(reviewer);
    if (exact.some((row) => row.toLowerCase() === wanted)) return true;
    return expandSlackAutoReviewGlobs(globs, [repo.trim()]).length > 0;
  });
}
