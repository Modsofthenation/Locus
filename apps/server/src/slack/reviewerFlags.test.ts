import { describe, expect, it } from "vitest";
import {
  SLACK_REVIEW_FLAG_CONTEXT_DEFAULT,
  type IntegrationAccount,
  type SlackReviewer,
} from "@locus/shared";
import { flagAccount, readFlagContext } from "./reviewerFlags.js";

const ld = {
  id: "ld",
  kind: "launchdarkly",
  enabled: true,
  baseUrl: "https://app.launchdarkly.com",
  token: "api-1",
} as IntegrationAccount;
const unleash = {
  id: "u",
  kind: "unleash",
  enabled: true,
  baseUrl: "https://unleash.acme.dev/",
  token: "u-1",
} as IntegrationAccount;

const files = [
  {
    path: "src/auth/refresh.ts",
    patch: `@@ -10,3 +10,5 @@\n+if (useFlag("new_refresh")) {\n+  refresh();\n+}\n-if (isEnabled("legacy")) old();\n const x = 1;`,
  },
  { path: "src/billing/pay.ts", patch: `@@ -1,1 +1,2 @@\n+pay();` },
];

function reviewer(over: Partial<SlackReviewer["flagContext"]> = {}) {
  return { ignorePaths: [], flagContext: { ...SLACK_REVIEW_FLAG_CONTEXT_DEFAULT, ...over } };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("readFlagContext", () => {
  it("does nothing when off", async () => {
    const read = await readFlagContext({
      reviewer: reviewer({ enabled: false }),
      files,
      integrations: [ld],
    });
    expect(read.section).toBe("");
    expect(read.note).toBe("");
  });

  it("scans the diff with no provider and no network", async () => {
    let calls = 0;
    const read = await readFlagContext({
      reviewer: reviewer(),
      files,
      integrations: [ld],
      fetchFn: (async () => {
        calls++;
        return json({});
      }) as typeof fetch,
    });
    expect(calls).toBe(0);
    expect(read.scan.added.map((r) => r.key)).toEqual(["new_refresh"]);
    expect(read.scan.removed.map((r) => r.key)).toEqual(["legacy"]);
    expect(read.section).toContain("Changes payments code with no flag check");
    expect(read.note).toBe(
      "Feature flags: 1 check added, 1 check removed, 1 risky file without a flag",
    );
    expect(read.usage).toBe("flags: 2 checks");
  });

  it("reads LaunchDarkly rollout and handles a missing flag and an error", async () => {
    const urls: string[] = [];
    const auth: string[] = [];
    const read = await readFlagContext({
      reviewer: reviewer({ provider: "launchdarkly" }),
      files,
      integrations: [ld],
      fetchFn: (async (url: string, init?: RequestInit) => {
        urls.push(url);
        auth.push(String((init?.headers as Record<string, string>).Authorization));
        if (url.includes("/new_refresh")) {
          return json({
            variations: [{ value: true }, { value: false }],
            environments: { production: { on: true, fallthrough: { variation: 0 } } },
          });
        }
        return json({ message: "nope" }, 404);
      }) as unknown as typeof fetch,
    });
    expect(urls[0]).toBe(
      "https://app.launchdarkly.com/api/v2/flags/default/new_refresh?env=production&summary=0",
    );
    expect(auth).toEqual(["api-1", "api-1"]);
    expect(read.rollouts).toEqual([
      { key: "new_refresh", state: "on", percent: 100, detail: "on for everyone in production" },
      { key: "legacy", state: "missing", detail: "not found" },
    ]);
    expect(read.section).toContain("so the gated code is effectively live for everyone");
    expect(read.usage).toBe("flags: new_refresh 100%, legacy not found");
    expect(read.note).toContain("rollout of 2 (LaunchDarkly)");
  });

  it("notes errors without failing, and skips rollout for a pinned replay", async () => {
    const failing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const read = await readFlagContext({
      reviewer: reviewer({ provider: "unleash" }),
      files,
      integrations: [unleash],
      fetchFn: failing,
    });
    expect(read.rollouts).toEqual([]);
    expect(read.note).toContain("couldn't read new_refresh: ECONNREFUSED");
    expect(read.section).toContain("Adds a check of `new_refresh`");

    let calls = 0;
    await readFlagContext({
      reviewer: reviewer({ provider: "unleash" }),
      files,
      integrations: [unleash],
      pinned: true,
      fetchFn: (async () => {
        calls++;
        return json({});
      }) as typeof fetch,
    });
    expect(calls).toBe(0);
  });

  it("reads Unleash rollout", async () => {
    const read = await readFlagContext({
      reviewer: reviewer({ provider: "unleash" }),
      files: [files[0]!],
      integrations: [unleash],
      fetchFn: (async (url: string) => {
        expect(url).toMatch(
          /^https:\/\/unleash\.acme\.dev\/api\/admin\/projects\/default\/features\//,
        );
        return json({
          environments: [
            {
              name: "production",
              enabled: true,
              strategies: [{ name: "flexibleRollout", parameters: { rollout: "25" } }],
            },
          ],
        });
      }) as unknown as typeof fetch,
    });
    expect(read.rollouts[0]).toMatchObject({ key: "new_refresh", state: "partial", percent: 25 });
    expect(read.section).toContain("about 25% of traffic reaches it");
  });
});

describe("flagAccount", () => {
  it("needs the provider's kind and a token", () => {
    expect(flagAccount("none", [ld])).toBeUndefined();
    expect(flagAccount("launchdarkly", [unleash])).toBeUndefined();
    expect(flagAccount("launchdarkly", [{ ...ld, token: "" }])).toBeUndefined();
    expect(flagAccount("launchdarkly", [unleash, ld])?.id).toBe("ld");
  });
});
