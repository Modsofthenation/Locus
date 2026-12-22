/**
 * Setup health check for one Slack reviewer (`GET /api/slack/reviewers/:id/health`): cheap checks
 * of Slack, the forge, the model and budgets, each `ok`, `warn` or `fail` with a fix. No model
 * call; at most one Slack probe (two tokens) and one forge read per explicit repo (at most 10).
 */
import {
  forgeHasToken,
  forgeLabel,
  integrationHasToken,
  resolveForgeAccount,
  resolveUsageRates,
  slackAutoReviewRepos,
  slackBotReady,
  slackChannelAllowed,
  slackClientReady,
  slackFixLoopHealth,
  slackMergeGateHealth,
  slackReviewerHealthStatus,
  slackReviewerPausedUntil,
  slackReviewerNeededScopes,
  slackReviewAnalyzersOn,
  slackVisualCheckHealth,
  type AiProvider,
  type LocusConfig,
  type SlackReviewer,
  type SlackReviewerHealthCheck,
  type SlackReviewerHealthReport,
  type SlackStatus,
} from "@locus/shared";
import type { SlackTokenProbe } from "./slackApi.js";
import type { SlackReviewerForge } from "./reviewerDeps.js";
import { stat } from "node:fs/promises";
import { findOnPath } from "./reviewAnalyzers.js";
import { errorText, pickReviewProvider } from "./reviewerHelpers.js";

/** Explicit repos whose access is checked, so a long list stays cheap. */
export const SLACK_HEALTH_MAX_REPOS = 10;

export interface SlackReviewerHealthDeps {
  config: LocusConfig;
  now(): number;
  /** Sign-in and Socket Mode as the Slack gateway sees them. */
  slackStatus?: () => SlackStatus;
  /** Scopes and channel membership of the user and bot tokens. Absent: those checks warn. */
  slackProbe?: (channelId: string) => Promise<{ user?: SlackTokenProbe; bot?: SlackTokenProbe }>;
  /** Socket Mode delivered message events in the last 15 minutes. */
  eventsLive: boolean;
  /** Seconds between channel reads while events aren't arriving (Settings → Polling). */
  channelPollSec: number;
  forge: SlackReviewerForge;
  /** Why a CLI agent can't run sandboxed on this machine, or undefined when it can. */
  cliSandboxProblem?: (provider: AiProvider) => string | undefined;
  /** Tests: find a binary on PATH (default: the analyzers' own lookup). */
  findBinary?: (name: string) => Promise<string | undefined>;
  /** Tests: whether a folder exists (default: `stat`). */
  isDir?: (path: string) => Promise<boolean>;
  /** Benchmark cases across the reviewer's sets, for the accuracy watch check. Absent: not checked. */
  benchmarkCases?: () => Promise<number>;
  /** Tests: this machine's Chrome or Chromium for `visualCheck` (default: the host lookup). */
  chromeBin?: () => string | undefined;
  /** The last merge gate status the forge refused (`mergeGate`). */
  gateError?: { at: string; pr: string; message: string };
  /** The last code scanning upload GitHub refused (`codeScanning`). */
  codeScanningError?: { at: string; pr: string; message: string };
  /** Saving the reviewers' state failed, and no save has worked since. */
  stateSaveError?: { at: string; message: string; failures: number };
}

/** Reviewed commits, dismissals and the queue live only in memory while saves fail. */
function stateSaveChecks(deps: SlackReviewerHealthDeps): Check[] {
  const failed = deps.stateSaveError;
  if (!failed) return [];
  return [
    check(
      "state-save",
      "fail",
      "Reviewer state isn't being saved",
      `${failed.failures === 1 ? "A save" : `${failed.failures} saves`} of the reviewer state failed since the server started, the last at ${failed.at.replace(/\.\d{3}Z$/, " UTC").replace("T", " ")} (${failed.message}). Until a save works, reviewed commits, dismissals and queued reviews are kept only in memory, and a restart loses them.`,
      "Check the disk has free space and the server can write its data folder; the next save retries on its own.",
    ),
  ];
}

