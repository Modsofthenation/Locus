/**
 * Feature-flag context (`flagContext`): flag checks the diff adds, removes or changes code inside,
 * risky files that change with no flag, and (with a LaunchDarkly or Unleash account in Settings →
 * Integrations) each flag's rollout in the configured environment. Sent to the model as a fenced
 * "Feature flags" section so the risk line can say how much traffic the change really reaches.
 * Never fails or holds up a review: lookups run side by side under one overall timeout, and an
 * error leaves that flag's rollout out with a trace note. Read-only.
 */
import {
  buildSlackReviewFlags,
  EMPTY_SLACK_FLAG_SCAN,
  formatSlackFlagsNote,
  formatSlackFlagsUsage,
  integrationHasToken,
  parseLaunchDarklyRollout,
  parseUnleashRollout,
  scanSlackReviewFlags,
  slackFlagKeys,
  slackFlagRolloutRequest,
  type IntegrationAccount,
  type SlackFlagRollout,
  type SlackFlagScan,
  type SlackReviewer,
} from "@locus/shared";

/** All rollout lookups of one review together. */
export const REVIEW_FLAGS_TIMEOUT_MS = 10_000;

export interface ReviewFlagsRead {
  /** The fenced "Feature flags" section, empty when the diff has nothing about flags. */
  section: string;
  scan: SlackFlagScan;
  rollouts: SlackFlagRollout[];
  /** For the trace; empty when off or nothing was found. */
  note: string;
  /** For the usage line ("flags: new_refresh 100%"), empty with no checks. */
  usage: string;
}

export const NO_FLAGS: ReviewFlagsRead = {
  section: "",
  scan: EMPTY_SLACK_FLAG_SCAN,
  rollouts: [],
  note: "",
  usage: "",
};

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 80);
}

/** The enabled account with a token for `provider`, if any. */
export function flagAccount(
  provider: SlackReviewer["flagContext"]["provider"],
  integrations: IntegrationAccount[] | undefined,
): IntegrationAccount | undefined {
  if (provider === "none") return undefined;
  return (integrations ?? []).find((row) => row.kind === provider && integrationHasToken(row));
}

export async function readFlagContext(input: {
  reviewer: Pick<SlackReviewer, "flagContext" | "ignorePaths">;
  files: ReadonlyArray<{ path: string; patch?: string }>;
  integrations: IntegrationAccount[] | undefined;
  /** A pinned replay (benchmark, shadow): today's rollout isn't what that commit's reviewers saw. */
  pinned?: boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<ReviewFlagsRead> {
  const settings = input.reviewer.flagContext;
  if (!settings.enabled) return NO_FLAGS;
  const scan = scanSlackReviewFlags(input.files, settings, {
    ignorePaths: input.reviewer.ignorePaths,
  });
  const keys = slackFlagKeys(scan);
  const account = input.pinned ? undefined : flagAccount(settings.provider, input.integrations);
  const problems: string[] = [];
  let rollouts: SlackFlagRollout[] = [];
  if (account && keys.length) {
    const fetchFn = input.fetchFn ?? fetch;
    const stop = AbortSignal.timeout(input.timeoutMs ?? REVIEW_FLAGS_TIMEOUT_MS);
    const token = account.token?.trim() ?? "";
    const read = async (key: string): Promise<SlackFlagRollout | undefined> => {
      const req = slackFlagRolloutRequest(settings.provider, account.baseUrl, settings, key);
      if (!req) return undefined;
      try {
        const res = await fetchFn(req.url, { headers: req.headers(token), signal: stop });
        if (res.status === 404) return { key, state: "missing", detail: "not found" };
        if (!res.ok) {
          problems.push(`${key}: HTTP ${res.status}`);
          return undefined;
        }
        const body: unknown = await res.json();
        return settings.provider === "launchdarkly"
          ? parseLaunchDarklyRollout(key, body, settings.environment)
          : parseUnleashRollout(key, body, settings.environment);
      } catch (err) {
        problems.push(`${key}: ${stop.aborted ? "timed out" : errorText(err)}`);
        return undefined;
      }
    };
    rollouts = (await Promise.all(keys.map(read))).filter((row): row is SlackFlagRollout =>
      Boolean(row),
    );
  }
  const section = buildSlackReviewFlags({
    scan,
    rollouts,
    environment: settings.environment,
    warnUnflagged: settings.warnUnflagged,
  });
  const found =
    scan.added.length || scan.removed.length || scan.guarded.length || scan.unflagged.length;
  const lookedUp = Boolean(account && keys.length);
  return {
    section,
    scan,
    rollouts,
    note:
      found || problems.length
        ? formatSlackFlagsNote({
            scan,
            provider: lookedUp ? settings.provider : "none",
            rollouts: rollouts.length,
            problems: problems.slice(0, 3),
          })
        : "",
    usage: formatSlackFlagsUsage(scan, rollouts),
  };
}
