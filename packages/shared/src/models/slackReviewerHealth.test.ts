import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "./slackReviewer.js";
import {
  slackFixLoopHealth,
  slackReviewerHealthStatus,
  slackReviewerNeededScopes,
} from "./slackReviewerHealth.js";

describe("reviewer health helpers", () => {
  it("needs chat:write on the posting token, and more only for the features in use", () => {
    const base = parseSlackReviewer({ id: "r", channelId: "C1" })!;
    expect(slackReviewerNeededScopes(base).map((row) => `${row.token}:${row.scope}`)).toEqual([
      "bot:chat:write",
    ]);
    const more = parseSlackReviewer({
      id: "r",
      channelId: "C1",
      postAs: "user",
      reactions: true,
      authorSlackIds: { alice: "U0123ABCD" },
    })!;
    expect(slackReviewerNeededScopes(more)).toEqual([
      expect.objectContaining({ scope: "chat:write", token: "user", required: true }),
      expect.objectContaining({ scope: "reactions:write", token: "user", required: false }),
      expect.objectContaining({ scope: "users:read", token: "user", required: false }),
    ]);
  });

  it("reports the worst status", () => {
    expect(slackReviewerHealthStatus([])).toBe("ok");
    expect(slackReviewerHealthStatus([{ status: "ok" }, { status: "warn" }])).toBe("warn");
    expect(slackReviewerHealthStatus([{ status: "fail" }, { status: "warn" }])).toBe("fail");
  });
});

describe("fix loop health", () => {
  const reviewer = (extra: Record<string, unknown>) =>
    parseSlackReviewer({ id: "r", channelId: "C1", ...extra })!;

  it("says nothing with the loop off, and warns when it can't start or can't prove", () => {
    expect(slackFixLoopHealth(reviewer({}))).toEqual([]);
    expect(slackFixLoopHealth(reviewer({ fixLoop: true, fixInThread: false }))[0]).toMatchObject({
      status: "warn",
      detail: expect.stringContaining("fixes from the thread are off"),
    });
    expect(slackFixLoopHealth(reviewer({ fixLoop: true, fixInThread: true }))[0]).toMatchObject({
      status: "warn",
      detail: expect.stringContaining("Prove findings is off"),
    });
    const proving = reviewer({ fixLoop: true, fixInThread: true, proveFindings: true });
    expect(slackFixLoopHealth(proving, { cliModel: true })[0]!.detail).toContain("CLI agent");
    expect(slackFixLoopHealth(proving)[0]).toMatchObject({ status: "ok" });
    expect(
      slackFixLoopHealth(
        reviewer({ fixLoop: { enabled: true, requireProof: false }, fixInThread: true }),
      )[0],
    ).toMatchObject({ status: "ok" });
  });
});
