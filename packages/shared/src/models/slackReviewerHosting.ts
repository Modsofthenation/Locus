/**
 * Moving Slack reviewers between machines (`locus reviewers export` / `import`), and the
 * `hostedElsewhere` mark that stops a moved reviewer from also running where it came from.
 *
 * Pure: the CLI reads and writes config through `/api/config`; the service skips marked
 * reviewers through `activeSlackReviewers`. Guide: docs/slack-reviewer-hosting.md.
 */
import type { AiProvider } from "./provider.js";
import type { LocusConfig } from "./config.js";
import type { SlackReviewer } from "./slackReviewerConfig.js";

/** Set on the copy a reviewer was exported from. That copy never polls or posts. */
export interface SlackReviewerHostedElsewhere {
  /** Free text naming where it runs now, e.g. `review-vm`. */
  host: string;
  /** ISO time of the export. */
  at: string;
}

export const SLACK_REVIEWER_EXPORT_KIND = "locus.slack-reviewers";
export const SLACK_REVIEWER_EXPORT_VERSION = 1;
const HOST_MAX = 120;

export function parseSlackReviewerHostedElsewhere(
  raw: unknown,
): SlackReviewerHostedElsewhere | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const host = typeof value.host === "string" ? value.host.trim().slice(0, HOST_MAX) : "";
  const at = typeof value.at === "string" ? value.at.trim() : "";
  if (!host && !at) return undefined;
  return { host: host || "another machine", at };
}

/** A provider a reviewer points at, without its key, so import can match it on the server. */
export interface SlackReviewerExportProvider {
  id: string;
  kind: string;
  name: string;
  baseUrl: string;
}

/** The file `locus reviewers export` writes. It holds no secrets. */
export interface SlackReviewerExportFile {
  kind: typeof SLACK_REVIEWER_EXPORT_KIND;
  version: number;
  exportedAt: string;
  reviewers: SlackReviewer[];
  providers: SlackReviewerExportProvider[];
  /** Environment variables to set on the machine that imports this file. */
  secrets: string[];
}

/** `LOCUS_API_KEY_<KIND>` for a provider kind (`openrouter` → `LOCUS_API_KEY_OPENROUTER`). */
export function providerKeyEnvName(kindOrId: string): string {
  return `LOCUS_API_KEY_${envSuffix(kindOrId)}`;
}

/** `LOCUS_FORGE_TOKEN_<KIND>` for a forge kind (`github` → `LOCUS_FORGE_TOKEN_GITHUB`). */
export function forgeTokenEnvName(kind: string): string {
  return `LOCUS_FORGE_TOKEN_${envSuffix(kind)}`;
}

export function envSuffix(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const PROVIDER_KEYS = new Set(["providerId", "verifyProviderId"]);

/** Every provider id a reviewer names, at any depth (routes, overrides, shadows, path prompts). */
function reviewerProviderIds(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) reviewerProviderIds(item, out);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (PROVIDER_KEYS.has(key) && typeof item === "string" && item.trim()) out.push(item);
      else reviewerProviderIds(item, out);
    }
  }
  return out;
}

/** Copy of `value` with every provider id swapped through `swap`. */
function remapProviderIds<T>(value: T, swap: (id: string) => string): T {
  if (Array.isArray(value)) return value.map((item) => remapProviderIds(item, swap)) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      PROVIDER_KEYS.has(key) && typeof item === "string"
        ? swap(item)
        : remapProviderIds(item, swap),
    ]),
  ) as T;
}

/** Pick reviewers by id or exact name; none picked means all. Unknown names throw. */
export function selectSlackReviewers(reviewers: SlackReviewer[], picks: string[]): SlackReviewer[] {
  if (!picks.length) return reviewers;
  return picks.map((pick) => {
    const found = reviewers.find((row) => row.id === pick || row.name === pick);
    if (!found) throw new Error(`No reviewer named ${pick}`);
    return found;
  });
}

/**
 * Build the export file from a (redacted) config. Reviewers are copied without their
 * `hostedElsewhere` mark. Providers carry no key. `secrets` lists what the target needs.
 */
export function buildSlackReviewerExport(
  config: Pick<LocusConfig, "providers" | "forges" | "integrations">,
  reviewers: SlackReviewer[],
  now: Date = new Date(),
): SlackReviewerExportFile {
  const providerIds = new Set(reviewers.flatMap((row) => reviewerProviderIds(row)));
  const providers = config.providers
    .filter((row) => providerIds.has(row.id))
    .map((row) => ({ id: row.id, kind: row.kind, name: row.name, baseUrl: row.baseUrl }));
  const secrets = new Set<string>(["LOCUS_SLACK_USER_TOKEN"]);
  if (reviewers.some((row) => row.postAs === "bot")) secrets.add("LOCUS_SLACK_BOT_TOKEN");
  const slack = (config.integrations ?? []).find((row) => row.kind === "slack");
  if (slack?.appToken) secrets.add("LOCUS_SLACK_APP_TOKEN");
  for (const forge of config.forges) {
    if (forge.token) secrets.add(forgeTokenEnvName(forge.kind));
  }
  if (![...secrets].some((name) => name.startsWith("LOCUS_FORGE_TOKEN_")))
    secrets.add(forgeTokenEnvName("github"));
  // Reviewers that pin no provider use the default one: any enabled provider with a key.
  const keyed = providerIds.size
    ? config.providers.filter((row) => providerIds.has(row.id))
    : config.providers.filter((row) => row.enabled && row.apiKey);
  for (const row of keyed) {
    if (!row.cli) secrets.add(providerKeyEnvName(row.kind || row.id));
  }
  return {
    kind: SLACK_REVIEWER_EXPORT_KIND,
    version: SLACK_REVIEWER_EXPORT_VERSION,
    exportedAt: now.toISOString(),
    reviewers: reviewers.map(({ hostedElsewhere: _mark, ...row }) => row),
    providers,
    secrets: [...secrets],
  };
}

