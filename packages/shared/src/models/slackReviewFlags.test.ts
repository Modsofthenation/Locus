import { describe, expect, it } from "vitest";
import {
  buildSlackReviewFlags,
  formatSlackFlagsNote,
  formatSlackFlagsUsage,
  parseLaunchDarklyRollout,
  parseUnleashRollout,
  scanSlackReviewFlags,
  slackFlagChecksInLine,
  slackFlagKeys,
  slackFlagMatchers,
  slackFlagRolloutRequest,
} from "./slackReviewFlags.js";

const settings = { helpers: [] as string[], warnUnflagged: true };

describe("slackFlagChecksInLine", () => {
  const m = slackFlagMatchers(["flags.on"]);
  it("finds keys in common SDK calls", () => {
    expect(slackFlagChecksInLine(`  if (useFlag("new-refresh")) {`, m)).toEqual([
      { key: "new-refresh", helper: "useFlag" },
    ]);
    expect(slackFlagChecksInLine(`ld.variation('beta_ui', ctx, false)`, m)[0]?.key).toBe("beta_ui");
    expect(slackFlagChecksInLine(`posthog.isFeatureEnabled("checkout-v2")`, m)[0]).toEqual({
      key: "checkout-v2",
      helper: "isFeatureEnabled",
    });
    expect(slackFlagChecksInLine(`if unleash.is_enabled("py_flag"):`, m)[0]?.key).toBe("py_flag");
    expect(slackFlagChecksInLine(`const on = useGate(Gates.NEW_NAV);`, m)[0]?.key).toBe(
      "Gates.NEW_NAV",
    );
    expect(slackFlagChecksInLine(`if (flags.on("custom")) {`, m)[0]).toEqual({
      key: "custom",
      helper: "flags.on",
    });
  });

  it("reads flags.x properties but not method calls", () => {
    expect(slackFlagChecksInLine(`{flags.newCheckout && <New />}`, m)[0]).toEqual({
      key: "newCheckout",
      helper: "flags.",
    });
    expect(slackFlagChecksInLine(`featureFlags["dark-mode"]`, m)[0]?.key).toBe("dark-mode");
    expect(slackFlagChecksInLine(`flags.forEach((f) => f)`, m)).toEqual([]);
  });

  it("ignores calls without a key and comments", () => {
    expect(slackFlagChecksInLine(`logger.isEnabled(level)`, m)).toEqual([]);
    expect(slackFlagChecksInLine(`// if (useFlag("x")) {`, m)).toEqual([]);
  });
});

const patch = (lines: string[], start = 10) =>
  `@@ -${start},${lines.length} +${start},${lines.length} @@\n${lines.join("\n")}`;

describe("scanSlackReviewFlags", () => {
  it("finds added and removed checks, and treats a moved check as neither", () => {
    const scan = scanSlackReviewFlags(
      [
        {
          path: "src/ui/nav.tsx",
          patch: patch([
            `+  if (useFlag("new-nav")) {`,
            `+    return <NewNav />;`,
            `+  }`,
            `-  if (useFlag("old-nav")) return <Old />;`,
            ` const x = 1;`,
          ]),
        },
        {
          path: "src/ui/moved.ts",
          patch: patch([`-  if (isEnabled("same")) a();`, `+  if (isEnabled("same")) b();`]),
        },
      ],
      settings,
    );
    expect(scan.added.map((r) => [r.key, r.file, r.line])).toEqual([
      ["new-nav", "src/ui/nav.tsx", 10],
    ]);
    expect(scan.removed.map((r) => r.key)).toEqual(["old-nav"]);
    // Changes inside a check this PR adds aren't "inside an existing check".
    expect(scan.guarded).toEqual([]);
  });

  it("notes changed lines inside a check that was already there", () => {
    const scan = scanSlackReviewFlags(
      [
        {
          path: "src/auth/refresh.ts",
          patch: patch(
            [
              ` if (ld.boolVariation("new_refresh", ctx, false)) {`,
              `   const t = await fetchToken();`,
              `-  cache.set(t);`,
              `+  cache.set(t, { ttl: 60 });`,
              `+  audit(t);`,
              ` }`,
              `+done();`,
            ],
            40,
          ),
        },
      ],
      settings,
    );
    expect(scan.guarded).toEqual([
      { key: "new_refresh", file: "src/auth/refresh.ts", startLine: 42, endLine: 43 },
    ]);
    // The auth file has a flag check, so it isn't "without a flag".
    expect(scan.unflagged).toEqual([]);
  });

  it("flags risky areas without a flag, skipping tests and ignored paths", () => {
    const scan = scanSlackReviewFlags(
      [
        { path: "src/billing/charge.ts", patch: patch([`+charge(amount);`]) },
        { path: "db/migrations/0042_drop.sql", patch: patch([`+ALTER TABLE x;`]) },
        { path: "src/jobs/cleanup.ts", patch: patch([`+await db.users.deleteMany({ old });`]) },
        { path: "src/auth/login.test.ts", patch: patch([`+test()`]) },
        { path: "vendor/auth/x.ts", patch: patch([`+x()`]) },
        { path: "src/ui/button.tsx", patch: patch([`+<b />`]) },
      ],
      settings,
      { ignorePaths: ["vendor/**"] },
    );
    expect(scan.unflagged).toEqual([
      { file: "src/billing/charge.ts", area: "payments" },
      { file: "db/migrations/0042_drop.sql", area: "migration" },
      { file: "src/jobs/cleanup.ts", area: "data deletion" },
    ]);
    expect(
      scanSlackReviewFlags([{ path: "src/billing/charge.ts", patch: patch([`+charge();`]) }], {
        ...settings,
        warnUnflagged: false,
      }).unflagged,
    ).toEqual([]);
  });

  it("uses custom helpers", () => {
    const scan = scanSlackReviewFlags(
      [{ path: "a.ts", patch: patch([`+if (gate.allows("k1")) {`]) }],
      { helpers: ["gate.allows"], warnUnflagged: false },
    );
    expect(scan.added[0]).toMatchObject({ key: "k1", helper: "gate.allows" });
  });
});