/** With `codeScanning` on: a GitHub account to upload to, and no refused upload since. */
function codeScanningChecks(reviewer: SlackReviewer, deps: SlackReviewerHealthDeps): Check[] {
  if (!reviewer.codeScanning) return [];
  const github = (deps.config.forges ?? []).some((row) => row.kind === "github");
  if (!github) {
    return [
      check(
        "code-scanning",
        "warn",
        "Code scanning has no GitHub account",
        "Findings go to GitHub code scanning, which only GitHub has, and no GitHub account is set up, so nothing is uploaded.",
        "Add a GitHub account in Settings → Integrations, or turn code scanning off.",
      ),
    ];
  }
  const err = deps.codeScanningError;
  return [
    err
      ? check(
          "code-scanning",
          "warn",
          "GitHub refused a code scanning upload",
          `${err.pr} at ${err.at}: ${err.message}`,
          "The token needs the security_events scope (classic) or Code scanning alerts: write (fine-grained), and private repos need GitHub Advanced Security. The next upload clears this.",
        )
      : check(
          "code-scanning",
          "ok",
          "Code scanning",
          "Each finished review's open findings go to GitHub code scanning on GitHub repos.",
        ),
  ];
}

/** With `visualCheck` on: a browser to screenshot with, and a model that can see the images. */
async function visualCheckHealth(
  reviewer: SlackReviewer,
  deps: SlackReviewerHealthDeps,
): Promise<SlackReviewerHealthCheck[]> {
  if (!reviewer.visualCheck.enabled) return [];
  const chromeBin = deps.chromeBin ?? (await import("@locus/guest-agent")).resolveHostChromeBin;
  return slackVisualCheckHealth(reviewer, {
    chrome: Boolean(chromeBin()),
    cliModel: Boolean(pickReviewProvider(deps.config, reviewer)?.cli),
  }).map((row) => check(row.id, row.status, row.title, row.detail, row.fix));
}

/** With an accuracy watch on, the reviewer needs a benchmark case to run. */
async function accuracyWatchChecks(
  reviewer: SlackReviewer,
  deps: SlackReviewerHealthDeps,
): Promise<Check[]> {
  if (reviewer.accuracyWatch.cadence === "off" || !deps.benchmarkCases) return [];
  const cases = await deps.benchmarkCases().catch(() => undefined);
  if (cases === undefined) return [];
  return [
    cases > 0
      ? check(
          "accuracy-watch",
          "ok",
          "Accuracy watch",
          `Runs ${reviewer.accuracyWatch.cadence} on ${cases} benchmark case${cases === 1 ? "" : "s"}.`,
        )
      : check(
          "accuracy-watch",
          "warn",
          "Accuracy watch has nothing to run",
          `The accuracy watch is ${reviewer.accuracyWatch.cadence}, but this reviewer has no benchmark cases, so every run is skipped.`,
          "Add cases in Reviews → Reviewers → Benchmark (from past PRs or by hand), or turn the accuracy watch off.",
        ),
  ];
}

type Check = SlackReviewerHealthCheck;

function check(
  id: string,
  status: Check["status"],
  title: string,
  detail: string,
  fix?: string,
): Check {
  return { id, status, title, detail, ...(fix && status !== "ok" ? { fix } : {}) };
}

