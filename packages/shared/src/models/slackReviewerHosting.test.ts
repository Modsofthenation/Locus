import { describe, expect, it } from "vitest";
import type { LocusConfig } from "./config.js";
import { activeSlackReviewers, parseSlackReviewer } from "./slackReviewerConfig.js";
import {
  buildSlackReviewerExport,
  forgeTokenEnvName,
  markSlackReviewersHostedElsewhere,
  mergeSlackReviewerImport,
  parseSlackReviewerExport,
  providerKeyEnvName,
  selectSlackReviewers,
} from "./slackReviewerHosting.js";

const now = new Date("2026-12-07T10:00:00.000Z");

function reviewer(extra: Record<string, unknown> = {}) {
  return parseSlackReviewer({ id: "r1", name: "API reviewer", channelId: "C1", ...extra })!;
}

const config = {
  providers: [
    {
      id: "p-a",
      name: "Team key",
      kind: "anthropic",
      baseUrl: "https://a",
      apiKey: "••••••••",
      enabled: true,
    },
    {
      id: "p-o",
      name: "Router",
      kind: "openrouter",
      baseUrl: "https://o",
      apiKey: "",
      enabled: false,
    },
    {
      id: "p-cli",
      name: "CLI",
      kind: "claude-code",
      baseUrl: "",
      apiKey: "",
      enabled: true,
      cli: {},
    },
  ],
  forges: [
    {
      id: "gh",
      kind: "github",
      name: "GitHub",
      apiBaseUrl: "https://api.github.com",
      token: "••••••••",
    },
    { id: "gl", kind: "gitlab", name: "GitLab", apiBaseUrl: "https://gitlab.com/api/v4" },
  ],
  integrations: [
    {
      id: "s",
      kind: "slack",
      name: "Slack",
      enabled: true,
      baseUrl: "",
      userToken: "••••••••",
      appToken: "••••••••",
    },
  ],
} as unknown as Pick<LocusConfig, "providers" | "forges" | "integrations">;

describe("hostedElsewhere", () => {
  it("round-trips through the parser and keeps the reviewer out of the active list", () => {
    const row = reviewer({ hostedElsewhere: { host: "review-vm", at: now.toISOString() } });
    expect(row.hostedElsewhere).toEqual({ host: "review-vm", at: now.toISOString() });
    expect(activeSlackReviewers([row])).toEqual([]);
    expect(activeSlackReviewers([reviewer()])).toHaveLength(1);
    expect(reviewer({ hostedElsewhere: "yes" }).hostedElsewhere).toBeUndefined();
    expect("hostedElsewhere" in reviewer()).toBe(false);
  });

  it("marks only the picked reviewers and turns them off", () => {
    const rows = [reviewer(), reviewer({ id: "r2", name: "Web" })];
    const out = markSlackReviewersHostedElsewhere(rows, ["r1"], " review-vm ", now);
    expect(out[0]).toMatchObject({
      enabled: false,
      hostedElsewhere: { host: "review-vm", at: now.toISOString() },
    });
    expect(out[1]).toBe(rows[1]);
  });
});

describe("export", () => {
  it("lists the referenced providers without keys and the variables to set", () => {
    const row = reviewer({
      providerId: "p-a",
      modelRoutes: [{ when: {}, providerId: "p-o", model: "m" }],
    });
    const file = buildSlackReviewerExport(config, [row], now);
    expect(file.providers).toEqual([
      { id: "p-a", kind: "anthropic", name: "Team key", baseUrl: "https://a" },
      { id: "p-o", kind: "openrouter", name: "Router", baseUrl: "https://o" },
    ]);
    expect(JSON.stringify(file)).not.toContain("••••");
    expect(file.secrets).toEqual([
      "LOCUS_SLACK_USER_TOKEN",
      "LOCUS_SLACK_BOT_TOKEN",
      "LOCUS_SLACK_APP_TOKEN",
      "LOCUS_FORGE_TOKEN_GITHUB",
      "LOCUS_API_KEY_ANTHROPIC",
      "LOCUS_API_KEY_OPENROUTER",
    ]);
  });

  it("asks for the default provider's key when the reviewer pins none, and drops the mark", () => {
    const row = reviewer({ postAs: "user", hostedElsewhere: { host: "x", at: "" } });
    const file = buildSlackReviewerExport(config, [row], now);
    expect(file.reviewers[0]).not.toHaveProperty("hostedElsewhere");
    expect(file.secrets).toContain("LOCUS_API_KEY_ANTHROPIC");
    expect(file.secrets).not.toContain("LOCUS_SLACK_BOT_TOKEN");
    expect(file.secrets).not.toContain("LOCUS_API_KEY_CLAUDE_CODE");
  });

  it("selects by id or name and rejects unknown picks", () => {
    const rows = [reviewer(), reviewer({ id: "r2", name: "Web" })];
    expect(selectSlackReviewers(rows, []).length).toBe(2);
    expect(selectSlackReviewers(rows, ["Web"]).map((r) => r.id)).toEqual(["r2"]);
    expect(() => selectSlackReviewers(rows, ["nope"])).toThrow(/No reviewer named nope/);
  });

  it("names variables in the documented form", () => {
    expect(providerKeyEnvName("cursor-cli")).toBe("LOCUS_API_KEY_CURSOR_CLI");
    expect(forgeTokenEnvName("azuredevops")).toBe("LOCUS_FORGE_TOKEN_AZUREDEVOPS");
  });
});

describe("import", () => {
  it("rejects files that aren't exports or come from a newer version", () => {
    expect(() => parseSlackReviewerExport({ reviewers: [] })).toThrow(/Not a reviewers export/);
    expect(() =>
      parseSlackReviewerExport({ kind: "locus.slack-reviewers", version: 99, reviewers: [] }),
    ).toThrow(/newer Locus/);
  });

  it("replaces by id, appends new ones, clears the mark and remaps providers by kind", () => {
    const file = parseSlackReviewerExport(
      JSON.parse(
        JSON.stringify(
          buildSlackReviewerExport(
            config,
            [
              reviewer({ providerId: "p-a", name: "API v2" }),
              reviewer({ id: "r9", name: "New", providerId: "p-o", shadows: [] }),
            ],
            now,
          ),
        ),
      ),
    );
    const current = [reviewer({ hostedElsewhere: { host: "srv", at: "" }, enabled: false })];
    const out = mergeSlackReviewerImport(
      current,
      file,
      [{ id: "anthropic", kind: "anthropic", name: "Anthropic" }],
      parseSlackReviewer,
    );
    expect(out.replaced).toEqual(["API v2"]);
    expect(out.added).toEqual(["New"]);
    expect(out.reviewers[0]).not.toHaveProperty("hostedElsewhere");
    expect(out.reviewers[0]!.providerId).toBe("anthropic");
    expect(out.reviewers[1]!.providerId).toBe("p-o");
    expect(out.notes).toEqual([
      "Provider Team key (p-a) is Anthropic (anthropic) here.",
      "Provider Router (openrouter) isn't set up here. Reviews use the default provider until you add it.",
    ]);
  });
});
