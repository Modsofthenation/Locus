/**
 * Secrets from the environment, for a control plane with no desktop app (`locus serve`, the
 * server image). At start the values are written into the vault (secrets.enc) like a Settings
 * save, then removed from `process.env` so agents, CLI turns and MCP servers never inherit them.
 * Guide: docs/slack-reviewer-hosting.md.
 *
 * - `LOCUS_SLACK_USER_TOKEN` (xoxp-), `LOCUS_SLACK_BOT_TOKEN` (xoxb-), `LOCUS_SLACK_APP_TOKEN`
 *   (xapp-, Socket Mode): the first Slack account, created and turned on when missing.
 * - `LOCUS_FORGE_TOKEN_<KIND>` (`GITHUB`, `GITLAB`, `BITBUCKET`, `GITEA`, `FORGEJO`,
 *   `AZUREDEVOPS`): the first account of that kind, created when missing.
 *   `LOCUS_FORGE_URL_<KIND>` sets its API URL (self-hosted GitLab, Gitea, …).
 * - `LOCUS_API_KEY_<ID or KIND>`: the provider with that id, else the first of that kind
 *   (`LOCUS_API_KEY_ANTHROPIC`, `LOCUS_API_KEY_OPENROUTER`). The provider is turned on.
 *
 * Each value applies on every start, so changing the variable and restarting rotates it.
 */
import { randomUUID } from "node:crypto";
import {
  FORGE_KINDS,
  defaultForgeApiUrl,
  defaultIntegrationUrl,
  envSuffix,
  forgeLabel,
  type LocusConfig,
} from "@locus/shared";
import { prepareSavedConfig } from "./configSave.js";
import type { JsonStore } from "./store.js";

const SLACK_VARS = {
  LOCUS_SLACK_USER_TOKEN: "userToken",
  LOCUS_SLACK_BOT_TOKEN: "token",
  LOCUS_SLACK_APP_TOKEN: "appToken",
} as const;

const FORGE_TOKEN = "LOCUS_FORGE_TOKEN_";
const FORGE_URL = "LOCUS_FORGE_URL_";
const API_KEY = "LOCUS_API_KEY_";

export interface EnvSecretsResult {
  config: LocusConfig;
  /** Variable names that changed the config (values are never logged). */
  applied: string[];
  /** Variables that matched nothing, with why. */
  skipped: Array<{ name: string; reason: string }>;
  /** Every recognised variable, applied or not, to remove from the environment. */
  consumed: string[];
}

function value(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}

/** Apply secret variables in `env` to `config`. Pure: the caller saves and scrubs. */
export function applyEnvSecrets(
  config: LocusConfig,
  env: NodeJS.ProcessEnv,
  newId: () => string = randomUUID,
): EnvSecretsResult {
  const applied: string[] = [];
  const skipped: EnvSecretsResult["skipped"] = [];
  const consumed: string[] = [];
  let next: LocusConfig = { ...config };

  const slackValues = Object.entries(SLACK_VARS).flatMap(([name, field]) => {
    if (name in env) consumed.push(name);
    const v = value(env, name);
    return v ? [{ name, field, v }] : [];
  });
  if (slackValues.length) {
    const integrations = [...(next.integrations ?? [])];
    let at = integrations.findIndex((row) => row.kind === "slack");
    if (at < 0) {
      integrations.push({
        id: newId(),
        kind: "slack",
        name: "Slack",
        enabled: true,
        baseUrl: defaultIntegrationUrl("slack"),
      });
      at = integrations.length - 1;
    }
    let row = { ...integrations[at]!, enabled: true };
    for (const { name, field, v } of slackValues) {
      if (row[field] !== v) applied.push(name);
      row = { ...row, [field]: v };
    }
    integrations[at] = row;
    next = { ...next, integrations };
  }

  for (const kind of FORGE_KINDS) {
    const tokenName = `${FORGE_TOKEN}${envSuffix(kind)}`;
    const urlName = `${FORGE_URL}${envSuffix(kind)}`;
    if (tokenName in env) consumed.push(tokenName);
    if (urlName in env) consumed.push(urlName);
    const token = value(env, tokenName);
    const url = value(env, urlName);
    if (!token && !url) continue;
    const forges = [...next.forges];
    let at = forges.findIndex((row) => row.kind === kind);
    if (at < 0) {
      if (!token) {
        skipped.push({ name: urlName, reason: `no ${forgeLabel(kind)} account or ${tokenName}` });
        continue;
      }
      forges.push({
        id: newId(),
        kind,
        name: forgeLabel(kind),
        apiBaseUrl: defaultForgeApiUrl(kind),
      });
      at = forges.length - 1;
    }
    const row = { ...forges[at]! };
    if (token && row.token !== token) {
      row.token = token;
      row.authMethod = "token";
      applied.push(tokenName);
    }
    if (url && row.apiBaseUrl !== url) {
      row.apiBaseUrl = url;
      applied.push(urlName);
    }
    forges[at] = row;
    next = { ...next, forges };
  }

  for (const name of Object.keys(env).sort()) {
    if (!name.startsWith(API_KEY)) continue;
    consumed.push(name);
    const key = value(env, name);
    if (!key) continue;
    const suffix = name.slice(API_KEY.length);
    const providers = [...next.providers];
    let at = providers.findIndex((row) => envSuffix(row.id) === suffix);
    if (at < 0) at = providers.findIndex((row) => envSuffix(row.kind) === suffix);
    if (at < 0) {
      skipped.push({ name, reason: "no provider with that id or kind" });
      continue;
    }
    const row = providers[at]!;
    if (row.apiKey === key && row.enabled) continue;
    providers[at] = { ...row, apiKey: key, enabled: true };
    next = { ...next, providers };
    applied.push(name);
  }

  return { config: next, applied, skipped, consumed };
}

/** Remove the variables `applyEnvSecrets` read, so child processes never see them. */
export function scrubEnvSecrets(env: NodeJS.ProcessEnv, names: string[]): void {
  for (const name of names) delete env[name];
}

/**
 * Start-up step: apply secret variables, save them to the vault through the Settings save path,
 * and scrub them from `env`. Logs variable names only. Returns the names applied.
 */
export async function seedEnvSecrets(
  store: Pick<JsonStore, "loadConfig" | "saveConfig" | "dataDir">,
  env: NodeJS.ProcessEnv = process.env,
  log: Pick<Console, "log" | "warn"> = console,
): Promise<string[]> {
  const current = await store.loadConfig();
  const result = applyEnvSecrets(current, env);
  scrubEnvSecrets(env, result.consumed);
  for (const row of result.skipped) log.warn(`Ignored ${row.name}: ${row.reason}.`);
  if (!result.applied.length) return [];
  const saved = prepareSavedConfig(current, result.config, store.dataDir);
  if (!saved.ok) {
    log.warn(`Secrets from the environment were not saved: ${saved.error}`);
    return [];
  }
  await store.saveConfig(saved.config);
  log.log(`Saved to the vault from the environment: ${result.applied.join(", ")}`);
  return result.applied;
}
