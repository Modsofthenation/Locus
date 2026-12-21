import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "./slackReviewer.js";
import { parseSlackReviewerWebhook, slackReviewersForWebhookRepo } from "./slackReviewerWebhook.js";

describe("parseSlackReviewerWebhook", () => {
  it("reads GitHub pull_request events and keeps only the ones that change a review", () => {
    const body = { action: "opened", repository: { full_name: "acme/api" } };
    expect(parseSlackReviewerWebhook({ "X-GitHub-Event": "pull_request" }, body)).toEqual({
      forge: "github",
      event: "pull_request",
      repo: "acme/api",
      relevant: true,
    });
    for (const action of ["reopened", "ready_for_review", "synchronize"]) {
      expect(
        parseSlackReviewerWebhook({ "x-github-event": "pull_request" }, { ...body, action })
          ?.relevant,
      ).toBe(true);
    }
    expect(
      parseSlackReviewerWebhook(
        { "x-github-event": "pull_request" },
        { ...body, action: "labeled" },
      )?.relevant,
    ).toBe(false);
    expect(parseSlackReviewerWebhook({ "x-github-event": "push" }, body)?.relevant).toBe(false);
  });

  it("counts new comments on PRs, not on issues", () => {
    const repository = { full_name: "acme/api" };
    const pr = { action: "created", issue: { pull_request: {} }, repository };
    expect(parseSlackReviewerWebhook({ "x-github-event": "issue_comment" }, pr)?.relevant).toBe(
      true,
    );
    expect(
      parseSlackReviewerWebhook(
        { "x-github-event": "issue_comment" },
        { action: "created", issue: {}, repository },
      )?.relevant,
    ).toBe(false);
    expect(
      parseSlackReviewerWebhook({ "x-github-event": "issue_comment" }, { ...pr, action: "deleted" })
        ?.relevant,
    ).toBe(false);
  });

  it("marks pings", () => {
    expect(
      parseSlackReviewerWebhook({ "x-github-event": "ping" }, { repository: { full_name: "a/b" } }),
    ).toMatchObject({ ping: true, relevant: false, repo: "a/b" });
    expect(parseSlackReviewerWebhook({ "x-event-key": "diagnostics:ping" }, {})).toMatchObject({
      forge: "bitbucket",
      ping: true,
    });
  });

  it("reads Gitea and Forgejo like GitHub", () => {
    expect(
      parseSlackReviewerWebhook(
        { "x-forgejo-event": "pull_request" },
        { action: "opened", repository: { full_name: "me/tool" } },
      ),
    ).toMatchObject({ forge: "gitea", repo: "me/tool", relevant: true });
    expect(
      parseSlackReviewerWebhook(
        { "x-gitea-event": "issue_comment" },
        { action: "created", is_pull: true, repository: { full_name: "me/tool" } },
      )?.relevant,
    ).toBe(true);
  });

  it("reads GitLab merge request and note hooks", () => {
    const project = { path_with_namespace: "group/sub/app" };
    expect(
      parseSlackReviewerWebhook(
        { "x-gitlab-event": "Merge Request Hook" },
        { project, object_attributes: { action: "update" } },
      ),
    ).toMatchObject({ forge: "gitlab", repo: "group/sub/app", relevant: true });
    expect(
      parseSlackReviewerWebhook(
        { "x-gitlab-event": "Merge Request Hook" },
        { project, object_attributes: { action: "merge" } },
      )?.relevant,
    ).toBe(false);
    expect(
      parseSlackReviewerWebhook(
        { "x-gitlab-event": "Note Hook" },
        { project, object_attributes: { noteable_type: "Issue" } },
      )?.relevant,
    ).toBe(false);
  });

  it("reads Bitbucket pull request events", () => {
    const body = { repository: { full_name: "team/repo" } };
    expect(parseSlackReviewerWebhook({ "x-event-key": "pullrequest:updated" }, body)).toMatchObject(
      { forge: "bitbucket", repo: "team/repo", relevant: true },
    );
    expect(
      parseSlackReviewerWebhook({ "x-event-key": "pullrequest:fulfilled" }, body)?.relevant,
    ).toBe(false);
  });

  it("is undefined without a forge header", () => {
    expect(parseSlackReviewerWebhook({}, { repository: { full_name: "a/b" } })).toBeUndefined();
  });
});

describe("slackReviewersForWebhookRepo", () => {
  const reviewer = (id: string, repos: string[], autoReview = true) =>
    parseSlackReviewer({ id, channelId: "C1", repos, autoReview })!;

  it("matches exact entries case-insensitively and globs, and needs autoReview", () => {
    const rows = [
      reviewer("exact", ["Acme/API"]),
      reviewer("glob", ["acme/*"]),
      reviewer("other", ["beta/api"]),
      reviewer("off", ["acme/api"], false),
    ];
    expect(slackReviewersForWebhookRepo(rows, "acme/api").map((row) => row.id)).toEqual([
      "exact",
      "glob",
    ]);
    expect(slackReviewersForWebhookRepo(rows, "")).toEqual([]);
  });
});