function slackChecks(
  reviewer: SlackReviewer,
  deps: SlackReviewerHealthDeps,
  probe: { user?: SlackTokenProbe; bot?: SlackTokenProbe } | undefined,
): Check[] {
  const out: Check[] = [];
  const account = (deps.config.integrations ?? []).find((row) => slackClientReady(row));
  if (!account) {
    out.push(
      check(
        "slack-signed-in",
        "fail",
        "Slack signed in",
        "No Slack sign-in: the reviewer can't read the channel or post.",
        "Settings → Integrations → Sign in with Slack.",
      ),
    );
    return out;
  }
  const team = account.teamName ? ` to ${account.teamName}` : "";
  const user = account.userName ? ` as ${account.userName}` : "";
  out.push(check("slack-signed-in", "ok", "Slack signed in", `Signed in${team}${user}.`));

  if (!reviewer.channelId) {
    out.push(
      check(
        "channel",
        "fail",
        "Channel",
        "No channel picked: the reviewer is a draft.",
        "Pick a channel.",
      ),
    );
    return out;
  }
  if (!slackChannelAllowed(account, reviewer.channelId)) {
    out.push(
      check(
        "channel",
        "fail",
        "Channel",
        `${reviewer.channelId} is not on the Slack channel allowlist, so it is never read.`,
        "Add it to the allowlist in Settings → Integrations → Slack, or clear the allowlist.",
      ),
    );
  } else {
    out.push(check("channel", "ok", "Channel", `${reviewer.channelId} is allowed.`));
  }

  const botReady = slackBotReady(account);
  if (reviewer.postAs === "bot" && !botReady) {
    out.push(
      check(
        "bot-token",
        "fail",
        "Bot token",
        "Posting as the Locus app needs a bot token, and none is stored.",
        "Sign in with Slack again after adding the bot scope chat:write, or post as you.",
      ),
    );
  }

  const poster = reviewer.postAs === "bot" ? probe?.bot : probe?.user;
  const who = reviewer.postAs === "bot" ? "The Locus app" : "You";
  if (!probe || !poster) {
    if (reviewer.postAs !== "bot" || botReady) {
      out.push(
        check(
          "channel-member",
          "warn",
          "In the channel",
          "Couldn't ask Slack whether the reviewer's identity is in the channel.",
          "Run the check again once Slack is reachable.",
        ),
      );
    }
  } else if (poster.error) {
    const missing = /channel_not_found|not_in_channel/.test(poster.error);
    out.push(
      check(
        "channel-member",
        missing ? "fail" : "warn",
        "In the channel",
        missing
          ? `${who} can't see the channel (${poster.error}).`
          : `Slack answered ${poster.error}.`,
        reviewer.postAs === "bot"
          ? "Invite the app in the channel: /invite @Locus."
          : "Join the channel in Slack.",
      ),
    );
  } else if (poster.member === false) {
    out.push(
      check(
        "channel-member",
        "fail",
        "In the channel",
        `${who} ${reviewer.postAs === "bot" ? "is" : "are"} not a member of the channel, so posts fail.`,
        reviewer.postAs === "bot"
          ? "Invite the app in the channel: /invite @Locus."
          : "Join the channel in Slack.",
      ),
    );
  } else {
    out.push(
      check(
        "channel-member",
        "ok",
        "In the channel",
        `${who} ${reviewer.postAs === "bot" ? "is" : "are"} in the channel.`,
      ),
    );
  }

  for (const need of slackReviewerNeededScopes(reviewer)) {
    const token = need.token === "bot" ? probe?.bot : probe?.user;
    const id = `scope:${need.scope}`;
    const title = `Scope ${need.scope}`;
    const label = need.token === "bot" ? "bot" : "user";
    if (!token?.scopes) {
      out.push(
        check(
          id,
          "warn",
          title,
          `Couldn't read the ${label} token's scopes; ${need.scope} is needed to ${need.why}.`,
          "Run the check again once Slack is reachable.",
        ),
      );
    } else if (!token.scopes.includes(need.scope)) {
      out.push(
        check(
          id,
          need.required ? "fail" : "warn",
          title,
          `The ${label} token lacks ${need.scope}, needed to ${need.why}.`,
          `Add ${need.scope} to the Slack app's ${label} token scopes, reinstall the app, then Sign in with Slack again.`,
        ),
      );
    } else {
      out.push(check(id, "ok", title, `The ${label} token has ${need.scope}.`));
    }
  }

  const status = deps.slackStatus?.();
  if (status?.socket === "up" && deps.eventsLive) {
    out.push(
      check(
        "socket-mode",
        "ok",
        "Socket Mode",
        "Connected and delivering message events: the channel and threads are read as posts arrive, with a slow sweep in case one is missed.",
      ),
    );
  } else if (status?.socket === "up") {
    out.push(
      check(
        "socket-mode",
        "warn",
        "Socket Mode",
        `Connected, but no message events in the last 15 minutes (a quiet channel, or the app isn't subscribed to message events). Until one arrives the channel is polled every ${deps.channelPollSec} s, and tagging the reviewer in a thread isn't seen.`,
        "Subscribe the Slack app to message.channels and message.groups events.",
      ),
    );
  } else {
    out.push(
      check(
        "socket-mode",
        "warn",
        "Socket Mode",
        `Off: the channel is polled every ${deps.channelPollSec} s (Reviews → Diagnostics → Polling), and tagging the reviewer in a thread reply isn't seen.`,
        "Add an app-level token with connections:write in Settings → Integrations → Slack.",
      ),
    );
  }
  return out;
}

