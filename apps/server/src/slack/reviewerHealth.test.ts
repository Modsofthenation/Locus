import { describe, expect, it } from "vitest";
import {
  parseSlackReviewer,
  type AiProvider,
  type LocusConfig,
  type SlackReviewer,
  type SlackStatus,
} from "@locus/shared";
import { SlackApi } from "./slackApi.js";
import { runSlackReviewerHealth, type SlackReviewerHealthDeps } from "./reviewerHealth.js";

const provider = {
  id: "anthropic",
  name: "Anthropic",
  kind: "anthropic",
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-test",
  models: ["m1"],
  defaultModel: "m1",
  enabled: true,
  extraHeaders: {},
  inputUsdPerMillion: 3,
  outputUsdPerMillion: 15,
} as unknown as AiProvider;

const slackAccount = {
  id: "slack",
  kind: "slack",
  name: "Slack",
  enabled: true,
  userToken: "xoxp-1",
  token: "xoxb-1",
  teamName: "Acme",
};

const github = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  token: "ghp",
  apiBaseUrl: "https://api.github.com",
};

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({ id: "r1", channelId: "C1", ...over })!;
}

function deps(
  over: Omit<Partial<SlackReviewerHealthDeps>, "config"> & {
    config?: Record<string, unknown>;
  } = {},
) {
  const forgeReads: string[] = [];
  const base: SlackReviewerHealthDeps = {
    config: {
      providers: [provider],
      forges: [github],
      integrations: [slackAccount],
      budgets: { dailyUsd: 5 },
      ...over.config,
    } as unknown as LocusConfig,
    now: () => Date.UTC(2026, 11, 2),
    slackStatus: () => ({ socket: "up" }) as SlackStatus,
    slackProbe: async () => ({
      user: { scopes: ["chat:write", "reactions:write", "users:read"], member: true },
      bot: { scopes: ["chat:write"], member: true },
    }),
    eventsLive: true,
    channelPollSec: 30,
    forge: {
      getPull: async () => {
        throw new Error("unused");
      },
      postReview: async () => undefined as never,
      listPulls: async (_account, owner, repo) => {
        forgeReads.push(`${owner}/${repo}`);
        if (repo === "missing") throw new Error("404 Not Found");
        return [];
      },
    },
  };
  const { config: _config, ...rest } = over;
  return { deps: { ...base, ...rest }, forgeReads };
}

function byId(report: Awaited<ReturnType<typeof runSlackReviewerHealth>>) {
  return Object.fromEntries(report.checks.map((row) => [row.id, row]));
}

