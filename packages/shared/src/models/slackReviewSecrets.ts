/**
 * Secret scan (`secretScan`): credentials on the lines a PR adds, found with regexes and an
 * entropy check, before any model runs. Every hit is a blocker the model can't argue away. The
 * secret itself is never posted: findings and the text sent to the model carry a masked form.
 * Re-exported from `./slackReviewer.ts`.
 */
import type { PullFile } from "./repo.js";
import type { SlackReviewComment } from "./slackReviewResult.js";
import { parseHunks } from "./slackReviewDiff.js";

/** One credential on an added line. `secret` is the raw value: keep it server-side. */
export interface SlackSecretHit {
  path: string;
  /** New-file line. */
  line: number;
  /** What it looks like: "GitHub token", "AWS access key id", … */
  kind: string;
  /** The raw value, for redaction. Never posted or stored. */
  secret: string;
  /** First 4 characters and the length: `ghp_… (40 chars)`. */
  masked: string;
}

/** Hits kept per review. */
export const SLACK_SECRET_HITS_MAX = 20;

interface SecretRule {
  kind: string;
  re: RegExp;
  /** Capture group holding the secret. Default 0 (the whole match). */
  group?: number;
  /** Check the value isn't a placeholder or a low-entropy filler. Default true. */
  check?: boolean;
}