async function forgeChecks(reviewer: SlackReviewer, deps: SlackReviewerHealthDeps) {
  const out: Check[] = [];
  const forges = deps.config.forges ?? [];
  const first = resolveForgeAccount(forges, {});
  if (!first) {
    out.push(
      check(
        "forge-account",
        "fail",
        "Git account",
        "No Git account: PRs can't be read or reviewed.",
        "Settings → Integrations → add a GitHub, GitLab, Bitbucket, Gitea or Azure DevOps account.",
      ),
    );
    return out;
  }
  out.push(
    check(
      "forge-account",
      forgeHasToken(first) ? "ok" : "warn",
      "Git account",
      forgeHasToken(first)
        ? `${forges.length} account${forges.length === 1 ? "" : "s"}; PR links resolve by host.`
        : `${first.name} has no token: only public repos can be read, and reviews can't be posted on the PR.`,
      "Add a token to the Git account in Settings → Integrations.",
    ),
  );
  const { exact, globs } = slackAutoReviewRepos(reviewer);
  if (reviewer.autoReview && !exact.length && !globs.length) {
    out.push(
      check(
        "auto-review-repos",
        "fail",
        "Auto-review repos",
        reviewer.repos.length
          ? "Review new PRs is on, but no entry in repos can be polled (a * in the owner never is)."
          : "Review new PRs is on, but repos is empty, so nothing is polled.",
        "Add exact owner/repo entries to the repo filter.",
      ),
    );
  }
  for (const full of exact.slice(0, SLACK_HEALTH_MAX_REPOS)) {
    const slash = full.indexOf("/");
    const owner = full.slice(0, slash);
    const name = full.slice(slash + 1);
    const id = `forge-repo:${full}`;
    try {
      if (deps.forge.listPulls) {
        await deps.forge.listPulls(first, owner, name);
      } else if (deps.forge.listBranches) {
        await deps.forge.listBranches(first, owner, name);
      } else {
        continue;
      }
      out.push(check(id, "ok", `Repo ${full}`, `${first.name} can read it.`));
    } catch (err) {
      out.push(
        check(
          id,
          "fail",
          `Repo ${full}`,
          `${first.name} (${forgeLabel(first.kind)}) couldn't read it: ${errorText(err)}`,
          "Check the repo name and that the account's token can read it.",
        ),
      );
    }
  }
  if (exact.length > SLACK_HEALTH_MAX_REPOS) {
    out.push(
      check(
        "forge-repos-more",
        "ok",
        "More repos",
        `Checked the first ${SLACK_HEALTH_MAX_REPOS} of ${exact.length} exact repos.`,
      ),
    );
  }
  return out;
}

function modelChecks(reviewer: SlackReviewer, deps: SlackReviewerHealthDeps): Check[] {
  const out: Check[] = [];
  const pick = pickReviewProvider(deps.config, reviewer);
  if (!pick) {
    out.push(
      check(
        "provider",
        "fail",
        "Model",
        "No provider can run reviews: no enabled API provider with a key, and no CLI agent chosen.",
        "Enable an API provider with a key in Providers, or pick a CLI agent for this reviewer.",
      ),
    );
    return out;
  }
  const model = pick.model || "its default model";
  if (reviewer.providerId && pick.provider.id !== reviewer.providerId) {
    out.push(
      check(
        "provider",
        "warn",
        "Model",
        `The chosen provider can't run (disabled or no key), so reviews fall back to ${pick.provider.name} · ${model}.`,
        "Fix the provider in Providers, or pick another model.",
      ),
    );
  } else {
    out.push(check("provider", "ok", "Model", `${pick.provider.name} · ${model}.`));
  }
  if (pick.cli) {
    const problem = deps.cliSandboxProblem?.(pick.provider);
    out.push(
      problem
        ? check(
            "cli-sandbox",
            "fail",
            "CLI sandbox",
            `${pick.provider.name} can't run sandboxed here: ${problem}`,
            "Install the sandbox it names (Linux: apt install bubblewrap passt), or use an API provider.",
          )
        : check("cli-sandbox", "ok", "CLI sandbox", `${pick.provider.name} runs sandboxed.`),
    );
  }
  if (reviewer.maxCostUsd > 0) {
    const known = Boolean(resolveUsageRates(pick.provider, pick.model));
    out.push(
      check(
        "price",
        known ? "ok" : "warn",
        "Model price",
        known
          ? `The cost cap ($${reviewer.maxCostUsd}) can be enforced: ${model} has a known price.`
          : `No price is known for ${model}, so the $${reviewer.maxCostUsd} cost cap never triggers.`,
        "Set input and output prices on the provider in Providers.",
      ),
    );
  }
  return out;
}