describe("reviewer health check", () => {
  it("is all ok on a complete setup", async () => {
    const { deps: d } = deps();
    const report = await runSlackReviewerHealth(reviewer(), d);
    expect(report.status).toBe("ok");
    expect(report.reviewerId).toBe("r1");
    expect(report.at).toBe("2026-12-02T00:00:00.000Z");
    expect(report.checks.map((row) => row.id)).toEqual([
      "slack-signed-in",
      "channel",
      "channel-member",
      "scope:chat:write",
      "socket-mode",
      "forge-account",
      "provider",
      "budgets",
      "production-context",
    ]);
    expect(report.checks.every((row) => !row.fix)).toBe(true);
  });

  it("fails without a Slack sign-in, and stops the Slack checks there", async () => {
    const { deps: d } = deps({ config: { integrations: [] } });
    const checks = byId(await runSlackReviewerHealth(reviewer(), d));
    expect(checks["slack-signed-in"]).toMatchObject({ status: "fail", fix: expect.any(String) });
    expect(checks["channel"]).toBeUndefined();
  });

  it("flags a channel off the allowlist, an app not in the channel and missing scopes", async () => {
    const { deps: d } = deps({
      config: { integrations: [{ ...slackAccount, allowedSlackChannelIds: ["C9"] }] },
      slackProbe: async () => ({
        user: { scopes: ["chat:write"] },
        bot: { scopes: ["chat:write"], member: false },
      }),
    });
    const report = await runSlackReviewerHealth(reviewer({ reactions: true, postAs: "user" }), d);
    const checks = byId(report);
    expect(report.status).toBe("fail");
    expect(checks["channel"]!.status).toBe("fail");
    expect(checks["scope:reactions:write"]).toMatchObject({ status: "warn" });
    expect(checks["scope:reactions:write"]!.fix).toContain("reactions:write");

    const bot = byId(
      await runSlackReviewerHealth(reviewer(), deps({ slackProbe: d.slackProbe }).deps),
    );
    expect(bot["channel-member"]).toMatchObject({
      status: "fail",
      fix: "Invite the app in the channel: /invite @Locus.",
    });
  });

  it("warns when Slack can't be asked or Socket Mode is off", async () => {
    const { deps: d } = deps({
      slackProbe: async () => {
        throw new Error("offline");
      },
      slackStatus: () => ({ socket: "off" }) as unknown as SlackStatus,
      eventsLive: false,
    });
    const checks = byId(await runSlackReviewerHealth(reviewer(), d));
    expect(checks["channel-member"]!.status).toBe("warn");
    expect(checks["scope:chat:write"]!.status).toBe("warn");
    expect(checks["socket-mode"]).toMatchObject({ status: "warn" });
    expect(checks["socket-mode"]!.detail).toContain("every 30 s");
  });

  it("reads each exact repo once and reports the ones it can't", async () => {
    const { deps: d, forgeReads } = deps();
    const checks = byId(
      await runSlackReviewerHealth(
        reviewer({ autoReview: true, repos: ["acme/api", "acme/missing", "acme/*"] }),
        d,
      ),
    );
    expect(forgeReads).toEqual(["acme/api", "acme/missing"]);
    expect(checks["forge-repo:acme/api"]!.status).toBe("ok");
    expect(checks["forge-repo:acme/missing"]).toMatchObject({ status: "fail" });
    expect(checks["forge-repo:acme/missing"]!.detail).toContain("404 Not Found");

    const none = byId(await runSlackReviewerHealth(reviewer({ autoReview: true }), d));
    expect(none["auto-review-repos"]!.status).toBe("fail");
    const noForge = byId(
      await runSlackReviewerHealth(reviewer(), deps({ config: { forges: [] } }).deps),
    );
    expect(noForge["forge-account"]!.status).toBe("fail");
  });

  it("checks the model, the price for the cost cap, approvals and spend caps", async () => {
    const unpriced = {
      ...provider,
      inputUsdPerMillion: undefined,
      outputUsdPerMillion: undefined,
      models: ["unknown-model-x"],
      defaultModel: "unknown-model-x",
    };
    const { deps: d } = deps({ config: { providers: [unpriced], budgets: {} } });
    const checks = byId(
      await runSlackReviewerHealth(reviewer({ maxCostUsd: 1, forgeMode: "verdict" }), d),
    );
    expect(checks["provider"]!.status).toBe("ok");
    expect(checks["price"]!.status).toBe("warn");
    expect(checks["forge-mode"]!.status).toBe("warn");
    expect(checks["budgets"]).toMatchObject({ status: "ok" });
    expect(checks["budgets"]!.detail).toContain("$1");

    const nothing = byId(
      await runSlackReviewerHealth(
        reviewer(),
        deps({ config: { providers: [], budgets: {} } }).deps,
      ),
    );
    expect(nothing["provider"]!.status).toBe("fail");
    expect(nothing["budgets"]!.status).toBe("warn");
  });
});

describe("Slack token probe", () => {
  const account = {
    id: "s1",
    kind: "slack",
    name: "Slack",
    enabled: true,
    baseUrl: "https://slack.com/api",
    token: "xoxb-bot",
    userToken: "xoxp-user",
  } as const;

  it("reads scopes from auth.test and membership from conversations.info, never throwing", async () => {
    const urls: string[] = [];
    const fetchFn: typeof fetch = async (url) => {
      urls.push(String(url));
      if (String(url).includes("auth.test")) {
        return new Response(JSON.stringify({ ok: true }), {
          headers: {
            "Content-Type": "application/json",
            "x-oauth-scopes": "chat:write, reactions:write",
          },
        });
      }
      return new Response(JSON.stringify({ ok: true, channel: { is_member: false } }), {
        headers: { "Content-Type": "application/json" },
      });
    };
    const api = new SlackApi(fetchFn);
    expect(await api.probeChannel(account, "C1", "bot")).toEqual({
      scopes: ["chat:write", "reactions:write"],
      member: false,
    });
    expect(urls[1]).toContain("conversations.info?channel=C1");

    const down = new SlackApi(async () => {
      throw new Error("offline");
    });
    expect(await down.probeChannel(account, "C1", "user")).toEqual({ error: "offline" });
    expect(await api.probeChannel({ ...account, token: "" }, "C1", "bot")).toEqual({
      error: "no bot token",
    });
  });
});