describe("slackFlagKeys", () => {
  it("skips enum-style constants the flag service doesn't know", () => {
    const scan = scanSlackReviewFlags(
      [
        {
          path: "a.ts",
          patch: patch([
            `+useGate(Gates.NEW_NAV);`,
            `+useFlag("real-key");`,
            `+useFlag("real-key");`,
          ]),
        },
      ],
      settings,
    );
    expect(slackFlagKeys(scan)).toEqual(["real-key"]);
  });
});

describe("parseLaunchDarklyRollout", () => {
  const base = {
    variations: [{ value: true }, { value: false }],
    environments: {} as Record<string, unknown>,
  };
  it("reads off, on, fixed and percentage fallthroughs", () => {
    const flag = (env: unknown) => ({ ...base, environments: { production: env } });
    expect(
      parseLaunchDarklyRollout("k", flag({ on: false, offVariation: 1 }), "production"),
    ).toMatchObject({
      state: "off",
      percent: 0,
    });
    expect(
      parseLaunchDarklyRollout(
        "k",
        flag({ on: true, fallthrough: { variation: 0 } }),
        "production",
      ),
    ).toMatchObject({ state: "on", percent: 100, detail: "on for everyone in production" });
    expect(
      parseLaunchDarklyRollout(
        "k",
        flag({
          on: true,
          rules: [{}],
          fallthrough: {
            rollout: {
              variations: [
                { variation: 0, weight: 25000 },
                { variation: 1, weight: 75000 },
              ],
            },
          },
        }),
        "production",
      ),
    ).toMatchObject({
      state: "partial",
      percent: 25,
      detail: "25% rollout in production (plus 1 targeting rule)",
    });
    expect(
      parseLaunchDarklyRollout(
        "k",
        flag({
          on: true,
          offVariation: 1,
          targets: [{ values: ["a", "b"] }],
          fallthrough: { variation: 1 },
        }),
        "production",
      ),
    ).toMatchObject({
      state: "targeted",
      detail: "default off in production; on through 2 individual targets",
    });
  });

  it("says when the environment is missing", () => {
    expect(parseLaunchDarklyRollout("k", base, "production").state).toBe("unknown");
    expect(parseLaunchDarklyRollout("k", null, "production").state).toBe("unknown");
  });
});