/** Paused from Slack (`@Locus pause`): new posts and `autoReview` PRs aren't reviewed. */
function pausedChecks(reviewer: SlackReviewer, deps: SlackReviewerHealthDeps): Check[] {
  const until = slackReviewerPausedUntil(reviewer, deps.now());
  if (until === undefined) return [];
  return [
    check(
      "paused",
      "warn",
      "Paused",
      `Paused until ${new Date(until)
        .toISOString()
        .replace(/:\d\d\.\d{3}Z$/, " UTC")
        .replace(
          "T",
          " ",
        )}: PR links posted in the channel and new PRs from autoReview aren't reviewed. Watched review threads still work.`,
      reviewer.slackCommands === "off"
        ? "Choose Resume on the reviewer card."
        : "Say `@Locus resume` in the channel, or choose Resume on the reviewer card.",
    ),
  ];
}

function policyChecks(reviewer: SlackReviewer, deps: SlackReviewerHealthDeps): Check[] {
  const out: Check[] = [];
  if (reviewer.forgeMode === "verdict") {
    out.push(
      check(
        "forge-mode",
        "warn",
        "Approvals",
        "forgeMode is verdict: the reviewer approves PRs with no blocker or major finding.",
        "Keep branch protection that needs a human approval, or use comment mode.",
      ),
    );
  }
  const budgets = deps.config.budgets;
  const capped = Boolean(budgets?.dailyUsd || budgets?.dailyTokens);
  out.push(
    check(
      "budgets",
      capped || reviewer.maxCostUsd > 0 ? "ok" : "warn",
      "Spend caps",
      capped
        ? `Daily cap: ${[
            budgets?.dailyUsd ? `$${budgets.dailyUsd}` : "",
            budgets?.dailyTokens ? `${budgets.dailyTokens.toLocaleString("en-US")} tokens` : "",
          ]
            .filter(Boolean)
            .join(", ")}.`
        : reviewer.maxCostUsd > 0
          ? `No daily cap; each review stops reading the checkout at $${reviewer.maxCostUsd}.`
          : "No daily spend cap and no per-review cost cap.",
      "Set a daily cap in Settings → Advanced → Budgets, or a cost cap in Token budget.",
    ),
  );
  return out;
}

/**
 * Trusted analyzers (`analyzers`): a configured tool that isn't installed, or an ast-grep rules
 * folder that doesn't exist, is skipped on every review with only a trace note.
 */