describe("reviewer health check: analyzers", () => {
  const analyzers = {
    semgrep: { configs: ["p/default"] },
    astGrep: { rulesDir: "/opt/rules" },
  };

  it("says nothing when no analyzer is set", async () => {
    const checks = byId(await runSlackReviewerHealth(reviewer(), deps().deps));
    expect(Object.keys(checks).filter((id) => id.startsWith("analyzer"))).toEqual([]);
  });

  it("warns when a tool isn't installed or the rules folder is missing", async () => {
    const { deps: d } = deps({ findBinary: async () => undefined, isDir: async () => false });
    const checks = byId(await runSlackReviewerHealth(reviewer({ analyzers }), d));
    expect(checks["analyzer-semgrep"]!.status).toBe("warn");
    expect(checks["analyzer-ast-grep"]!.status).toBe("warn");
    expect(checks["analyzer-ast-grep"]!.detail).toContain("isn't on the server's PATH");

    const found = deps({
      findBinary: async (name) => (name === "semgrep" ? "/usr/bin/semgrep" : "/usr/bin/sg"),
      isDir: async () => false,
    }).deps;
    const next = byId(await runSlackReviewerHealth(reviewer({ analyzers }), found));
    expect(next["analyzer-semgrep"]!.status).toBe("ok");
    expect(next["analyzer-ast-grep"]!.detail).toContain("doesn't exist");
  });

  it("is ok when both are installed with rules, and warns when the clone is off", async () => {
    const { deps: d } = deps({
      findBinary: async (name) => `/usr/bin/${name}`,
      isDir: async () => true,
    });
    const checks = byId(await runSlackReviewerHealth(reviewer({ analyzers }), d));
    expect(checks["analyzer-semgrep"]!.status).toBe("ok");
    expect(checks["analyzer-ast-grep"]!.status).toBe("ok");
    const off = byId(await runSlackReviewerHealth(reviewer({ analyzers, cloneRepo: false }), d));
    expect(off["analyzers-clone"]!.status).toBe("warn");
    expect(off["analyzer-semgrep"]).toBeUndefined();
  });
});

describe("reviewer health check: accuracy watch", () => {
  it("warns when the watch is on and there are no benchmark cases", async () => {
    const watched = reviewer({ accuracyWatch: { cadence: "weekly" } });
    const none = byId(
      await runSlackReviewerHealth(watched, deps({ benchmarkCases: async () => 0 }).deps),
    );
    expect(none["accuracy-watch"]!.status).toBe("warn");
    expect(none["accuracy-watch"]!.fix).toContain("Benchmark");
    const some = byId(
      await runSlackReviewerHealth(watched, deps({ benchmarkCases: async () => 3 }).deps),
    );
    expect(some["accuracy-watch"]).toMatchObject({
      status: "ok",
      detail: "Runs weekly on 3 benchmark cases.",
    });
    const off = byId(
      await runSlackReviewerHealth(reviewer(), deps({ benchmarkCases: async () => 0 }).deps),
    );
    expect(off["accuracy-watch"]).toBeUndefined();
  });
});

describe("reviewer health check: outcome watch", () => {
  it("notes when the watch has neither commits nor Sentry to read", async () => {
    const on = reviewer({ outcomeWatch: { enabled: true } });
    const none = byId(await runSlackReviewerHealth(on, deps().deps));
    expect(none["outcome-watch"]).toMatchObject({ status: "ok" });
    expect(none["outcome-watch"]!.detail).toContain("nothing to read");
    const { deps: d } = deps();
    d.forge = { ...d.forge, listCommits: async () => [], compareCommits: async () => [] };
    expect(byId(await runSlackReviewerHealth(on, d))["outcome-watch"]).toBeUndefined();
    expect(
      byId(await runSlackReviewerHealth(reviewer(), deps().deps))["outcome-watch"],
    ).toBeUndefined();
  });
});

describe("reviewer health check: production context", () => {
  it("notes, without warning, that production context has no account to read", async () => {
    const none = byId(await runSlackReviewerHealth(reviewer(), deps().deps));
    expect(none["production-context"]).toMatchObject({ status: "ok" });
    expect(none["production-context"]!.detail).toContain("no Sentry or incident.io account");
    const sentry = { id: "s", kind: "sentry", baseUrl: "https://sentry.io", token: "t" };
    const withSentry = byId(
      await runSlackReviewerHealth(
        reviewer(),
        deps({ config: { integrations: [slackAccount, sentry] } }).deps,
      ),
    );
    expect(withSentry["production-context"]).toBeUndefined();
    const off = byId(
      await runSlackReviewerHealth(reviewer({ productionContext: false }), deps().deps),
    );
    expect(off["production-context"]).toBeUndefined();
  });
});