/** Read an export file. Throws with a short reason when it isn't one. */
export function parseSlackReviewerExport(raw: unknown): SlackReviewerExportFile {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Not a reviewers export file");
  const value = raw as Record<string, unknown>;
  if (value.kind !== SLACK_REVIEWER_EXPORT_KIND) throw new Error("Not a reviewers export file");
  if (typeof value.version !== "number" || value.version > SLACK_REVIEWER_EXPORT_VERSION)
    throw new Error("This export is from a newer Locus. Upgrade this machine first.");
  if (!Array.isArray(value.reviewers)) throw new Error("The export has no reviewers");
  const providers = Array.isArray(value.providers)
    ? (value.providers as unknown[]).flatMap((row) => {
        if (!row || typeof row !== "object") return [];
        const p = row as Record<string, unknown>;
        if (typeof p.id !== "string") return [];
        return [
          {
            id: p.id,
            kind: typeof p.kind === "string" ? p.kind : "",
            name: typeof p.name === "string" ? p.name : p.id,
            baseUrl: typeof p.baseUrl === "string" ? p.baseUrl : "",
          },
        ];
      })
    : [];
  return {
    kind: SLACK_REVIEWER_EXPORT_KIND,
    version: value.version,
    exportedAt: typeof value.exportedAt === "string" ? value.exportedAt : "",
    reviewers: value.reviewers as SlackReviewer[],
    providers,
    secrets: Array.isArray(value.secrets)
      ? (value.secrets as unknown[]).filter((s): s is string => typeof s === "string")
      : [],
  };
}

/** Mark the exported reviewers as running elsewhere, and turn them off here. */
export function markSlackReviewersHostedElsewhere(
  reviewers: SlackReviewer[],
  ids: string[],
  host: string,
  now: Date = new Date(),
): SlackReviewer[] {
  const picked = new Set(ids);
  const mark = { host: host.trim().slice(0, HOST_MAX) || "another machine", at: now.toISOString() };
  return reviewers.map((row) =>
    picked.has(row.id) ? { ...row, enabled: false, hostedElsewhere: mark } : row,
  );
}

export interface SlackReviewerImportResult {
  reviewers: SlackReviewer[];
  added: string[];
  replaced: string[];
  /** Notes for the operator: remapped or missing providers. */
  notes: string[];
}

/**
 * Merge imported reviewers into `current`: same id replaces, new ids append. Imported rows lose
 * any `hostedElsewhere` mark, so importing on the machine a reviewer was moved away from moves it
 * back. A provider id this machine lacks is remapped to one of the same kind when there is one.
 */
export function mergeSlackReviewerImport(
  current: SlackReviewer[],
  file: SlackReviewerExportFile,
  providers: Pick<AiProvider, "id" | "kind" | "name">[],
  parse: (raw: unknown, index: number) => SlackReviewer | undefined,
): SlackReviewerImportResult {
  const notes: string[] = [];
  const known = new Set(providers.map((row) => row.id));
  const remap = new Map<string, string>();
  for (const row of file.providers) {
    if (known.has(row.id)) continue;
    const same = providers.find((p) => p.kind && p.kind === row.kind);
    if (same) {
      remap.set(row.id, same.id);
      notes.push(`Provider ${row.name} (${row.id}) is ${same.name} (${same.id}) here.`);
    } else {
      notes.push(
        `Provider ${row.name} (${row.kind || row.id}) isn't set up here. Reviews use the default provider until you add it.`,
      );
    }
  }
  const swap = (id: string) => remap.get(id) ?? id;
  const out = [...current];
  const added: string[] = [];
  const replaced: string[] = [];
  file.reviewers.forEach((raw, index) => {
    const parsed = parse(raw, out.length + index);
    if (!parsed) return;
    const { hostedElsewhere: _mark, ...row } = parsed;
    const next = remapProviderIds(row as SlackReviewer, swap);
    const at = out.findIndex((r) => r.id === next.id);
    if (at >= 0) {
      out[at] = next;
      replaced.push(next.name);
    } else {
      out.push(next);
      added.push(next.name);
    }
  });
  return { reviewers: out, added, replaced, notes };
}

/**
 * A Settings save (`PUT /api/config`) can't clear `hostedElsewhere`: a desktop window opened
 * before the export would otherwise put the reviewer back and both machines would post. Only
 * `POST /api/slack/reviewers/import` clears it. The mark follows the reviewer id.
 */
export function keepSlackReviewerHostedMarks(
  current: SlackReviewer[] | undefined,
  next: SlackReviewer[] | undefined,
): SlackReviewer[] | undefined {
  if (!next) return next;
  const marks = new Map(
    (current ?? []).flatMap((row) => (row.hostedElsewhere ? [[row.id, row.hostedElsewhere]] : [])),
  );
  if (!marks.size) return next;
  return next.map((row) =>
    row.hostedElsewhere || !marks.has(row.id)
      ? row
      : { ...row, hostedElsewhere: marks.get(row.id) },
  );
}