async function analyzerChecks(
  reviewer: SlackReviewer,
  deps: SlackReviewerHealthDeps,
): Promise<Check[]> {
  const analyzers = reviewer.analyzers;
  if (!slackReviewAnalyzersOn(analyzers)) return [];
  const which = deps.findBinary ?? ((name: string) => findOnPath(name));
  const isDir =
    deps.isDir ??
    ((path: string) =>
      stat(path).then(
        (info) => info.isDirectory(),
        () => false,
      ));
  const out: Check[] = [];
  const pick = pickReviewProvider(deps.config, reviewer);
  if (pick?.cli) {
    out.push(
      check(
        "analyzers-cli",
        "warn",
        "Analyzers",
        `Analyzers only run for API models; ${pick.provider.name} is a CLI agent, so they are skipped.`,
        "Pick an API provider for this reviewer, or remove the analyzers.",
      ),
    );
    return out;
  }
  if (!reviewer.cloneRepo) {
    out.push(
      check(
        "analyzers-clone",
        "warn",
        "Analyzers",
        "Analyzers run over the clone, and Clone the repo is off, so they are skipped.",
        "Turn on Clone the repo and check around the diff.",
      ),
    );
    return out;
  }
  if (analyzers.semgrep?.configs.length) {
    const found = await which("semgrep").catch(() => undefined);
    out.push(
      found
        ? check("analyzer-semgrep", "ok", "Semgrep", `Found at ${found}.`)
        : check(
            "analyzer-semgrep",
            "warn",
            "Semgrep",
            "Semgrep rules are set but semgrep isn't on the server's PATH, so it is skipped.",
            "Install Semgrep (pipx install semgrep) where Locus runs, or remove the Semgrep rules.",
          ),
    );
  }
  const rulesDir = analyzers.astGrep?.rulesDir;
  if (rulesDir) {
    const found =
      (await which("ast-grep").catch(() => undefined)) ??
      (await which("sg").catch(() => undefined));
    const dir = await isDir(rulesDir);
    out.push(
      !found
        ? check(
            "analyzer-ast-grep",
            "warn",
            "ast-grep",
            "An ast-grep rules folder is set but ast-grep isn't on the server's PATH, so it is skipped.",
            "Install ast-grep (npm i -g @ast-grep/cli) where Locus runs, or clear the rules folder.",
          )
        : !dir
          ? check(
              "analyzer-ast-grep",
              "warn",
              "ast-grep",
              `The rules folder ${rulesDir} doesn't exist, so ast-grep has no rules to run.`,
              "Point the rules folder at an existing folder of ast-grep rules.",
            )
          : check(
              "analyzer-ast-grep",
              "ok",
              "ast-grep",
              `Found at ${found}; rules in ${rulesDir}.`,
            ),
    );
  }
  return out;
}

/**
 * Production context (`productionContext`) on with no Sentry or incident.io account to read: a
 * note, not a warning, since reviews simply go without it.
 */
function productionChecks(reviewer: SlackReviewer, deps: SlackReviewerHealthDeps): Check[] {
  const settings = reviewer.productionContext;
  if (!settings.enabled) return [];
  const rows = deps.config.integrations ?? [];
  const has = (kind: "sentry" | "incidentio" | "datadog" | "pagerduty") =>
    rows.some((row) => row.kind === kind && integrationHasToken(row));
  const services = productionServiceChecks(settings, has);
  if (!settings.sentry && !settings.incidents) return services;
  if ((settings.sentry && has("sentry")) || (settings.incidents && has("incidentio"))) {
    return services;
  }
  return [
    check(
      "production-context",
      "ok",
      "Production context",
      "On, but there is no Sentry or incident.io account in Settings → Integrations, so reviews go without it. Add one to send the changed files' production errors and incidents with each review.",
    ),
    ...services,
  ];
}

/** A Datadog or PagerDuty service map with no account to read it: a note, never a warning. */
function productionServiceChecks(
  settings: SlackReviewer["productionContext"],
  has: (kind: "datadog" | "pagerduty") => boolean,
): Check[] {
  const missing = [
    settings.datadog && Object.keys(settings.datadogServices).length && !has("datadog")
      ? "Datadog"
      : "",
    settings.pagerduty && Object.keys(settings.pagerdutyServices).length && !has("pagerduty")
      ? "PagerDuty"
      : "",
  ].filter(Boolean);
  if (!missing.length) return [];
  return [
    check(
      "production-services",
      "ok",
      "Production context services",
      `A ${missing.join(" and ")} service map is set, but there is no ${missing.join(" or ")} account in Settings → Integrations, so reviews go without it.`,
    ),
  ];
}

/**
 * Outcome watch (`outcomeWatch`) on with nothing it can read: no forge commit listing for
 * reverts and fixes, and no Sentry account. A note, never a warning: merged PRs just go unwatched.
 */