/** Provider-specific shapes first; the generic assignment rule last. */
const RULES: SecretRule[] = [
  { kind: "private key", re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/, check: false },
  { kind: "AWS access key id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  {
    kind: "AWS secret access key",
    re: /aws.{0,24}?secret.{0,24}?['"=:\s]\s*['"]?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+])/i,
    group: 1,
  },
  { kind: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/ },
  { kind: "GitHub token", re: /\bgithub_pat_[A-Za-z0-9_]{60,255}\b/ },
  { kind: "GitLab token", re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { kind: "Slack token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/ },
  {
    kind: "Slack webhook",
    re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{16,}/,
  },
  { kind: "Stripe key", re: /\b[sr]k_live_[A-Za-z0-9]{20,}\b/ },
  { kind: "Anthropic API key", re: /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{40,}/ },
  { kind: "OpenAI API key", re: /\bsk-(?:proj-|svcacct-|admin-)[A-Za-z0-9_-]{40,}/ },
  { kind: "OpenAI API key", re: /\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/ },
  { kind: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: "npm token", re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  {
    kind: "hard-coded secret",
    re: /\b[A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|pwd|api[_-]?key|access[_-]?key|private[_-]?key|credential)[A-Za-z0-9_.-]*['"]?\s*(?:=|:|=>|:=)\s*['"]([^'"\s]{16,200})['"]/i,
    group: 1,
  },
];

const GENERIC_KIND = "hard-coded secret";

/** Words that mark a value as an example, not a credential. */
const PLACEHOLDER =
  /example|placeholder|changeme|change_me|your[_-]|dummy|fake|sample|redacted|xxxx|\*\*\*\*|<[^>]*>|\$\{|\{\{|%\(|process\.env|os\.environ|getenv|env\(|0{8}|1234567/i;

/** Files the scan never reads (binaries and media). */
const BINARY =
  /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp4|mov|wasm|jar|bin|exe|dll|so|dylib)$/i;

/** Test fixtures and examples: only provider-specific shapes count there, not the generic rule or key blocks. */
const FIXTURE =
  /(?:^|\/)(?:tests?|spec|specs|__tests__|__mocks__|fixtures?|testdata|mocks?|examples?|samples?)(?:\/|$)|\.(?:test|spec)\.[a-z]+$|\.example$|\.sample$/i;

/** Shannon entropy in bits per character. */
export function slackSecretEntropy(value: string): number {
  if (!value) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

function charClasses(value: string): number {
  return [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
}

/** True when the value looks like a real credential, not a placeholder or filler. */
function looksReal(value: string, generic: boolean): boolean {
  if (PLACEHOLDER.test(value)) return false;
  // "ghp_aaaaaaaa…": the provider prefix is fine, the body must not be filler.
  const body = value.replace(/^[a-z]{2,6}[-_](?:[a-z]+[-_])?/i, "");
  if (slackSecretEntropy(body) < (generic ? 3.5 : 3)) return false;
  if (generic && charClasses(value) < 2) return false;
  // Generic hits that are plainly identifiers, paths or URLs aren't secrets.
  if (generic && (/^[a-z_.]+$/i.test(value) || /[/\\]/.test(value) || /^https?:/i.test(value)))
    return false;
  return true;
}

/** `ghp_… (40 chars)`: the first 4 characters only. */
export function maskSlackSecret(value: string): string {
  return `${value.slice(0, 4)}… (${value.length} chars)`;
}

/**
 * Credentials on the lines the PR adds, at most one per line and `SLACK_SECRET_HITS_MAX` in all.
 * Reads every file's patch, including the lockfiles and generated files the diff leaves out, but
 * not binaries or removed files.
 */
export function scanSlackReviewSecrets(files: PullFile[]): SlackSecretHit[] {
  const hits: SlackSecretHit[] = [];
  for (const file of files) {
    if (hits.length >= SLACK_SECRET_HITS_MAX) break;
    if (!file.patch || file.status === "removed" || BINARY.test(file.path)) continue;
    const fixture = FIXTURE.test(file.path);
    for (const hunk of parseHunks(file.patch)) {
      let n = hunk.newStart;
      for (const raw of hunk.lines) {
        if (raw.startsWith("-")) continue;
        const line = n++;
        if (!raw.startsWith("+")) continue;
        const hit = scanLine(raw.slice(1), fixture);
        if (!hit) continue;
        hits.push({ path: file.path, line, ...hit });
        if (hits.length >= SLACK_SECRET_HITS_MAX) break;
      }
      if (hits.length >= SLACK_SECRET_HITS_MAX) break;
    }
  }
  return hits;
}

function scanLine(
  text: string,
  fixture: boolean,
): Omit<SlackSecretHit, "path" | "line"> | undefined {
  if (text.length > 4_000) text = text.slice(0, 4_000);
  for (const rule of RULES) {
    const generic = rule.kind === GENERIC_KIND;
    if (fixture && (generic || rule.check === false)) continue;
    const match = rule.re.exec(text);
    if (!match) continue;
    const secret = match[rule.group ?? 0];
    if (!secret) continue;
    if (rule.check !== false && !looksReal(secret, generic)) continue;
    return {
      kind: rule.kind,
      secret,
      masked: rule.check === false ? "a private key block" : maskSlackSecret(secret),
    };
  }
  return undefined;
}

/** Replace every raw secret in `text` with its masked form. */
export function redactSlackSecrets(text: string, hits: SlackSecretHit[]): string {
  let out = text;
  for (const hit of hits) {
    if (hit.secret.length < 8) continue;
    out = out.split(hit.secret).join(`[redacted ${hit.kind}: ${hit.masked}]`);
  }
  return out;
}

/** One blocker finding per hit, tagged `secret-scan` so no filter or check can drop it. */
export function slackSecretFindings(hits: SlackSecretHit[]): SlackReviewComment[] {
  return hits.map((hit) => ({
    path: hit.path,
    line: hit.line,
    severity: "blocker",
    confidence: "high",
    category: "security",
    source: "secret-scan",
    body:
      hit.kind === "private key"
        ? "A private key is committed here. Treat it as leaked: revoke it and issue a new one (removing it from the branch isn't enough, it stays in git history), and load keys from a secret store instead."
        : `A ${hit.kind} is committed here (\`${hit.masked}\`). Treat it as leaked: revoke and rotate it now (removing it from the branch isn't enough, it stays in git history), and read it from the environment or a secret store instead.`,
  }));
}
