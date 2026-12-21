import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "./slackReviewer.js";
import {
  buildSlackReviewerHome,
  parseSlackSlashReview,
  pickSlackSlashReviewer,
} from "./slackReviewerHome.js";

describe("parseSlackSlashReview", () => {
  it("reads the PR link and keeps the rest as options", () => {
    expect(parseSlackSlashReview("https://github.com/acme/api/pull/12 include nits")).toMatchObject(
      {
        kind: "review",
        url: "https://github.com/acme/api/pull/12",
        pr: { owner: "acme", repo: "api", number: 12 },
        rest: "include nits",
      },
    );
    expect(
      parseSlackSlashReview("with opus <https://gitlab.com/g/app/-/merge_requests/3|!3>"),
    ).toMatchObject({ kind: "review", rest: "with opus", pr: { number: 3 } });
  });

  it("asks for help on empty or unknown input", () => {
    expect(parseSlackSlashReview("")).toEqual({ kind: "help" });
    expect(parseSlackSlashReview("help")).toEqual({ kind: "help" });
    expect(parseSlackSlashReview("please review my thing")).toMatchObject({ kind: "invalid" });
    expect(parseSlackSlashReview("https://example.com/nope")).toMatchObject({ kind: "invalid" });
  });
});

describe("pickSlackSlashReviewer", () => {
  const pr = parseSlackSlashReview("https://github.com/acme/api/pull/1");
  if (pr.kind !== "review") throw new Error("expected a review");
  const a = parseSlackReviewer({ id: "a", channelId: "C1", repos: ["acme/*"] })!;
  const b = parseSlackReviewer({ id: "b", channelId: "C2", repos: ["acme/api"] })!;
  const other = parseSlackReviewer({ id: "o", channelId: "C3", repos: ["beta/web"] })!;

  it("prefers the reviewer of the channel it was typed in, then any that covers the repo", () => {
    expect(pickSlackSlashReviewer([a, b, other], "C2", pr.pr)?.id).toBe("b");
    expect(pickSlackSlashReviewer([a, b, other], "C9", pr.pr)?.id).toBe("a");
    expect(pickSlackSlashReviewer([a, b, other], "C3", pr.pr)?.id).toBe("a");
    expect(pickSlackSlashReviewer([other], "C3", pr.pr)).toBeUndefined();
  });
});

describe("buildSlackReviewerHome", () => {
  const row = {
    label: "acme/api#1",
    url: "https://github.com/acme/api/pull/1",
    title: "Fix <thing>",
    outcome: "commented" as const,
    at: "2026-12-01T00:00:00Z",
    open: 3,
    blockers: 1,
    majors: 2,
    reviewer: "API",
    threadUrl: "https://slack.com/archives/C1/p1",
  };

  it("lists the person's PRs and the latest reviews", () => {
    const view = buildSlackReviewerHome({
      reviewers: [{ name: "API", channelId: "C1" }],
      mine: [row],
      mapped: true,
      recent: [row],
    });
    expect(view.type).toBe("home");
    const text = JSON.stringify(view.blocks);
    expect(text).toContain("Fix &lt;thing&gt;");
    expect(text).toContain("1 blocker · 2 major · 3 open");
    expect(text).toContain("<https://slack.com/archives/C1/p1|thread>");
    expect(text).toContain("<#C1>");
  });

  it("says how to map a login when nothing maps to the person", () => {
    const text = JSON.stringify(
      buildSlackReviewerHome({ reviewers: [], mine: [], mapped: false, recent: [] }).blocks,
    );
    expect(text).toContain("PR authors in Slack");
    expect(text).toContain("No reviews yet");
  });
});