function outcomeWatchChecks(reviewer: SlackReviewer, deps: SlackReviewerHealthDeps): Check[] {
  const watch = reviewer.outcomeWatch;
  if (!watch.enabled) return [];
  const commits = watch.commits && Boolean(deps.forge.listCommits && deps.forge.compareCommits);
  const sentry =
    watch.sentry &&
    (deps.config.integrations ?? []).some(
      (row) => row.kind === "sentry" && integrationHasToken(row),
    );
  if (commits || sentry) return [];
  return [
    check(
      "outcome-watch",
      "ok",
      "Outcome watch",
      "On, but it has nothing to read: this forge can't list commits for reverts and fixes, and there is no Sentry account in Settings → Integrations. Merged PRs go unwatched.",
    ),
  ];
}

/**
 * A reviewer exported to another machine (`hostedElsewhere`) never runs here, so the two copies
 * can't double-post. Warn so nobody mistakes the quiet copy for a broken one.
 */
export function hostedElsewhereChecks(reviewer: SlackReviewer): Check[] {
  const mark = reviewer.hostedElsewhere;
  if (!mark) return [];
  const since = mark.at ? ` since ${mark.at.slice(0, 10)}` : "";
  const detail = reviewer.enabled
    ? `Turned on here, but it was moved to ${mark.host}${since}, so this copy doesn't poll or post. Two copies would post every review twice.`
    : `Moved to ${mark.host}${since}. This copy doesn't poll or post, so the two can't double-post.`;
  return [
    check(
      "hosted-elsewhere",
      "warn",
      "Runs on another machine",
      detail,
      `To run it here again, stop it on ${mark.host}, then run \`locus reviewers import <file>\` on this machine with the file you exported.`,
    ),
  ];
}

/**
 * Feature-flag context with a rollout provider but no account of that kind: a note, since reviews
 * still get the flag checks found in the diff, just not their rollout.
 */
function flagChecks(reviewer: SlackReviewer, deps: SlackReviewerHealthDeps): Check[] {
  const settings = reviewer.flagContext;
  if (!settings.enabled || settings.provider === "none") return [];
  const kind = settings.provider;
  if (
    (deps.config.integrations ?? []).some((row) => row.kind === kind && integrationHasToken(row))
  ) {
    return [];
  }
  const name = kind === "launchdarkly" ? "LaunchDarkly" : "Unleash";
  return [
    check(
      "flag-context",
      "ok",
      "Feature flags",
      `Reads rollout from ${name}, but there is no ${name} account with a token in Settings → Integrations, so reviews only see the flag checks in the diff. Add one to say how much traffic a flagged change reaches.`,
    ),
  ];
}

/** Run every check for `reviewer`. */
export async function runSlackReviewerHealth(
  reviewer: SlackReviewer,
  deps: SlackReviewerHealthDeps,
): Promise<SlackReviewerHealthReport> {
  const signedIn = (deps.config.integrations ?? []).some((row) => slackClientReady(row));
  const probe =
    signedIn && reviewer.channelId && deps.slackProbe
      ? await deps.slackProbe(reviewer.channelId).catch(() => undefined)
      : undefined;
  const checks = [
    ...stateSaveChecks(deps),
    ...hostedElsewhereChecks(reviewer),
    ...slackChecks(reviewer, deps, probe),
    ...(await forgeChecks(reviewer, deps)),
    ...modelChecks(reviewer, deps),
    ...(await analyzerChecks(reviewer, deps)),
    ...pausedChecks(reviewer, deps),
    ...policyChecks(reviewer, deps),
    ...(await accuracyWatchChecks(reviewer, deps)),
    ...productionChecks(reviewer, deps),
    ...outcomeWatchChecks(reviewer, deps),
    ...flagChecks(reviewer, deps),
    ...slackFixLoopHealth(reviewer, {
      cliModel: Boolean(pickReviewProvider(deps.config, reviewer)?.cli),
    }).map((row) => check(row.id, row.status, row.title, row.detail, row.fix)),
    ...(await visualCheckHealth(reviewer, deps)),
    ...codeScanningChecks(reviewer, deps),
    ...slackMergeGateHealth(reviewer, {
      forgeKinds: (deps.config.forges ?? []).map((row) => row.kind),
      ...(deps.gateError ? { lastError: deps.gateError } : {}),
    }).map((row) => check(row.id, row.status, row.title, row.detail, row.fix)),
  ];
  return {
    reviewerId: reviewer.id,
    at: new Date(deps.now()).toISOString(),
    status: slackReviewerHealthStatus(checks),
    checks,
  };
}