describe("parseUnleashRollout", () => {
  const flag = (env: unknown) => ({ environments: [{ name: "development", enabled: true }, env] });
  it("reads enabled, rollout percentages and targeting", () => {
    expect(
      parseUnleashRollout("k", flag({ name: "production", enabled: false }), "production"),
    ).toMatchObject({
      state: "off",
    });
    expect(
      parseUnleashRollout(
        "k",
        flag({ name: "production", enabled: true, strategies: [{ name: "default" }] }),
        "production",
      ),
    ).toMatchObject({ state: "on", percent: 100 });
    expect(
      parseUnleashRollout(
        "k",
        flag({
          name: "production",
          enabled: true,
          strategies: [
            { name: "flexibleRollout", parameters: { rollout: "30" } },
            { name: "flexibleRollout", parameters: { rollout: "100" }, constraints: [{}] },
          ],
        }),
        "production",
      ),
    ).toMatchObject({
      state: "partial",
      percent: 30,
      detail: "30% rollout in production (plus 1 targeted strategy)",
    });
    expect(
      parseUnleashRollout(
        "k",
        flag({ name: "production", enabled: true, strategies: [{ name: "userWithId" }] }),
        "production",
      ),
    ).toMatchObject({ state: "targeted" });
  });
});

describe("slackFlagRolloutRequest", () => {
  it("builds LaunchDarkly and Unleash URLs", () => {
    const s = { project: "default", environment: "production" };
    const ld = slackFlagRolloutRequest("launchdarkly", "https://app.launchdarkly.com/", s, "a b");
    expect(ld?.url).toBe(
      "https://app.launchdarkly.com/api/v2/flags/default/a%20b?env=production&summary=0",
    );
    expect(ld?.headers("api-1")).toMatchObject({ Authorization: "api-1" });
    expect(slackFlagRolloutRequest("unleash", "https://u.dev", s, "k")?.url).toBe(
      "https://u.dev/api/admin/projects/default/features/k",
    );
    expect(slackFlagRolloutRequest("none", "https://u.dev", s, "k")).toBeUndefined();
  });
});

describe("buildSlackReviewFlags", () => {
  const scan = scanSlackReviewFlags(
    [
      {
        path: "src/auth/refresh.ts",
        patch: patch([
          `+  if (useFlag("new_refresh")) {`,
          `+    a();`,
          `+  }`,
          `-if (useFlag("old")) {`,
        ]),
      },
      { path: "src/billing/pay.ts", patch: patch([`+pay();`]) },
    ],
    settings,
  );

  it("is empty with nothing about flags", () => {
    expect(
      buildSlackReviewFlags({
        scan: { added: [], removed: [], guarded: [], unflagged: [] },
        environment: "production",
        warnUnflagged: true,
      }),
    ).toBe("");
  });

  it("describes exposure with rollouts and fences the rows", () => {
    const text = buildSlackReviewFlags({
      scan,
      rollouts: [
        { key: "new_refresh", state: "on", percent: 100, detail: "on for everyone in production" },
        { key: "old", state: "partial", percent: 20, detail: "20% rollout in production" },
      ],
      environment: "production",
      warnUnflagged: true,
    });
    expect(text).toContain("Feature flags in this change (rollout in production)");
    expect(text).toContain(
      "Adds a check of `new_refresh` (useFlag) at src/auth/refresh.ts:10 (on for everyone in production), so the gated code is effectively live for everyone.",
    );
    expect(text).toContain("Exposure goes from 20% to 100%.");
    expect(text).toContain(
      "Changes payments code with no flag check in the file: src/billing/pay.ts.",
    );
    expect(text).toContain('source="feature-flags"');
  });

  it("leaves out unflagged rows when warnUnflagged is off", () => {
    const text = buildSlackReviewFlags({ scan, environment: "production", warnUnflagged: false });
    expect(text).not.toContain("billing");
  });
});

describe("notes and usage", () => {
  const scan = scanSlackReviewFlags(
    [{ path: "a.ts", patch: patch([`+useFlag("x");`, `+useFlag("y");`]) }],
    settings,
  );
  it("summarizes for the trace", () => {
    expect(formatSlackFlagsNote({ scan, provider: "launchdarkly", rollouts: 2 })).toBe(
      "Feature flags: 2 checks added; rollout of 2 (LaunchDarkly)",
    );
    expect(
      formatSlackFlagsNote({ scan, provider: "none", rollouts: 0, problems: ["x: HTTP 404"] }),
    ).toBe("Feature flags: 2 checks added; couldn't read x: HTTP 404");
  });
  it("summarizes for the usage line", () => {
    expect(formatSlackFlagsUsage(scan, [])).toBe("flags: 2 checks");
    expect(
      formatSlackFlagsUsage(scan, [
        { key: "x", state: "on", percent: 100, detail: "" },
        { key: "y", state: "off", percent: 0, detail: "" },
      ]),
    ).toBe("flags: x 100%, y off");
  });
});
