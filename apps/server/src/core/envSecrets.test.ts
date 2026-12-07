import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocusConfig } from "@locus/shared";
import { applyEnvSecrets, scrubEnvSecrets, seedEnvSecrets } from "./envSecrets.js";
import { JsonStore } from "./store.js";

function baseConfig(): LocusConfig {
  return {
    providers: [
      {
        id: "anthropic",
        name: "Anthropic",
        kind: "anthropic",
        baseUrl: "https://api.anthropic.com",
        models: [],
        defaultModel: "",
        enabled: false,
        apiKey: "",
        extraHeaders: {},
      },
      {
        id: "team-router",
        name: "Team router",
        kind: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        models: [],
        defaultModel: "",
        enabled: false,
        apiKey: "",
        extraHeaders: {},
      },
    ],
    forges: [{ id: "gh", kind: "github", name: "GitHub", apiBaseUrl: "https://api.github.com" }],
    integrations: [],
  } as unknown as LocusConfig;
}

let n = 0;
const newId = () => `id-${++n}`;

describe("applyEnvSecrets", () => {
  it("creates and turns on the Slack account from the three tokens", () => {
    const out = applyEnvSecrets(
      baseConfig(),
      {
        LOCUS_SLACK_USER_TOKEN: "xoxp-1",
        LOCUS_SLACK_BOT_TOKEN: " xoxb-2 ",
        LOCUS_SLACK_APP_TOKEN: "xapp-3",
      },
      newId,
    );
    const slack = out.config.integrations?.find((row) => row.kind === "slack");
    expect(slack).toMatchObject({
      enabled: true,
      userToken: "xoxp-1",
      token: "xoxb-2",
      appToken: "xapp-3",
    });
    expect(out.applied).toEqual([
      "LOCUS_SLACK_USER_TOKEN",
      "LOCUS_SLACK_BOT_TOKEN",
      "LOCUS_SLACK_APP_TOKEN",
    ]);
  });

  it("fills the existing Slack account instead of adding one", () => {
    const config = baseConfig();
    config.integrations = [
      { id: "s1", kind: "slack", name: "Slack", enabled: false, baseUrl: "https://slack.com/api" },
    ];
    const out = applyEnvSecrets(config, { LOCUS_SLACK_USER_TOKEN: "xoxp-1" }, newId);
    expect(out.config.integrations).toHaveLength(1);
    expect(out.config.integrations?.[0]).toMatchObject({ id: "s1", enabled: true });
  });

  it("sets forge tokens by kind and adds a missing account with its URL", () => {
    const out = applyEnvSecrets(
      baseConfig(),
      {
        LOCUS_FORGE_TOKEN_GITHUB: "ghp_x",
        LOCUS_FORGE_TOKEN_GITLAB: "glpat-y",
        LOCUS_FORGE_URL_GITLAB: "https://git.example.com/api/v4",
      },
      newId,
    );
    expect(out.config.forges.find((row) => row.id === "gh")?.token).toBe("ghp_x");
    expect(out.config.forges.find((row) => row.kind === "gitlab")).toMatchObject({
      token: "glpat-y",
      apiBaseUrl: "https://git.example.com/api/v4",
      authMethod: "token",
    });
  });

  it("matches provider keys by id, then kind, and turns the provider on", () => {
    const out = applyEnvSecrets(baseConfig(), {
      LOCUS_API_KEY_ANTHROPIC: "sk-a",
      LOCUS_API_KEY_TEAM_ROUTER: "sk-r",
      LOCUS_API_KEY_NOPE: "sk-n",
    });
    expect(out.config.providers[0]).toMatchObject({ apiKey: "sk-a", enabled: true });
    expect(out.config.providers[1]).toMatchObject({ apiKey: "sk-r", enabled: true });
    expect(out.skipped).toEqual([
      { name: "LOCUS_API_KEY_NOPE", reason: "no provider with that id or kind" },
    ]);
    expect(out.consumed).toContain("LOCUS_API_KEY_NOPE");
  });

  it("reports nothing applied when the values are already stored", () => {
    const config = baseConfig();
    config.forges[0]!.token = "ghp_x";
    const out = applyEnvSecrets(config, { LOCUS_FORGE_TOKEN_GITHUB: "ghp_x", OTHER: "1" });
    expect(out.applied).toEqual([]);
    expect(out.consumed).toEqual(["LOCUS_FORGE_TOKEN_GITHUB"]);
  });

  it("scrubs only the variables it read", () => {
    const env: NodeJS.ProcessEnv = { LOCUS_API_KEY_ANTHROPIC: "k", PATH: "/bin" };
    scrubEnvSecrets(env, applyEnvSecrets(baseConfig(), env).consumed);
    expect(env).toEqual({ PATH: "/bin" });
  });
});

describe("seedEnvSecrets", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("saves the tokens to the vault, not config.json, and scrubs the environment", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-env-secrets-"));
    dirs.push(dir);
    const store = new JsonStore(dir);
    await store.init();
    const env: NodeJS.ProcessEnv = {
      LOCUS_SLACK_USER_TOKEN: "xoxp-secret-user",
      LOCUS_FORGE_TOKEN_GITHUB: "ghp_secretforge",
    };
    const log = { log: vi.fn(), warn: vi.fn() };
    const applied = await seedEnvSecrets(store, env, log);
    expect(applied).toEqual(["LOCUS_SLACK_USER_TOKEN", "LOCUS_FORGE_TOKEN_GITHUB"]);
    expect(env).toEqual({});
    const onDisk = await readFile(join(dir, "config.json"), "utf8");
    expect(onDisk).not.toContain("xoxp-secret-user");
    expect(onDisk).not.toContain("ghp_secretforge");
    expect(JSON.stringify(log.log.mock.calls)).not.toContain("xoxp-secret-user");

    const reloaded = await new JsonStore(dir).loadConfig();
    const slack = reloaded.integrations?.find((row) => row.kind === "slack");
    expect(slack?.userToken).toBe("xoxp-secret-user");
    expect(reloaded.forges.find((row) => row.kind === "github")?.token).toBe("ghp_secretforge");

    expect(await seedEnvSecrets(new JsonStore(dir), {}, log)).toEqual([]);
  });
});