describe("reviewer health check: feature flags", () => {
  it("notes a rollout provider with no account, and nothing without a provider", async () => {
    const none = byId(await runSlackReviewerHealth(reviewer(), deps().deps));
    expect(none["flag-context"]).toBeUndefined();
    const ld = reviewer({ flagContext: { provider: "launchdarkly" } });
    const missing = byId(await runSlackReviewerHealth(ld, deps().deps));
    expect(missing["flag-context"]).toMatchObject({ status: "ok" });
    expect(missing["flag-context"]!.detail).toContain("no LaunchDarkly account");
    const account = {
      id: "ld",
      kind: "launchdarkly",
      baseUrl: "https://app.launchdarkly.com",
      token: "api-1",
    };
    const withAccount = byId(
      await runSlackReviewerHealth(
        ld,
        deps({ config: { integrations: [slackAccount, account] } }).deps,
      ),
    );
    expect(withAccount["flag-context"]).toBeUndefined();
  });
});

describe("reviewer health check: fix until clean", () => {
  it("warns when the loop can't start or can't prove, and is ok when it can", async () => {
    const { deps: d } = deps();
    const noThread = byId(
      await runSlackReviewerHealth(reviewer({ fixLoop: true, fixInThread: false }), d),
    );
    expect(noThread["fix-loop"]).toMatchObject({ status: "warn", fix: expect.any(String) });
    const noProof = byId(
      await runSlackReviewerHealth(reviewer({ fixLoop: true, fixInThread: true }), d),
    );
    expect(noProof["fix-loop"]!.detail).toContain("Prove findings is off");
    const ready = byId(
      await runSlackReviewerHealth(
        reviewer({ fixLoop: true, fixInThread: true, proveFindings: true }),
        d,
      ),
    );
    expect(ready["fix-loop"]).toMatchObject({ status: "ok" });
    expect(byId(await runSlackReviewerHealth(reviewer(), d))["fix-loop"]).toBeUndefined();
  });
});

describe("hosted elsewhere", () => {
  it("warns on a reviewer moved to another machine, louder when it is turned on again", async () => {
    const { deps: d } = deps();
    const mark = { host: "review-vm", at: "2026-12-07T10:00:00.000Z" };
    expect(byId(await runSlackReviewerHealth(reviewer(), d))["hosted-elsewhere"]).toBeUndefined();
    const off = byId(
      await runSlackReviewerHealth(reviewer({ enabled: false, hostedElsewhere: mark }), d),
    )["hosted-elsewhere"];
    expect(off).toMatchObject({ status: "warn", title: "Runs on another machine" });
    expect(off?.detail).toContain("Moved to review-vm since 2026-12-07");
    expect(off?.fix).toContain("locus reviewers import");
    const on = byId(await runSlackReviewerHealth(reviewer({ hostedElsewhere: mark }), d))[
      "hosted-elsewhere"
    ];
    expect(on?.detail).toContain("Turned on here");
  });
});

describe("code scanning", () => {
  it("needs a GitHub account, and shows the last refused upload", async () => {
    const { deps: d } = deps();
    expect(byId(await runSlackReviewerHealth(reviewer(), d))["code-scanning"]).toBeUndefined();
    expect(
      byId(await runSlackReviewerHealth(reviewer({ codeScanning: true }), d))["code-scanning"],
    ).toMatchObject({ status: "ok" });
    const refused = byId(
      await runSlackReviewerHealth(reviewer({ codeScanning: true }), {
        ...d,
        codeScanningError: { at: "2026-12-01T00:00:00Z", pr: "acme/api#7", message: "403" },
      }),
    )["code-scanning"];
    expect(refused).toMatchObject({ status: "warn" });
    expect(refused?.fix).toContain("security_events");
    const { deps: noGithub } = deps({ config: { forges: [] } });
    expect(
      byId(await runSlackReviewerHealth(reviewer({ codeScanning: true }), noGithub))[
        "code-scanning"
      ],
    ).toMatchObject({ status: "warn", title: "Code scanning has no GitHub account" });
  });
});
