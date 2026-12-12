import { describe, expect, it } from "vitest";
import {
  parseSlackRepoOverrides,
  parseSlackReviewer,
  SLACK_GATE_DESCRIPTION_MAX,
  slackGateBlocking,
  slackGatePending,
  slackGateStatus,
  slackGateThreadUrl,
  slackMergeGateFor,
  slackMergeGateHealth,
  type SlackPriorFinding,
} from "../index.js";

const finding = (
  severity: SlackPriorFinding["severity"],
  line: number,
  body = `Problem number ${line} that is long enough to compare`,
): SlackPriorFinding => ({ path: "src/a.ts", line, severity, body });

describe("slackGateStatus", () => {
  it("fails while findings at or above the floor are open", () => {
    const status = slackGateStatus({
      blockOn: "major",
      findings: [
        finding("blocker", 1),
        finding("major", 2),
        finding("major", 3),
        finding("nit", 4),
      ],
    });
    expect(status).toEqual({
      state: "failure",
      description: "1 blocker and 2 major findings open: fix or dismiss to unblock",
    });
  });

  it("passes when blocking findings are dismissed and says what is still open", () => {
    const major = finding("major", 2);
    const status = slackGateStatus({
      blockOn: "major",
      findings: [major, finding("minor", 5, "Rename the retry limit constant for clarity")],
      dismissed: [major],
    });
    expect(status).toEqual({
      state: "success",
      description: "No blocking findings (1 below major open)",
    });
    expect(slackGateStatus({ blockOn: "blocker", findings: [] })).toEqual({
      state: "success",
      description: "Review passed: no open findings",
    });
  });

  it("blocks on minor when asked, never on nits", () => {
    expect(
      slackGateBlocking([finding("minor", 1), finding("nit", 2)], undefined, "minor"),
    ).toHaveLength(1);
    expect(slackGateStatus({ blockOn: "minor", findings: [finding("minor", 1)] }).description).toBe(
      "1 minor finding open: fix or dismiss to unblock",
    );
  });
});

describe("slackGatePending", () => {
  it("describes a running review and new commits", () => {
    expect(slackGatePending("reviewing", { sha: "abcdef1234" })).toEqual({
      state: "pending",
      description: "Locus is reviewing abcdef1",
    });
    expect(slackGatePending("new-commits", { sha: "abcdef1234" }).description).toBe(
      "New commits (abcdef1) wait for a review",
    );
  });

  it("fails an unfinished review only with failOnError, and clips long reasons", () => {
    expect(slackGatePending("error", { detail: "over budget" })).toEqual({
      state: "pending",
      description: "Review didn't finish: over budget",
    });
    const failed = slackGatePending("error", { detail: "x".repeat(400), failOnError: true });
    expect(failed.state).toBe("failure");
    expect(failed.description.length).toBe(SLACK_GATE_DESCRIPTION_MAX);
    expect(failed.description.endsWith("…")).toBe(true);
  });
});

describe("slackMergeGateFor", () => {
  it("uses the first matching repo override's gate", () => {
    const reviewer = parseSlackReviewer({
      id: "r",
      channelId: "C1",
      mergeGate: { enabled: false },
      repoOverrides: [{ repos: ["acme/api"], mergeGate: { enabled: true, blockOn: "blocker" } }],
    })!;
    expect(slackMergeGateFor(reviewer, { owner: "acme", repo: "api" })).toMatchObject({
      enabled: true,
      blockOn: "blocker",
    });
    expect(slackMergeGateFor(reviewer, { owner: "acme", repo: "web" }).enabled).toBe(false);
  });

  it("keeps rows without a gate free of one", () => {
    expect(parseSlackRepoOverrides([{ repos: ["a/b"], model: "m" }])[0]).not.toHaveProperty(
      "mergeGate",
    );
  });
});

describe("slackGateThreadUrl", () => {
  it("links a thread, or nothing", () => {
    expect(slackGateThreadUrl("C0123", "1700000000.000200")).toBe(
      "https://slack.com/archives/C0123/p1700000000000200",
    );
    expect(slackGateThreadUrl("C0123", undefined)).toBeUndefined();
    expect(slackGateThreadUrl("bad id", "1.2")).toBeUndefined();
  });
});

describe("slackMergeGateHealth", () => {
  const reviewer = (gate: Record<string, unknown>, overrides: unknown[] = []) =>
    parseSlackReviewer({ id: "r", channelId: "C1", mergeGate: gate, repoOverrides: overrides })!;

  it("says nothing when every gate is off", () => {
    expect(slackMergeGateHealth(reviewer({ enabled: false }), { forgeKinds: ["github"] })).toEqual(
      [],
    );
  });

  it("notes how to require the check, counting repo override gates", () => {
    const [note] = slackMergeGateHealth(
      reviewer({ enabled: false }, [
        { repos: ["acme/api"], mergeGate: { enabled: true, context: "ci/locus" } },
      ]),
      { forgeKinds: ["github"] },
    );
    expect(note).toMatchObject({ status: "ok", detail: expect.stringContaining("`ci/locus`") });
  });

  it("warns on a refused status; Azure DevOps takes a PR status like the others", () => {
    const refused = slackMergeGateHealth(reviewer({ enabled: true }), {
      forgeKinds: ["github"],
      lastError: { at: "2026-12-08T10:00:00Z", pr: "acme/api#7", message: "HTTP 403" },
    });
    expect(refused[0]).toMatchObject({
      status: "warn",
      fix: expect.stringContaining("Commit statuses: write"),
    });
    expect(
      slackMergeGateHealth(reviewer({ enabled: true }), { forgeKinds: ["azuredevops"] })[0],
    ).toMatchObject({ status: "ok", fix: expect.stringContaining("Azure DevOps") });
  });
});
