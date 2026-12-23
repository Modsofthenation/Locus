/**
 * Slack PR reviewer config: the `SlackReviewer` shape, its defaults and limits, and the parsers that
 * turn stored JSON into it. Re-exported from `./slackReviewer.ts`.
 */
import type { SlackPostAs } from "./integration.js";
import {
  parseSlackReviewReactionMap,
  type SlackReviewReactionMap,
} from "./slackReviewReactions.js";
import { parseSlackReviewAnalyzers, type SlackReviewAnalyzers } from "./slackReviewTools.js";
import {
  parseSlackReviewDependencyLicenses,
  type SlackReviewDependencyLicenses,
} from "./slackReviewLicenses.js";
import {
  parseSlackReviewerHostedElsewhere,
  type SlackReviewerHostedElsewhere,
} from "./slackReviewerHosting.js";
import {
  parseSlackSpecialistPasses,
  parseSlackSpecialistWhen,
  type SlackSpecialistPass,
  type SlackSpecialistWhen,
} from "./slackReviewSpecialists.js";
import {
  SLACK_SUGGEST_REVIEWERS_MODES,
  type SlackSuggestReviewersMode,
} from "./slackReviewOwners.js";
import {
  parseSlackReviewerDigest,
  parseSlackReviewerImpactReport,
  parseSlackReviewerStaleNudge,
  type SlackReviewerDigest,
  type SlackReviewerImpactReport,
  type SlackReviewerStaleNudge,
} from "./slackReviewerDigest.js";
import {
  parseSlackReviewAccessibility,
  SLACK_REVIEW_ACCESSIBILITY_DEFAULT,
  type SlackReviewAccessibilityCheck,
} from "./slackReviewAccessibility.js";
import { applySlackReviewerPreset, type SlackReviewerPreset } from "./slackReviewerPresets.js";
import { SLACK_REVIEW_PERSONAS, type SlackReviewPersona } from "./slackReviewPersona.js";
import { parseSlackReviewCiFailures, type SlackReviewCiFailures } from "./slackReviewCiFailures.js";
import {
  parseSlackReviewerCommandMode,
  parseSlackReviewerPausedUntil,
  SLACK_REVIEWER_COMMAND_MODE_NEW_DEFAULT,
  type SlackReviewerCommandMode,
} from "./slackReviewerCommandConfig.js";

/** `comment` posts a COMMENT review. `verdict` may APPROVE / REQUEST_CHANGES. `none` stays in Slack. */
export const SLACK_REVIEWER_FORGE_MODES = ["comment", "verdict", "none"] as const;
export type SlackReviewerForgeMode = (typeof SLACK_REVIEWER_FORGE_MODES)[number];

export const SLACK_REVIEW_SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export type SlackReviewSeverity = (typeof SLACK_REVIEW_SEVERITIES)[number];

/** How sure the model is that a finding is real, most sure first. */
export const SLACK_REVIEW_CONFIDENCES = ["high", "medium", "low"] as const;
export type SlackReviewConfidence = (typeof SLACK_REVIEW_CONFIDENCES)[number];

/**
 * What kind of problem a finding is. `bug` covers wrong behaviour, data loss, races and missing
 * error handling; `design` covers broken contracts, API shape and maintainability.
 */
export const SLACK_REVIEW_CATEGORIES = [
  "bug",
  "security",
  "performance",
  "tests",
  "design",
  "style",
] as const;
export type SlackReviewCategory = (typeof SLACK_REVIEW_CATEGORIES)[number];

/**
 * Which findings `verifyFindings` double-checks: `serious` blocker and major only; `uncertain`
 * also low-confidence minor findings; `all` every blocker, major and minor finding.
 */
export const SLACK_REVIEW_VERIFY_SCOPES = ["serious", "uncertain", "all"] as const;
export type SlackReviewVerifyScope = (typeof SLACK_REVIEW_VERIFY_SCOPES)[number];

export type SlackReviewVerdict = "approve" | "comment" | "request_changes";

export interface SlackReviewerStatusTemplates {
  /** Posted when the review starts. */
  started: string;
  /** Findings left, no change request. */
  commented: string;
  /** Verdict mode, no blocking findings: the PR was approved on the forge. */
  approved: string;
  /** Verdict mode, blocking findings: changes were requested on the forge. */
  changesRequested: string;
  /** No findings at or above `minSeverity`, and nothing was approved (comment or none mode). */
  clean: string;
  /** Review could not run (forge, provider, or parse error). */
  failed: string;
  /** Draft, closed, already reviewed at this SHA, or nothing reviewable. */
  skipped: string;
  /** Posted when a review has to wait behind others. `{ahead}` says how many. */
  queued: string;
  /** Reply to "won't fix #2" / "false positive #1" in the review thread. */
  dismissed: string;
  /**
   * A large PR reviewed in parts: posted as each part finishes. `{part}` is "2 of 5";
   * `{findings}` is that part's comments with `postPartFindings` on, else empty.
   */
  partDone: string;
}

export interface SlackReviewer {
  id: string;
  name: string;
  enabled: boolean;
  /** Slack channel id to watch (C…/G…). Top-level posts only; thread replies are ignored. Empty = draft. */
  channelId: string;
  /** Operator review instructions, appended to the fixed output contract. */
  prompt: string;
  /** The voice reviews and thread answers are written in. Wording only. Default `none`. */
  persona: SlackReviewPersona;
  /** PR author's forge login (lower case) → persona for their PRs, over `persona`. Default none. */
  authorPersonas: Record<string, SlackReviewPersona>;
  /** Provider / model for the review. Empty falls back to the Slack account default, then the first one-shot provider. */
  providerId?: string;
  model?: string;
  /** Identity for thread replies. Default `bot` so teammates can tell the reviewer from you. */
  postAs: SlackPostAs;
  /** Add the sending Locus instance's version to Slack messages. Default off. */
  includeLocusVersion: boolean;
  forgeMode: SlackReviewerForgeMode;
  /** Findings below this severity are dropped before posting. Default `minor`. */
  minSeverity: SlackReviewSeverity;
  /**
   * Findings the model is less sure of than this are dropped before posting. Blockers are never
   * dropped by confidence alone (verification looks at them instead). Default `low`: keep all.
   */
  minConfidence: SlackReviewConfidence;
  /** Finding categories never posted (blockers excepted), e.g. `["style"]`. Default none. */
  skipCategories: SlackReviewCategory[];
  /** `owner/repo` patterns (`*` wildcard). Empty reviews any repo a forge account can read. */
  repos: string[];
  /** Extra path globs to leave out of the diff, on top of the built-in lockfile / generated list. */
  ignorePaths: string[];
  /**
   * PR labels that opt a PR out of review (any case). A PR carrying one, or with `[skip review]` /
   * `[no review]` in its title, is skipped before the model with a "skipped" reply. Default
   * `["no-review", "skip-review"]`; empty turns label opt-outs off (the title marker still works).
   */
  skipLabels: string[];
  /** Base-branch globs (`main`, `release/*`). PRs into other branches are ignored silently. Empty = any. */
  baseBranches: string[];
  /**
   * Slack member ids allowed to ask for a review: a top-level post, or a re-review / retry / question
   * in a review thread. Others are ignored silently. Empty = anyone in the channel. Dismissals stay
   * open to anyone.
   */
  allowedRequesters: string[];
  /**
   * Slack member ids whose posts and requests this reviewer never reviews: a top-level post, an
   * @-mention, or a re-review / retry / question in a review thread is ignored silently, even when
   * `allowedRequesters` lists them. With `autoReview`, PRs whose author maps to one of them through
   * `authorSlackIds` aren't posted or reviewed either. Dismissals stay open to anyone. Empty = none.
   */
  excludedUsers: string[];
  /** Extra operator instructions sent with a review when its changed files match `glob`. */
  pathPrompts: SlackReviewerPathPrompt[];
  /** Diff budget in characters (~4 chars per token). Default 48 000. */
  maxDiffChars: number;
  /** Per-file budget in characters. Default 8 000. */
  maxFileChars: number;
  /** Unchanged lines kept around each change. Default 2. */
  contextLines: number;
  /** Inline comments per review. Default 8. */
  maxComments: number;
  /** Completion cap. Default 2 048. */
  maxOutputTokens: number;
  /**
   * No diff or per-file cap, and the output cap at its maximum. Context trimming and the ignore
   * list still apply. A very large PR can exceed the model's context window and fail the review.
   */
  unlimitedTokens: boolean;
  skipDrafts: boolean;
  /** Review again when the same PR is posted after new commits. Default true. */
  rereviewOnNewCommits: boolean;
  /**
   * Watch the reviewer's own threads for a reply asking for a re-review ("re-review", "review
   * again", "PTAL") and review again in that thread after new commits. Default true.
   */
  rereviewOnThreadReply: boolean;
  /** React on the original post as the review moves on (uses the Slack user token). Default false. */
  reactions: boolean;
  /** Which emoji mean what on the original post. Default: the classic 👀 → 📝 / ✅ / ❌ set. */
  reactionMap: SlackReviewReactionMap;
  /**
   * Clone the PR head (shallow, read-only) and let the model read files, search and list folders
   * in it before it answers, so it can check callers, types and tests the diff does not show.
   * Default true. Off: one tool-less completion over the diff.
   */
  cloneRepo: boolean;
  /** Tool rounds the model may take in the checkout before it must answer. Default 12. */
  maxToolRounds: number;
  /**
   * Give an API model `git_log` and `git_blame` over the clone. The first call deepens the shallow
   * clone by `historyDepth` commits. Default true.
   */
  historyTools: boolean;
  /** Commits fetched behind the PR head for the history tools (10–1,000). Default 200. */
  historyDepth: number;
  /**
   * Operator-configured Semgrep / ast-grep runs over the changed files, sandboxed, with their hits
   * sent to the model as untrusted data. Never set by `.locus/review.yml`. Default none.
   */
  analyzers: SlackReviewAnalyzers;
  /**
   * Send the repo's own reviewing rules (AGENTS.md, CLAUDE.md, REVIEW.md, CONTRIBUTING.md,
   * .github/copilot-instructions.md) from the base branch with each review. Default true.
   */
  repoGuidelines: boolean;
  /**
   * On a follow-up review, send only what changed since the last reviewed commit (plus the earlier
   * findings) instead of the whole PR again. Falls back to the whole PR after a force-push or on a
   * forge that can't compare commits. Default true.
   */
  incrementalRereview: boolean;
  /** Tell the model which CI checks pass, fail or are still running at the head commit. Default true. */
  ciContext: boolean;
  /** Verdict mode: don't approve while a CI check is failing; leave a comment review instead. Default true. */
  holdApprovalOnFailingCi: boolean;
  /** Send the issues the PR says it closes ("Fixes #123"), so the model can check the change does what they ask. Default true. */
  linkedIssues: boolean;
  /** Let inline findings carry a one-click suggested fix (a GitHub / GitLab suggestion block). Default true. */
  suggestions: boolean;
  /** A thread reply like "won't fix #2" or "false positive #1" dismisses that finding for later reviews. Default true. */
  dismissInThread: boolean;
  /**
   * Answer questions about the review when someone @-mentions the reviewer in its thread. One small
   * model call per question. Default false.
   */
  answerQuestions: boolean;
  /**
   * Add Block Kit buttons to the final reply: per finding 👍 / 👎 / Dismiss / Fix / Explain, and
   * Re-review / Full re-review / Stop watching. Bot posts only; a post Slack refuses with blocks is
   * sent as text. Default true.
   */
  interactiveButtons: boolean;
  /**
   * "fix #2" / "fix all" in the thread (and "@locus fix #2" on the PR with `reviewOnPrComment`)
   * starts a Locus agent on the PR head branch to fix those findings, when the repo is linked in
   * Settings → Repos. Default true.
   */
  fixInThread: boolean;
  /**
   * Lookup rounds a thread answer may take in a fresh clone of the PR head (with `cloneRepo` and an
   * API model), with the review's read-only tools. 0 = one tool-less completion over the diff.
   * Default 4.
   */
  answerToolRounds: number;
  /** Start the final message with an @-mention of the PR author, when `authorSlackIds` maps them. Default true. */
  mentionAuthor: boolean;
  /** Forge login (lower case) → Slack user id, for `mentionAuthor`. */
  authorSlackIds: Record<string, string>;
  /**
   * Estimated spend at which a review stops reading the checkout and must answer, in USD. 0 = no
   * cap. Only applies when the model's price is known.
   */
  maxCostUsd: number;
  /** Review threads watched per reviewer for re-review requests, dismissals and questions. Default 25. */
  maxWatchedThreads: number;
  /**
   * Send the comments already on the PR (people's and other bots', not this reviewer's), so the
   * model doesn't repeat a point someone already made. Default true.
   */
  prDiscussion: boolean;
  /** With `ciContext`, send the condensed log of up to two failing CI jobs. Default true. */
  ciLogs: boolean;
  /**
   * With `ciContext`, explain why CI failed: the trimmed log of the most relevant failing checks,
   * flaky / pre-existing failures marked, and a "🔴 CI:" line per check in the Slack reply.
   * Replaces `ciLogs` when on. Off by default.
   */
  ciFailures: SlackReviewCiFailures;
  /** On a follow-up review, resolve this reviewer's PR comment threads for findings now fixed. Default true. */
  resolveFixedThreads: boolean;
  /** A "won't fix #2" comment on the PR, or a "won't fix" reply to one of its inline comments, dismisses that finding. Default true. */
  dismissOnPr: boolean;
  /**
   * Remember dismissed findings per repo ("by design", "false positive") and send the recent ones
   * with later reviews of any PR in that repo. Settings lists them and can forget them. Default true.
   */
  learnFromDismissals: boolean;
  /**
   * Remember earlier findings a follow-up review found fixed, per repo, and send the most relevant
   * with later reviews of any PR in that repo as issues the team acts on. Default true.
   */
  learnFromFixes: boolean;
  /**
   * A PR whose diff doesn't fit the budget is reviewed in up to `SLACK_REVIEW_MAX_PARTS` parts,
   * one model call each, and the findings are merged, instead of listing the rest by name. Each
   * part's result is posted in the Slack thread as it finishes. Default false: it multiplies the
   * cost of a large PR.
   */
  splitLargePrs: boolean;
  /**
   * With `splitLargePrs`: each part's Slack message (`partDone`) also lists that part's comments
   * (`{findings}`), so feedback shows up in the thread as each part finishes instead of only in
   * the final reply. They are not yet verified or merged; the final reply stays the numbered list
   * that "won't fix #n" refers to, and the forge review is still posted once at the end.
   * Default false.
   */
  postPartFindings: boolean;
  /**
   * With `splitLargePrs`: when a part's model call fails (after its retry), carry on with the
   * other parts and post what they found as a partial review, never an approval, naming the files
   * that weren't reviewed. A retry, or the next review after new commits, covers those files.
   * Fails the whole review when every part fails. Default false: one failed part fails the review.
   */
  partialReviews: boolean;
  /**
   * Feature suggestions (`slackReviewerRecommendations`) the operator hid, by id. Hidden tips are
   * never shown again in Settings or the digest. Default none.
   */
  hiddenTips?: string[];
  /**
   * Upload each finished review's open findings to GitHub code scanning as SARIF, so they stay
   * listed on the PR and the Security tab. GitHub only; the token needs `security_events`. Each
   * upload replaces the PR's last one, closing fixed and dismissed findings. Default false.
   */
  codeScanning: boolean;
  /**
   * Poll the open PRs of the repos in `repos` (exact `owner/repo`, or a `*` in the repo name when
   * the forge can list the owner's repos) and review each newly opened or newly ready PR, posting
   * it to the channel first. Needs a non-empty `repos`. Default false.
   */
  autoReview: boolean;
  /**
   * A PR comment "@locus review" / "locus re-review" asks for a review. PRs with a watched thread
   * are checked always; other PRs only while `autoReview` polls their repo. Default false.
   */
  reviewOnPrComment: boolean;
  /**
   * A reply in a thread of the reviewer's channel that it isn't watching, @-mentioning the identity
   * it posts as with a review request or a PR link ("@Locus review this", "@Locus <PR link>"),
   * reviews that PR in the thread. The link is taken from the reply, else the thread's first post,
   * else the newest earlier reply with one. Needs Socket Mode message events. Default true.
   */
  reviewOnMention: boolean;
  /** Reviews this reviewer runs at once (1–4). Two reviews of the same PR never overlap. Default 1. */
  maxConcurrentReviews: number;
  /**
   * Before posting, send the blocker and major findings, each with the code around its line, to
   * one small tool-less completion that confirms, downgrades or rejects each. Default true.
   */
  verifyFindings: boolean;
  adaptiveReview?: boolean;
  shadowRouting?: boolean;
  livingSummary?: boolean;
  /** Provider / model for that check (a second opinion). Empty = the review's own provider and model. */
  verifyProviderId?: string;
  verifyModel?: string;
  /** Which findings the check looks at. Default `uncertain`: blocker, major and low-confidence minor. */
  verifyScope: SlackReviewVerifyScope;
  /**
   * Lookup rounds the check may take in the clone (read_file, list_dir, find_files, grep) before it
   * must answer, for an API model with a clone. 0 = no tools, the code around each line only. Default 3.
   */
  verifyToolRounds: number;
  /**
   * Settings for some repos only: the first row whose `repos` globs match the PR's repo applies.
   * See `resolveEffectiveSlackReviewer`. At most `SLACK_REVIEWER_REPO_OVERRIDES_MAX`.
   */
  repoOverrides: SlackReviewerRepoOverride[];
  /** Send the review prompt of the matching linked repo (Settings → Repos) with each review. Default true. */
  linkedRepoPrompt: boolean;
  /**
   * Read `.locus/review.yml` (or `.yaml` / `.json`) from the base branch. Untrusted: it can only
   * narrow the review (ignore paths, raise the floor, add fenced instructions). Default true.
   */
  repoConfig: boolean;
  /** Repo-root guideline files, in the order they are read. Default `SLACK_REVIEW_GUIDELINE_PATHS`. */
  guidelineFiles: string[];
  /** Characters of guideline files (root and nested) per review. Default 12 000. */
  guidelineBudgetChars: number;
  /** Model picked by diff size or changed paths; the first matching row wins. */
  modelRoutes: SlackReviewerModelRoute[];
  /** Models a Slack request may pick with "with <alias>". Default none. */
  requestModels: Record<string, SlackReviewerRequestModel>;
  /**
   * Run extra focused review passes (security, concurrency, contracts, tests) besides the main one
   * on PRs `specialistWhen` picks, and merge their findings. Each pass is a full review call, so
   * this multiplies the cost of those PRs. Not with `splitLargePrs` parts. Default false.
   */
  specialistPasses: boolean;
  /** Which specialist passes run. Default security, concurrency, contracts, tests; iac, privacy and performance are opt-in. */
  specialistPassesList: SlackSpecialistPass[];
  /**
   * When specialist passes run, by changed lines and paths, and which passes need a relevant file
   * (`relevantOnly`, `passPaths`). Default `{ minDiffLines: 200 }`.
   */
  specialistWhen: SlackSpecialistWhen;
  /**
   * Ask the model for the change's risk, a short walkthrough and a test plan, and show the risk in
   * the final reply and all three on the PR review. Default true.
   */
  triage: boolean;
  /** With `triage`, post the walkthrough and test plan as a reply after the final reply. Default false. */
  triageDetail: boolean;
  /**
   * Suggest up to 3 human reviewers in the final reply, from CODEOWNERS and recent authors of the
   * changed files. `names` shows names only; `mention` @-mentions people mapped in
   * `authorSlackIds`. Default `names`.
   */
  suggestReviewers: SlackSuggestReviewersMode;
  /** A daily post to the channel listing open PRs, most urgent first. Off by default. */
  digest: SlackReviewerDigest;
  /** One gentle reply in a review thread after a PR sat idle for `afterHours`. Off by default. */
  staleNudge: SlackReviewerStaleNudge;
  /**
   * A weekly post to the channel with what the reviewer did in the last 7 days (reviews, findings,
   * fixes, votes, spend). Off for saved reviewers, on for new ones.
   */
  impactReport: SlackReviewerImpactReport;
  /** Templates with `{pr}`, `{title}`, `{url}`, `{author}`, `{model}`, `{provider}`, `{files}`, `{tokens}`, `{checkout}`, `{options}`, `{config}`, `{comments}`, `{summary}`, `{progress}`, `{risk}`, `{reviewers}`, `{overlaps}`, `{walkthrough}`, `{testPlan}`, `{usage}`, `{providerUsage}`, `{reason}`, `{sha}`, `{findings}`, `{ahead}`, `{dismissed}`. */
  status: SlackReviewerStatusTemplates;
  /**
   * Shadow configurations: after each live review that ran to the end, the same PR at the same
   * head is reviewed again as a dry run with each shadow's `override`, in this reviewer's slots
   * after its live reviews, and scored over time against what happened to the live review. Nothing
   * is posted. At most `SLACK_REVIEWER_SHADOWS_MAX`. Default none.
   */
  shadows: SlackReviewerShadow[];
  /**
   * What to do with the Accuracy hints (`slackReviewAccuracyHintList`): `off` (default) shows
   * them; `suggest` also says which one auto-tune would apply; `apply` applies one at most once a
   * week, with a change log entry that can be reverted. Never drops a blocker.
   */
  autoTune: SlackReviewAutoTune;
  /**
   * Read the dependency changes the diff leaves out (manifests and lockfiles): packages added,
   * removed, upgraded or downgraded, new install scripts and names close to popular packages. No
   * model call. Default true.
   */
  dependencyCheck: boolean;
  /** With `dependencyCheck`, look up added and upgraded versions in the OSV advisory database. Default true. */
  dependencyAdvisories: boolean;
  /**
   * With `dependencyCheck`, the licence of each added or upgraded package (lockfile, else the
   * registry) against deny / allow lists of SPDX ids. Off by default.
   */
  dependencyLicenses: SlackReviewDependencyLicenses;
  /**
   * Scan added lines for credentials (keys, tokens, private keys) before the model runs. A hit is
   * always a blocker, whatever the model says. Default true.
   */
  secretScan: boolean;
  /**
   * After the double-check, try to prove blocker and major bug findings: a sandboxed container
   * with no network and no credentials writes a test that should fail at the PR head and runs it.
   * Off by default: it needs Docker and costs about one review per finding.
   */
  proveFindings: SlackReviewProve;
  /**
   * Use the editor language servers (TypeScript, Python, Go, Rust, Java) in the sandbox for
   * `find_definition`, `find_references` and `diagnostics` instead of the regex symbol index.
   * Needs the servers on the server's PATH. Default false.
   */
  languageServers: boolean;
  /**
   * Read the Jira or Linear tickets the PR names (`ABC-123` in the title, branch or description)
   * from the accounts in Settings → Integrations, so the model can check the acceptance criteria.
   * Default true.
   */
  ticketContext: boolean;
  /**
   * Remember human review comments on PRs this reviewer reviewed that no finding matched (what
   * people caught that it missed), per repo, send the relevant ones with later reviews, and offer
   * them as REVIEW.md rules. Default true.
   */
  learnFromMisses: boolean;
  /** Run a benchmark on a schedule and on prompt or model changes, and warn when accuracy drops. */
  accuracyWatch: SlackReviewerAccuracyWatch;
  /**
   * Production context: read the unresolved Sentry issues whose stack frames are in the changed
   * files and the recent incident.io incidents that name them, with the accounts in Settings →
   * Integrations, so the model knows what the changed code does in production. Optionally review
   * hot code (busy errors, recent incidents) more strictly. Read-only. On by default; does
   * nothing without a Sentry or incident.io account.
   */
  productionContext: SlackReviewProductionContext;
  /**
   * Cross-repo impact: when the PR changes something other code can depend on (an exported
   * symbol, an HTTP route, an event or message name, a schema field, a config key), search the
   * other linked repos (Settings → Repos) for uses and flag the ones the change breaks. Off by
   * default: it fetches the other repos.
   */
  crossRepoImpact: SlackReviewCrossRepoImpact;
  /**
   * Docs drift: when the PR removes or renames a public name (an export, CLI flag, config key, env
   * var, route or event), search the repo's docs in the clone for mentions of the old name the PR
   * doesn't update, and report each as a finding on the doc line. Off by default.
   */
  docsDrift: SlackReviewDocsDrift;
  /**
   * Coverage of changed lines: read the coverage report CI already made for the PR head (a CI
   * artifact, or a path in the clone) and tell the model which added lines no test runs.
   * Optionally raise minor `tests` findings for the largest uncovered ranges. Off by default.
   */
  coverage: SlackReviewCoverage;
  /**
   * Fix until clean: after "fix #n" starts a fix agent, watch the PR for its push, re-review only
   * the new commits, rerun any proving test, post per finding whether it is fixed and verified, and
   * send what is still open back to the agent, up to `maxRounds`. Pushing still waits for
   * approval in Locus. Off by default.
   */
  fixLoop: SlackReviewFixLoop;
  /**
   * Outcome watch: after a reviewed PR merges, watch its base branch and production for a few days
   * for a revert, a bug-fix commit that changes lines the PR added, or a new Sentry issue in those
   * lines. Report each in the review thread as caught or missed, and add misses to a benchmark set
   * so accuracy and auto-tune learn from what actually escaped. Off by default.
   */
  outcomeWatch: SlackReviewOutcomeWatch;
  /**
   * Merge gate: set a commit status (GitHub, Gitea) or pipeline status (GitLab) on the PR head,
   * failing while findings at or above `blockOn` are open, so branch protection can require it.
   * Fixing, dismissing or a clean re-review turns it green. Off by default.
   */
  mergeGate: SlackReviewMergeGate;
  /**
   * Open-PR overlap: compare the PR with the repo's other open PRs and flag ones that edit the same
   * lines, or that add uses of a symbol, route or event this PR removes or renames (and the other
   * way round). Off by default: it reads every open PR's diff.
   */
  overlapCheck: SlackReviewOverlapCheck;
  /**
   * Feature-flag context: find flag checks the diff adds or removes and risky code that isn't
   * behind one, and (with a LaunchDarkly or Unleash account) read each flag's rollout in
   * `environment`, so the risk line says how much traffic the change really reaches. On by
   * default; the rollout lookup needs an account.
   */
  flagContext: SlackReviewFlagContext;
  /**
   * Visual check: for PRs that change UI files and have a preview deployment, screenshot the
   * affected routes on the preview and on the base deployment, attach them to the thread, and let
   * the model look for layout breaks. Off by default.
   */
  visualCheck: SlackReviewVisualCheck;
  /**
   * Rule suggestions: when the same confirmed finding (fixed or 👍) keeps recurring across PRs,
   * propose a REVIEW.md rule or a lint / Semgrep rule that would catch it without a review. Off by
   * default.
   */
  ruleSuggestions: SlackReviewRuleSuggestions;
  /**
   * Stacked PRs: when a PR's base branch is another open PR's head, say so, review only this
   * layer, carry dismissals from PRs lower in the stack, and don't re-review the lower layer's
   * commits when it merges and the base is retargeted. On by default.
   */
  stackedPrs: boolean;
  /**
   * Release notes: draft one user-facing changelog line from the review's walkthrough and add it to
   * the final reply (and the forge review). Off by default.
   */
  releaseNotes: boolean;
  /**
   * Set by `locus reviewers export` on the copy that was moved to another machine. A marked
   * reviewer never polls or posts here, even when `enabled`, so two machines can't double-post.
   * Importing the reviewer on this machine clears it. See docs/slack-reviewer-hosting.md.
   */
  hostedElsewhere?: SlackReviewerHostedElsewhere;
  /**
   * Who may change this reviewer's settings by tagging it in Slack (`@Locus quieter`, `@Locus
   * pause for 2h`, `@Locus skip docs/**`, `@Locus undo`). See `SLACK_REVIEWER_COMMAND_MODES`.
   * `off` for saved reviewers without the field, `requesters` for new ones.
   */
  slackCommands: SlackReviewerCommandMode;
  /**
   * While this ISO time is in the future, no new review starts from a channel post, a tag in an
   * unwatched thread or `autoReview`. Watched review threads keep working. Set by `@Locus pause`
   * (at most `SLACK_REVIEWER_PAUSE_MAX_DAYS` ahead), cleared by `@Locus resume` or Resume in
   * Settings. Absent = not paused.
   */
  pausedUntil?: string;
}

/** `productionContext`: Sentry issues, incident.io incidents, Datadog and PagerDuty for the changed files. */
export interface SlackReviewProductionContext {
  enabled: boolean;
  /** Search Sentry for unresolved issues with a stack frame in a changed file. Default true. */
  sentry: boolean;
  /** Search incident.io for incidents in the lookback window that name a changed file or module. Default true. */
  incidents: boolean;
  /** How far back to look (1–90 days). Default 14. */
  lookbackDays: number;
  /** Issues and incidents kept for the prompt, busiest first (1–10). Default 5. */
  maxItems: number;
  /**
   * Sentry projects to search per repo: `owner/repo` pattern (`*` allowed) → project slugs. A repo
   * with no row searches every project the token can see.
   */
  sentryProjects: Record<string, string[]>;
  /** A changed file is hot when its Sentry issues had at least this many events in the window (1–1,000,000). Default 100. */
  hotEvents: number;
  /**
   * Review hot code more strictly: when a changed file is hot or named by a recent incident, lower
   * the severity floor to `minor`, double-check every finding and (when set up) prove bug
   * findings. Default false: production context is only sent to the model.
   */
  strictOnHot: boolean;
  /** Read Datadog for the mapped services (error rate, p95, error logs, alerting monitors). Default true; needs an account and `datadogServices`. */
  datadog: boolean;
  /** `owner/repo` pattern, optionally `:path/glob` → Datadog service names. Empty: Datadog isn't read. */
  datadogServices: Record<string, string[]>;
  /** `env` tag for the Datadog queries; empty for every env. */
  datadogEnv: string;
  /** Datadog metric queries; `$filter` is `service:<name>[,env:<env>]`, `$service` and `$env` also work. */
  datadogQueries: { hits: string; errors: string; p95: string };
  /** Read PagerDuty incidents for the mapped services over `lookbackDays`. Default true; needs an account and `pagerdutyServices`. */
  pagerduty: boolean;
  /** `owner/repo` pattern, optionally `:path/glob` → PagerDuty service ids. Empty: PagerDuty isn't read. */
  pagerdutyServices: Record<string, string[]>;
}

export const SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT: SlackReviewProductionContext = {
  enabled: true,
  sentry: true,
  incidents: true,
  lookbackDays: 14,
  maxItems: 5,
  sentryProjects: {},
  hotEvents: 100,
  strictOnHot: false,
  datadog: true,
  datadogServices: {},
  datadogEnv: "",
  datadogQueries: {
    hits: "sum:trace.http.request.hits{$filter}.as_count()",
    errors: "sum:trace.http.request.errors{$filter}.as_count()",
    p95: "p95:trace.http.request{$filter}",
  },
  pagerduty: true,
  pagerdutyServices: {},
};

/** A service map (`owner/repo[:glob]` → names): at most 50 rows of at most 20 names. */
function productionServiceMap(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [pattern, names] of Object.entries(raw as Record<string, unknown>).slice(0, 50)) {
    const key = pattern.trim().slice(0, 200);
    const list = (typeof names === "string" ? names.split(",") : strList(names, 20))
      .map((row) => row.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 20);
    if (key && list.length) out[key] = list;
  }
  return out;
}

function productionQuery(raw: unknown, fallback: string): string {
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 500) : fallback;
}

export function parseSlackReviewProductionContext(raw: unknown): SlackReviewProductionContext {
  const d = SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT;
  const fresh = {
    sentryProjects: {},
    datadogServices: {},
    pagerdutyServices: {},
    datadogQueries: { ...d.datadogQueries },
  };
  if (raw === false) return { ...d, ...fresh, enabled: false };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d, ...fresh };
  const value = raw as Record<string, unknown>;
  const queries =
    value.datadogQueries && typeof value.datadogQueries === "object"
      ? (value.datadogQueries as Record<string, unknown>)
      : {};
  const projects: Record<string, string[]> = {};
  if (value.sentryProjects && typeof value.sentryProjects === "object") {
    for (const [pattern, slugs] of Object.entries(
      value.sentryProjects as Record<string, unknown>,
    ).slice(0, 50)) {
      const key = pattern.trim().toLowerCase().slice(0, 200);
      const list = (typeof slugs === "string" ? slugs.split(",") : strList(slugs, 20))
        .map((row) => row.trim())
        .filter(Boolean)
        .slice(0, 20);
      if (key && list.length) projects[key] = list;
    }
  }
  return {
    enabled: value.enabled !== false,
    sentry: value.sentry !== false,
    incidents: value.incidents !== false,
    lookbackDays: int(value.lookbackDays, d.lookbackDays, 1, 90),
    maxItems: int(value.maxItems, d.maxItems, 1, 10),
    sentryProjects: projects,
    hotEvents: int(value.hotEvents, d.hotEvents, 1, 1_000_000),
    strictOnHot: value.strictOnHot === true,
    datadog: value.datadog !== false,
    datadogServices: productionServiceMap(value.datadogServices),
    datadogEnv:
      typeof value.datadogEnv === "string" ? value.datadogEnv.trim().slice(0, 100) : d.datadogEnv,
    datadogQueries: {
      hits: productionQuery(queries.hits, d.datadogQueries.hits),
      errors: productionQuery(queries.errors, d.datadogQueries.errors),
      p95: productionQuery(queries.p95, d.datadogQueries.p95),
    },
    pagerduty: value.pagerduty !== false,
    pagerdutyServices: productionServiceMap(value.pagerdutyServices),
  };
}

/** `crossRepoImpact`: uses of changed contracts in the other linked repos. */
export interface SlackReviewCrossRepoImpact {
  enabled: boolean;
  /** `owner/repo` patterns (`*` allowed) of linked repos to search. Empty = every linked repo but the PR's. */
  repos: string[];
  /** Linked repos searched per review (1–20). Default 8. */
  maxRepos: number;
  /** Changed contracts (symbols, routes, events, keys) searched for per review (1–40). Default 15. */
  maxContracts: number;
  /** Uses kept for the prompt across all repos (1–100). Default 30. */
  maxHits: number;
}

export const SLACK_REVIEW_CROSS_REPO_DEFAULT: SlackReviewCrossRepoImpact = {
  enabled: false,
  repos: [],
  maxRepos: 8,
  maxContracts: 15,
  maxHits: 30,
};

export function parseSlackReviewCrossRepoImpact(raw: unknown): SlackReviewCrossRepoImpact {
  const d = SLACK_REVIEW_CROSS_REPO_DEFAULT;
  if (raw === true) return { ...d, repos: [], enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d, repos: [] };
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    repos: strList(value.repos, 50).map((row) => row.toLowerCase()),
    maxRepos: int(value.maxRepos, d.maxRepos, 1, 20),
    maxContracts: int(value.maxContracts, d.maxContracts, 1, 40),
    maxHits: int(value.maxHits, d.maxHits, 1, 100),
  };
}

/** `docsDrift`: docs that still mention a name the PR removes or renames. */
export interface SlackReviewDocsDrift {
  enabled: boolean;
  /** Globs of doc files to search (`**` and `*`; a glob without `/` matches the file name). */
  paths: string[];
  /** Globs of doc files left out (changelogs by default: they name old things on purpose). */
  ignore: string[];
  /** Severity of each finding. Default minor. */
  severity: SlackReviewSeverity;
  /** Changed names searched for per review (1–40). Default 10. */
  maxNames: number;
  /** Mentions reported per review (1–100). Default 20. */
  maxMentions: number;
  /** Also search the docs of the other linked repos (`crossRepoImpact.repos` picks them). */
  linkedRepos: boolean;
}

export const SLACK_REVIEW_DOCS_DRIFT_PATHS = [
  "**/*.md",
  "**/*.mdx",
  "docs/**",
  "**/*.rst",
  "**/README*",
] as const;
export const SLACK_REVIEW_DOCS_DRIFT_IGNORE = [
  "**/CHANGELOG*",
  "**/HISTORY*",
  "**/RELEASE*NOTES*",
  "**/node_modules/**",
  "**/vendor/**",
] as const;

export const SLACK_REVIEW_DOCS_DRIFT_DEFAULT: SlackReviewDocsDrift = {
  enabled: false,
  paths: [...SLACK_REVIEW_DOCS_DRIFT_PATHS],
  ignore: [...SLACK_REVIEW_DOCS_DRIFT_IGNORE],
  severity: "minor",
  maxNames: 10,
  maxMentions: 20,
  linkedRepos: false,
};

export function parseSlackReviewDocsDrift(raw: unknown): SlackReviewDocsDrift {
  const d = SLACK_REVIEW_DOCS_DRIFT_DEFAULT;
  const fresh = { ...d, paths: [...d.paths], ignore: [...d.ignore] };
  if (raw === true) return { ...fresh, enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fresh;
  const value = raw as Record<string, unknown>;
  const paths = strList(value.paths, 30);
  return {
    enabled: value.enabled === true,
    paths: Array.isArray(value.paths) && paths.length ? paths : fresh.paths,
    ignore: Array.isArray(value.ignore) ? strList(value.ignore, 30) : fresh.ignore,
    severity: oneOf(value.severity, SLACK_REVIEW_SEVERITIES, d.severity),
    maxNames: int(value.maxNames, d.maxNames, 1, 40),
    maxMentions: int(value.maxMentions, d.maxMentions, 1, 100),
    linkedRepos: value.linkedRepos === true,
  };
}

/** `coverage`: which changed lines the CI coverage report says no test runs. */
export interface SlackReviewCoverage {
  enabled: boolean;
  /**
   * CI artifact holding the report: a GitHub Actions artifact name, or on GitLab the name of the
   * job whose artifacts hold it. Empty skips artifacts. Default `coverage`.
   */
  artifact: string;
  /** A report file (or a folder holding one) in the clone. Empty skips it. Default empty. */
  path: string;
  /** Raise minor `tests` findings for the largest uncovered ranges. Default false. */
  findings: boolean;
  /** Uncovered changed lines a range needs before it becomes a finding (1–200). Default 5. */
  minLines: number;
  /** Coverage findings per review (1–10). Default 3. */
  maxFindings: number;
  /** The team's target for changed lines, in percent (0 = none, 1–100). Default 0. */
  minPercent: number;
}

export const SLACK_REVIEW_COVERAGE_DEFAULT: SlackReviewCoverage = {
  enabled: false,
  artifact: "coverage",
  path: "",
  findings: false,
  minLines: 5,
  maxFindings: 3,
  minPercent: 0,
};

export function parseSlackReviewCoverage(raw: unknown): SlackReviewCoverage {
  const d = SLACK_REVIEW_COVERAGE_DEFAULT;
  if (raw === true) return { ...d, enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d };
  const value = raw as Record<string, unknown>;
  const text = (v: unknown, fallback: string) =>
    typeof v === "string" ? v.trim().slice(0, 200) : fallback;
  return {
    enabled: value.enabled === true,
    artifact: text(value.artifact, d.artifact),
    path: text(value.path, d.path)
      .replace(/\\/g, "/")
      .replace(/^(?:\.\/)+/, ""),
    findings: value.findings === true,
    minLines: int(value.minLines, d.minLines, 1, 200),
    maxFindings: int(value.maxFindings, d.maxFindings, 1, 10),
    minPercent: int(value.minPercent, d.minPercent, 0, 100),
  };
}

/** `fixLoop`: fix, re-review and verify until the picked findings are clean. */
export interface SlackReviewFixLoop {
  enabled: boolean;
  /** Fix rounds per request, the first included (1–5). Default 2. */
  maxRounds: number;
  /**
   * A finding with a proving test (`proveFindings`) counts as verified only when that test passes
   * at the fix's head; otherwise the re-review's "resolved" is enough. Default true.
   */
  requireProof: boolean;
  /** Stop waiting for the agent's push after this many minutes (15–2,880). Default 240. */
  waitMinutes: number;
}

export const SLACK_REVIEW_FIX_LOOP_DEFAULT: SlackReviewFixLoop = {
  enabled: false,
  maxRounds: 2,
  requireProof: true,
  waitMinutes: 240,
};

export function parseSlackReviewFixLoop(raw: unknown): SlackReviewFixLoop {
  const d = SLACK_REVIEW_FIX_LOOP_DEFAULT;
  if (raw === true) return { ...d, enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d };
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    maxRounds: int(value.maxRounds, d.maxRounds, 1, 5),
    requireProof: value.requireProof !== false,
    waitMinutes: int(value.waitMinutes, d.waitMinutes, 15, 2_880),
  };
}

/** `outcomeWatch`: what happened to a reviewed PR after it merged. */
export interface SlackReviewOutcomeWatch {
  enabled: boolean;
  /** Days after the merge to keep watching (1–60). Default 14. */
  days: number;
  /** Look for reverts and bug-fix commits on the base branch. Default true. */
  commits: boolean;
  /** Look for new Sentry issues with a frame in lines the PR added (needs a Sentry account). Default true. */
  sentry: boolean;
  /** Post each outcome in the review thread. Default true. */
  postInThread: boolean;
  /** Add a missed outcome as a case to this reviewer's `Escaped bugs` benchmark set. Default true. */
  addToBenchmark: boolean;
}

export const SLACK_REVIEW_OUTCOME_WATCH_DEFAULT: SlackReviewOutcomeWatch = {
  enabled: false,
  days: 14,
  commits: true,
  sentry: true,
  postInThread: true,
  addToBenchmark: true,
};

export function parseSlackReviewOutcomeWatch(raw: unknown): SlackReviewOutcomeWatch {
  const d = SLACK_REVIEW_OUTCOME_WATCH_DEFAULT;
  if (raw === true) return { ...d, enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d };
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    days: int(value.days, d.days, 1, 60),
    commits: value.commits !== false,
    sentry: value.sentry !== false,
    postInThread: value.postInThread !== false,
    addToBenchmark: value.addToBenchmark !== false,
  };
}

/** Severities a merge gate can block on. */
export const SLACK_REVIEW_GATE_SEVERITIES = ["blocker", "major", "minor"] as const;
export type SlackReviewGateSeverity = (typeof SLACK_REVIEW_GATE_SEVERITIES)[number];

/** `mergeGate`: a commit status branch protection can require. */
export interface SlackReviewMergeGate {
  enabled: boolean;
  /** Status name (context) shown on the PR, 1–80 characters. Default `locus/review`. */
  context: string;
  /** Fail while an open finding is at or above this severity. Default `major`. */
  blockOn: SlackReviewGateSeverity;
  /** Set the status to pending while a review runs. Default true. */
  pendingWhileReviewing: boolean;
  /** When a review fails or is skipped for size or budget, fail the status instead of leaving it pending. Default false. */
  failOnError: boolean;
}

export const SLACK_REVIEW_MERGE_GATE_DEFAULT: SlackReviewMergeGate = {
  enabled: false,
  context: "locus/review",
  blockOn: "major",
  pendingWhileReviewing: true,
  failOnError: false,
};

export function parseSlackReviewMergeGate(raw: unknown): SlackReviewMergeGate {
  const d = SLACK_REVIEW_MERGE_GATE_DEFAULT;
  if (raw === true) return { ...d, enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d };
  const value = raw as Record<string, unknown>;
  const context = str(value.context).trim().replace(/\s+/g, " ").slice(0, 80);
  return {
    enabled: value.enabled === true,
    context: context || d.context,
    blockOn: (SLACK_REVIEW_GATE_SEVERITIES as readonly string[]).includes(str(value.blockOn))
      ? (value.blockOn as SlackReviewGateSeverity)
      : d.blockOn,
    pendingWhileReviewing: value.pendingWhileReviewing !== false,
    failOnError: value.failOnError === true,
  };
}

/** `overlapCheck`: clashes with the repo's other open PRs. */
export interface SlackReviewOverlapCheck {
  enabled: boolean;
  /** Other open PRs read per review, newest first (1–50). Default 20. */
  maxPrs: number;
  /** Flag PRs that edit the same lines (within `nearLines`). Default true. */
  sameLines: boolean;
  /** Lines apart that still count as the same place (0–20). Default 3. */
  nearLines: number;
  /** Flag PRs that use a symbol, route or event this PR removes or renames, and the other way round. Default true. */
  contracts: boolean;
  /** Clashes kept for the prompt and the reply (1–20). Default 8. */
  maxHits: number;
}

export const SLACK_REVIEW_OVERLAP_DEFAULT: SlackReviewOverlapCheck = {
  enabled: false,
  maxPrs: 20,
  sameLines: true,
  nearLines: 3,
  contracts: true,
  maxHits: 8,
};

export function parseSlackReviewOverlapCheck(raw: unknown): SlackReviewOverlapCheck {
  const d = SLACK_REVIEW_OVERLAP_DEFAULT;
  if (raw === true) return { ...d, enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d };
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    maxPrs: int(value.maxPrs, d.maxPrs, 1, 50),
    sameLines: value.sameLines !== false,
    nearLines: int(value.nearLines, d.nearLines, 0, 20),
    contracts: value.contracts !== false,
    maxHits: int(value.maxHits, d.maxHits, 1, 20),
  };
}

/** Flag services whose rollout `flagContext` can read. `none` = diff only. */
export const SLACK_REVIEW_FLAG_PROVIDERS = ["none", "launchdarkly", "unleash"] as const;
export type SlackReviewFlagProvider = (typeof SLACK_REVIEW_FLAG_PROVIDERS)[number];

/** `flagContext`: feature flags in the diff and their rollout. */
export interface SlackReviewFlagContext {
  enabled: boolean;
  /** Where to read rollout from. Default `none`. */
  provider: SlackReviewFlagProvider;
  /** Environment whose rollout counts (LaunchDarkly environment key, Unleash environment). Default `production`. */
  environment: string;
  /** LaunchDarkly project key, or Unleash project id. Default `default`. */
  project: string;
  /**
   * Extra function or hook names that check a flag, beyond the built-in list
   * (`useFlag`, `isEnabled`, `variation`, `boolVariation`, `isFeatureEnabled`, …). At most 20.
   */
  helpers: string[];
  /** Ask the model to say when risky code (auth, payments, migrations, data deletion) ships without a flag. Default true. */
  warnUnflagged: boolean;
}

export const SLACK_REVIEW_FLAG_CONTEXT_DEFAULT: SlackReviewFlagContext = {
  enabled: true,
  provider: "none",
  environment: "production",
  project: "default",
  helpers: [],
  warnUnflagged: true,
};

export function parseSlackReviewFlagContext(raw: unknown): SlackReviewFlagContext {
  const d = SLACK_REVIEW_FLAG_CONTEXT_DEFAULT;
  if (raw === false) return { ...d, helpers: [], enabled: false };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d, helpers: [] };
  const value = raw as Record<string, unknown>;
  const word = (v: unknown, fallback: string) =>
    str(v)
      .trim()
      .replace(/[^A-Za-z0-9._-]/g, "")
      .slice(0, 80) || fallback;
  return {
    enabled: value.enabled !== false,
    provider: (SLACK_REVIEW_FLAG_PROVIDERS as readonly string[]).includes(str(value.provider))
      ? (value.provider as SlackReviewFlagProvider)
      : d.provider,
    environment: word(value.environment, d.environment),
    project: word(value.project, d.project),
    helpers: strList(value.helpers, 20)
      .map((row) => row.trim())
      .filter((row) => /^[A-Za-z_$][A-Za-z0-9_$.]{0,79}$/.test(row)),
    warnUnflagged: value.warnUnflagged !== false,
  };
}

/** `visualCheck`: screenshots of the routes a UI change touches. */
export interface SlackReviewVisualCheck {
  enabled: boolean;
  /**
   * Globs of files that count as UI (a PR touching none is skipped). Default
   * `**\/*.{tsx,jsx,vue,svelte,css,scss,html}`.
   */
  uiPaths: string[];
  /**
   * Where to find the preview URL: `deployments` (the forge's deployment statuses, as Vercel,
   * Netlify and Render set them), or a URL template with `{number}`, `{branch}` and `{sha}`
   * (`https://pr-{number}.preview.acme.dev`). Default `deployments`.
   */
  previewUrl: string;
  /** URL of the deployment to compare with (the base), or empty to skip the comparison. */
  baseUrl: string;
  /**
   * File glob → route paths to screenshot (`src/pages/settings/** = /settings, /settings/billing`).
   * A changed file that matches no row adds `/`.
   */
  routes: Record<string, string[]>;
  /** Routes screenshotted per review (1–8). Default 3. */
  maxRoutes: number;
  /** Viewport widths in CSS pixels (320–2560), at most 3. Default 1280 and 390. */
  widths: number[];
  /** Send the screenshots to the model to look for layout breaks (needs a vision model). Default true. */
  inspect: boolean; /** Run axe-core on each page and report the violations this PR adds. Off by default. */
  accessibility: SlackReviewAccessibilityCheck;
}

export const SLACK_REVIEW_VISUAL_CHECK_DEFAULT: SlackReviewVisualCheck = {
  enabled: false,
  uiPaths: ["**/*.{tsx,jsx,vue,svelte,css,scss,html}"],
  previewUrl: "deployments",
  baseUrl: "",
  routes: {},
  maxRoutes: 3,
  widths: [1280, 390],
  inspect: true,
  accessibility: SLACK_REVIEW_ACCESSIBILITY_DEFAULT,
};

function httpUrl(value: unknown): string {
  const text = str(value).trim().slice(0, 500);
  return /^https?:\/\/[^\s]+$/i.test(text) ? text : "";
}

export function parseSlackReviewVisualCheck(raw: unknown): SlackReviewVisualCheck {
  const d = SLACK_REVIEW_VISUAL_CHECK_DEFAULT;
  const fresh = (): SlackReviewVisualCheck => ({
    ...d,
    uiPaths: [...d.uiPaths],
    routes: {},
    widths: [...d.widths],
    accessibility: parseSlackReviewAccessibility(undefined),
  });
  if (raw === true) return { ...fresh(), enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fresh();
  const value = raw as Record<string, unknown>;
  const routes: Record<string, string[]> = {};
  if (value.routes && typeof value.routes === "object" && !Array.isArray(value.routes)) {
    for (const [glob, list] of Object.entries(value.routes as Record<string, unknown>).slice(
      0,
      50,
    )) {
      const key = glob.trim().slice(0, 200);
      const paths = (typeof list === "string" ? list.split(",") : strList(list, 20))
        .map((row) => row.trim())
        .filter((row) => row.startsWith("/") && row.length <= 300 && !/\s/.test(row))
        .slice(0, 10);
      if (key && paths.length) routes[key] = paths;
    }
  }
  const previewGiven = str(value.previewUrl).trim();
  const widths = (Array.isArray(value.widths) ? value.widths : [])
    .map((w) => (typeof w === "number" ? w : Number(w)))
    .filter((w) => Number.isFinite(w))
    .map((w) => Math.min(2560, Math.max(320, Math.round(w))))
    .filter((w, i, all) => all.indexOf(w) === i)
    .slice(0, 3);
  const uiPaths = strList(value.uiPaths, 30)
    .map((row) => row.trim())
    .filter(Boolean);
  return {
    enabled: value.enabled === true,
    uiPaths: uiPaths.length ? uiPaths : [...d.uiPaths],
    previewUrl:
      previewGiven === "deployments" || !previewGiven
        ? "deployments"
        : httpUrl(previewGiven) || d.previewUrl,
    baseUrl: httpUrl(value.baseUrl),
    routes,
    maxRoutes: int(value.maxRoutes, d.maxRoutes, 1, 8),
    widths: widths.length ? widths : [...d.widths],
    inspect: value.inspect !== false,
    accessibility: parseSlackReviewAccessibility(value.accessibility),
  };
}

/** Kinds of rule `ruleSuggestions` may propose. */
export const SLACK_REVIEW_RULE_KINDS = ["review-md", "semgrep", "eslint"] as const;
export type SlackReviewRuleKind = (typeof SLACK_REVIEW_RULE_KINDS)[number];

/** `ruleSuggestions`: turn recurring confirmed findings into rules. */
export interface SlackReviewRuleSuggestions {
  enabled: boolean;
  /** Confirmed findings of one kind, on different PRs, before a rule is proposed (2–20). Default 3. */
  minOccurrences: number;
  /** Look back this many days for recurrences (7–180). Default 60. */
  windowDays: number;
  /** Kinds of rule to propose, in order of preference. Default all three. */
  kinds: SlackReviewRuleKind[];
  /** Post the proposal in the reviewer's channel (else it only shows in Settings). Default true. */
  postInChannel: boolean;
}

export const SLACK_REVIEW_RULE_SUGGESTIONS_DEFAULT: SlackReviewRuleSuggestions = {
  enabled: false,
  minOccurrences: 3,
  windowDays: 60,
  kinds: ["review-md", "semgrep", "eslint"],
  postInChannel: true,
};

export function parseSlackReviewRuleSuggestions(raw: unknown): SlackReviewRuleSuggestions {
  const d = SLACK_REVIEW_RULE_SUGGESTIONS_DEFAULT;
  if (raw === true) return { ...d, kinds: [...d.kinds], enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d, kinds: [...d.kinds] };
  const value = raw as Record<string, unknown>;
  const kinds = strList(value.kinds, 10).filter(
    (row, i, all): row is SlackReviewRuleKind =>
      (SLACK_REVIEW_RULE_KINDS as readonly string[]).includes(row) && all.indexOf(row) === i,
  );
  return {
    enabled: value.enabled === true,
    minOccurrences: int(value.minOccurrences, d.minOccurrences, 2, 20),
    windowDays: int(value.windowDays, d.windowDays, 7, 180),
    kinds: kinds.length ? kinds : [...d.kinds],
    postInChannel: value.postInChannel !== false,
  };
}

/** `proveFindings`: try to reproduce serious bug findings with a test in a sandbox. */
export interface SlackReviewProve {
  enabled: boolean;
  /** Findings tried per review, most serious first (1–5). Default 3. */
  maxFindings: number;
  /** Also run the existing tests next to the changed files at the PR head. Default true. */
  runExistingTests: boolean;
  /** Seconds per finding, test run included (60–900). Default 300. */
  timeoutSec: number;
  /** Docker image to run in. Empty = the first-party agent image. */
  image: string;
  /**
   * Before the tests, install dependencies from the lockfile in a separate container that has
   * network but runs no package scripts (`npm ci --ignore-scripts`, `go mod download`, `cargo
   * fetch`). Default false: without it, only what the image already has is available.
   */
  installDependencies: boolean;
}

export const SLACK_REVIEW_PROVE_DEFAULT: SlackReviewProve = {
  enabled: false,
  maxFindings: 3,
  runExistingTests: true,
  timeoutSec: 300,
  image: "",
  installDependencies: false,
};

export function parseSlackReviewProve(raw: unknown): SlackReviewProve {
  if (raw === true) return { ...SLACK_REVIEW_PROVE_DEFAULT, enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ...SLACK_REVIEW_PROVE_DEFAULT };
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    maxFindings: int(value.maxFindings, SLACK_REVIEW_PROVE_DEFAULT.maxFindings, 1, 5),
    runExistingTests: value.runExistingTests !== false,
    timeoutSec: int(value.timeoutSec, SLACK_REVIEW_PROVE_DEFAULT.timeoutSec, 60, 900),
    image: str(value.image).trim().slice(0, 200),
    installDependencies: value.installDependencies === true,
  };
}

export const SLACK_REVIEW_ACCURACY_WATCH_CADENCES = ["off", "daily", "weekly"] as const;
export type SlackReviewAccuracyWatchCadence = (typeof SLACK_REVIEW_ACCURACY_WATCH_CADENCES)[number];

/** `accuracyWatch`: benchmark runs on a schedule and on prompt / model changes. */
export interface SlackReviewerAccuracyWatch {
  cadence: SlackReviewAccuracyWatchCadence;
  /** Also run when the prompt, model or provider changes. Default true (with a cadence set). */
  onChange: boolean;
  /** Warn when recall or precision falls by at least this many percentage points (1–50). Default 10. */
  dropPoints: number;
}

export const SLACK_REVIEWER_ACCURACY_WATCH_DEFAULT: SlackReviewerAccuracyWatch = {
  cadence: "off",
  onChange: true,
  dropPoints: 10,
};

export function parseSlackReviewerAccuracyWatch(raw: unknown): SlackReviewerAccuracyWatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...SLACK_REVIEWER_ACCURACY_WATCH_DEFAULT };
  }
  const value = raw as Record<string, unknown>;
  return {
    cadence: oneOf(value.cadence, SLACK_REVIEW_ACCURACY_WATCH_CADENCES, "off"),
    onChange: value.onChange !== false,
    dropPoints: int(value.dropPoints, SLACK_REVIEWER_ACCURACY_WATCH_DEFAULT.dropPoints, 1, 50),
  };
}

/** Settings a benchmark run or a shadow may change without saving them. */
export const SLACK_REVIEWER_OVERRIDE_KEYS = [
  "prompt",
  "providerId",
  "model",
  "minSeverity",
  "maxComments",
  "maxOutputTokens",
  "unlimitedTokens",
  "maxDiffChars",
  "maxFileChars",
  "contextLines",
  "cloneRepo",
  "maxToolRounds",
  "maxCostUsd",
  "verifyFindings",
  "verifyProviderId",
  "verifyModel",
  "repoGuidelines",
  "linkedIssues",
  "suggestions",
  "pathPrompts",
  "splitLargePrs",
  "postPartFindings",
  "partialReviews",
  "learnFromDismissals",
  "specialistPasses",
  "specialistPassesList",
  "specialistWhen",
  "triage",
  "dependencyCheck",
  "secretScan",
  "proveFindings",
  "languageServers",
  "ticketContext",
  "learnFromMisses",
  "productionContext",
  "crossRepoImpact",
  "overlapCheck",
  "flagContext",
  "visualCheck",
  "mergeGate",
  "stackedPrs",
  "releaseNotes",
  "coverage",
] as const satisfies ReadonlyArray<keyof SlackReviewer>;
export type SlackReviewerOverrideKey = (typeof SLACK_REVIEWER_OVERRIDE_KEYS)[number];
export type SlackReviewerOverride = Partial<Pick<SlackReviewer, SlackReviewerOverrideKey>>;

export const SLACK_REVIEW_AUTO_TUNE_MODES = ["off", "suggest", "apply"] as const;
export type SlackReviewAutoTune = (typeof SLACK_REVIEW_AUTO_TUNE_MODES)[number];

/** A configuration reviewed beside the live one, never posted. See `SlackReviewer.shadows`. */
export interface SlackReviewerShadow {
  /** Letters, digits, `-` and `_`; unique within the reviewer. */
  id: string;
  name: string;
  /** The settings that differ from the reviewer's, parsed like saved settings. */
  override: SlackReviewerOverride;
  /** Share of live reviews that get a shadow run, 0–1. Default 1. */
  sampleRate: number;
  /** No shadow run starts once this shadow's estimated spend today (UTC) reaches this. Default 1. */
  maxUsdPerDay: number;
}

/** Shadows per reviewer. */
export const SLACK_REVIEWER_SHADOWS_MAX = 2;
export const SLACK_REVIEWER_SHADOW_USD_DEFAULT = 1;
export const SLACK_REVIEWER_SHADOW_USD_LIMITS = [0.05, 100] as const;

/** Operator instructions for files matching `glob` (the same globs as `ignorePaths`). */
export interface SlackReviewerPathPrompt {
  glob: string;
  /** Sent when the glob matches. May be empty when the row only sets the fields below. */
  prompt: string;
  /** Severity floor for findings on matching files. The lowest floor of the matching rows wins. */
  minSeverity?: SlackReviewSeverity;
  /** Double-check findings (`verifyFindings`) on any review that touches a matching file. */
  verify?: boolean;
  /** Escalate to this provider / model when matched (the first matching row with a model wins). */
  providerId?: string;
  model?: string;
}

/** Settings for the repos matching `repos` (same globs as `SlackReviewer.repos`). */
export interface SlackReviewerRepoOverride {
  repos: string[];
  /** Appended to the reviewer prompt (system prompt), so the cached prefix stays stable per repo. */
  prompt?: string;
  providerId?: string;
  model?: string;
  minSeverity?: SlackReviewSeverity;
  forgeMode?: SlackReviewerForgeMode;
  maxComments?: number;
  verifyFindings?: boolean;
  verifyProviderId?: string;
  verifyModel?: string;
  /** Added to the reviewer's `ignorePaths`. */
  ignorePaths?: string[];
  /** Added after the reviewer's `pathPrompts`. */
  pathPrompts?: SlackReviewerPathPrompt[];
  cloneRepo?: boolean;
  maxCostUsd?: number;
  /** Replaces the reviewer's `mergeGate` for these repos (a required check on some repos only). */
  mergeGate?: SlackReviewMergeGate;
}

/** `modelRoutes` row: every condition set in `when` must hold; an empty `when` always matches. */
export interface SlackReviewerModelRoute {
  /** Shown in the trace ("model route small-diff"). Default `#<n>`. */
  name?: string;
  when: {
    /** Added + deleted lines in reviewable files, at most this. */
    maxDiffLines?: number;
    /** Added + deleted lines in reviewable files, at least this. */
    minDiffLines?: number;
    /** A changed, not ignored, file matches one of these globs. */
    paths?: string[];
  };
  providerId?: string;
  model: string;
}

/** `requestModels` entry: what "with <alias>" in a Slack request runs on. */
export interface SlackReviewerRequestModel {
  providerId?: string;
  model: string;
}

/** Default `skipLabels`. */
export const DEFAULT_SLACK_REVIEWER_SKIP_LABELS: readonly string[] = ["no-review", "skip-review"];
/** Path prompts per reviewer. */
export const SLACK_REVIEWER_PATH_PROMPTS_MAX = 20;
/** Characters per path prompt. */
export const SLACK_REVIEWER_PATH_PROMPT_MAX = 2_000;
/** Repo override rows per reviewer. */
export const SLACK_REVIEWER_REPO_OVERRIDES_MAX = 20;
/** Model route rows per reviewer. */
export const SLACK_REVIEWER_MODEL_ROUTES_MAX = 20;
/** Request model aliases per reviewer. */
export const SLACK_REVIEWER_REQUEST_MODELS_MAX = 20;
/** Default and bounds of `guidelineBudgetChars`. */
export const SLACK_REVIEW_GUIDELINE_BUDGET_DEFAULT = 12_000;
export const SLACK_REVIEW_GUIDELINE_BUDGET_LIMITS = [2_000, 60_000] as const;

export const DEFAULT_SLACK_REVIEWER_STATUS: SlackReviewerStatusTemplates = {
  started:
    ":eyes: Looking at {pr} now. Model: `{model}` ({provider}). Reviewing {files} at ~{tokens} tokens of diff{checkout}.{options}{config}",
  commented:
    ":memo: Left {comments} on {pr}. {progress}{summary}{risk}{reviewers}{overlaps}{findings}\n_{usage}_",
  approved:
    ":white_check_mark: Looks good, approved {pr}. {progress}{summary}{risk}{reviewers}{overlaps}{findings}\n_{usage}_",
  changesRequested:
    ":x: Requested changes on {pr}: {comments}. {progress}{summary}{risk}{reviewers}{overlaps}{findings}\n_{usage}_",
  clean:
    ":white_check_mark: Looks good, no issues found in {pr}. {progress}{summary}{risk}{reviewers}{overlaps}\n_{usage}_",
  failed: ":warning: Couldn't review {pr}: {reason}",
  skipped: ":fast_forward: Skipped {pr}: {reason}",
  queued: ":hourglass_flowing_sand: Queued {pr} behind {ahead}. It starts when those finish.",
  dismissed: ":ok_hand: Dismissed {dismissed} on {pr}. Later reviews won't raise it again.",
  partDone: ":jigsaw: {pr} part {part} done: {files}, {comments}. {summary}{findings}",
};

export const SLACK_REVIEWER_DEFAULTS = {
  maxDiffChars: 48_000,
  maxFileChars: 8_000,
  contextLines: 2,
  maxComments: 8,
  maxOutputTokens: 2_048,
  maxToolRounds: 12,
  maxWatchedThreads: 25,
  maxConcurrentReviews: 1,
  verifyToolRounds: 3,
  historyDepth: 200,
  answerToolRounds: 4,
} as const;

/** [min, max] for each numeric field. Settings clamps with the same bounds the server does. */
export const SLACK_REVIEWER_LIMITS = {
  maxDiffChars: [2_000, 400_000],
  maxFileChars: [500, 100_000],
  contextLines: [0, 10],
  maxComments: [0, 50],
  maxOutputTokens: [256, 32_000],
  maxToolRounds: [1, 40],
  maxWatchedThreads: [5, 200],
  maxConcurrentReviews: [1, 4],
  verifyToolRounds: [0, 10],
  historyDepth: [10, 1_000],
  answerToolRounds: [0, 10],
} as const satisfies Record<keyof typeof SLACK_REVIEWER_DEFAULTS, readonly [number, number]>;

export type SlackReviewerNumberField = keyof typeof SLACK_REVIEWER_LIMITS;

export function clampSlackReviewerNumber(field: SlackReviewerNumberField, value: unknown): number {
  const [min, max] = SLACK_REVIEWER_LIMITS[field];
  return int(value, SLACK_REVIEWER_DEFAULTS[field], min, max);
}

/**
 * Max characters in a reviewer's custom review prompt (about 25k tokens). CLI agents take the whole
 * prompt on the command line, so a long prompt leaves them less room for the diff (see
 * cliPromptCharLimit); Settings warns when it leaves too little.
 */
export const SLACK_REVIEWER_PROMPT_MAX = 100_000;

/** Per-review spend cap in USD: 0 (none) to 100, in cents. */
export const SLACK_REVIEWER_MAX_COST_USD = 100;

export function clampSlackReviewerCost(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/^\$/, ""));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(SLACK_REVIEWER_MAX_COST_USD, Math.round(n * 100) / 100);
}

const SLACK_USER_ID = /^[UW][A-Z0-9]{2,}$/;
const FORGE_LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MAX_AUTHOR_MAPPINGS = 300;

/** `{login: slackId}` from config: logins lower-cased, values must look like Slack user ids. */
export function parseSlackAuthorMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [login, id] of Object.entries(raw as Record<string, unknown>)) {
    const key = login.trim().replace(/^@/, "").toLowerCase();
    const value = slackUserIdFrom(id);
    if (!FORGE_LOGIN.test(key) || !value) continue;
    out[key] = value;
    if (Object.keys(out).length >= MAX_AUTHOR_MAPPINGS) break;
  }
  return out;
}

/** `authorPersonas` from config: logins lower-cased, unknown personas dropped, `none` kept. */
export function parseSlackAuthorPersonas(raw: unknown): Record<string, SlackReviewPersona> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, SlackReviewPersona> = {};
  for (const [login, value] of Object.entries(raw as Record<string, unknown>)) {
    const key = login.trim().replace(/^@/, "").toLowerCase();
    const persona = SLACK_REVIEW_PERSONAS.find((row) => row === value);
    if (!FORGE_LOGIN.test(key) || !persona) continue;
    out[key] = persona;
    if (Object.keys(out).length >= MAX_AUTHOR_MAPPINGS) break;
  }
  return out;
}

function slackUserIdFrom(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value
    .trim()
    .replace(/^<@/, "")
    .replace(/(\|[^>]*)?>$/, "")
    .toUpperCase();
  return SLACK_USER_ID.test(id) ? id : undefined;
}

/**
 * Settings text → author map. One mapping per line: `alice = U0123ABCD`, `alice: <@U0123ABCD>` or
 * `alice U0123ABCD`. Lines that don't parse are dropped.
 */
export function parseSlackAuthorMapText(text: string): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const line of text.split(/[\n,]/)) {
    const match = /^\s*@?([^\s=:]+)\s*[=:]?\s*(\S+)\s*$/.exec(line);
    if (match) rows[match[1]!] = match[2]!;
  }
  return parseSlackAuthorMap(rows);
}

export function formatSlackAuthorMapText(map: Record<string, string>): string {
  return Object.entries(map)
    .map(([login, id]) => `${login} = ${id}`)
    .join("\n");
}

/** `<@U…> ` for the PR author when the reviewer mentions authors and knows their Slack id. */
export function slackReviewAuthorMention(
  reviewer: Pick<SlackReviewer, "mentionAuthor" | "authorSlackIds">,
  author: string | undefined,
): string {
  if (!reviewer.mentionAuthor || !author) return "";
  const id = reviewer.authorSlackIds[author.trim().replace(/^@/, "").toLowerCase()];
  return id ? `<@${id}> ` : "";
}

/** Whether a reviewer needs its review threads polled at all. */
export function slackReviewerWatchesThreads(
  reviewer: Pick<SlackReviewer, "rereviewOnThreadReply" | "dismissInThread" | "answerQuestions"> &
    Partial<Pick<SlackReviewer, "reactions" | "reactionMap">>,
): boolean {
  return (
    reviewer.rereviewOnThreadReply ||
    reviewer.dismissInThread ||
    reviewer.answerQuestions ||
    Boolean(reviewer.reactions && reviewer.reactionMap?.rereviewOnAddressed)
  );
}

/**
 * Diff limits for one review. API models take the reviewer's budget (or none with
 * `unlimitedTokens`). CLI agents get the prompt on the command line, so the diff is also capped
 * to fit `cliPromptLimit` after `reservedChars` (system prompt, description, headers).
 */
export function slackReviewDiffBudget(
  reviewer: Pick<
    SlackReviewer,
    "ignorePaths" | "maxDiffChars" | "maxFileChars" | "contextLines" | "unlimitedTokens"
  >,
  cli?: { promptLimit: number; reservedChars: number },
): Pick<
  SlackReviewer,
  "ignorePaths" | "maxDiffChars" | "maxFileChars" | "contextLines" | "unlimitedTokens"
> {
  if (!cli) return reviewer;
  const ceiling = Math.max(1_000, cli.promptLimit - cli.reservedChars);
  const diff = reviewer.unlimitedTokens ? ceiling : Math.min(reviewer.maxDiffChars, ceiling);
  const file = reviewer.unlimitedTokens ? ceiling : Math.min(reviewer.maxFileChars, ceiling);
  return { ...reviewer, unlimitedTokens: false, maxDiffChars: diff, maxFileChars: file };
}

/** Completion cap for a review: the configured one, or the ceiling when limits are off. */
export function slackReviewOutputTokens(
  reviewer: Pick<SlackReviewer, "maxOutputTokens" | "unlimitedTokens">,
): number {
  return reviewer.unlimitedTokens
    ? SLACK_REVIEWER_LIMITS.maxOutputTokens[1]
    : reviewer.maxOutputTokens;
}

/** PR links per Slack message. More than this is a release list, not a review request. */
export const SLACK_REVIEWER_MAX_LINKS_PER_MESSAGE = 3;
export const MAX_SLACK_REVIEWERS = 10;

/** Never worth model tokens: lockfiles, build output, vendored code, binaries, snapshots, maps. */
export const DEFAULT_REVIEW_IGNORE_GLOBS: readonly string[] = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "Cargo.lock",
  "go.sum",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "Gemfile.lock",
  "composer.lock",
  "*.min.js",
  "*.min.css",
  "*.map",
  "*.snap",
  "*.pb.go",
  "*_pb2.py",
  "*.generated.*",
  "**/dist/**",
  "**/build/**",
  "**/vendor/**",
  "**/node_modules/**",
  "**/__snapshots__/**",
  "*.png",
  "*.jpg",
  "*.jpeg",
  "*.gif",
  "*.webp",
  "*.ico",
  "*.pdf",
  "*.zip",
  "*.gz",
  "*.woff",
  "*.woff2",
  "*.ttf",
  "*.otf",
  "*.mp4",
  "*.mov",
  "*.wasm",
];

export function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function int(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function strList(value: unknown, max = 50): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row): row is string => typeof row === "string")
    .map((row) => row.trim())
    .filter(Boolean)
    .slice(0, max);
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function parseStatus(raw: unknown): SlackReviewerStatusTemplates {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_SLACK_REVIEWER_STATUS };
  for (const key of Object.keys(out) as Array<keyof SlackReviewerStatusTemplates>) {
    const text = str(value[key]).trim();
    // A saved copy of the default from before `{overlaps}` existed gets the current default.
    if (text && text !== out[key].replace("{overlaps}", "")) out[key] = text.slice(0, 1_000);
  }
  return out;
}

export function parseSlackReviewer(raw: unknown, index = 0): SlackReviewer | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  // An empty channel is a draft from Settings: kept so autosave does not drop it, never polled.
  const channelId = str(value.channelId).trim();
  const id = str(value.id).trim() || `reviewer-${index + 1}`;
  const providerId = str(value.providerId).trim();
  const model = str(value.model).trim();
  const verifyProviderId = str(value.verifyProviderId).trim();
  const verifyModel = str(value.verifyModel).trim();
  const pausedUntil = parseSlackReviewerPausedUntil(value.pausedUntil);
  const hostedElsewhere = parseSlackReviewerHostedElsewhere(value.hostedElsewhere);
  return {
    id,
    name: str(value.name).trim() || `PR reviewer ${index + 1}`,
    enabled: value.enabled !== false,
    channelId,
    prompt: str(value.prompt).slice(0, SLACK_REVIEWER_PROMPT_MAX),
    persona: oneOf(value.persona, SLACK_REVIEW_PERSONAS, "none"),
    authorPersonas: parseSlackAuthorPersonas(value.authorPersonas),
    ...(providerId ? { providerId } : {}),
    ...(model ? { model } : {}),
    postAs: value.postAs === "user" ? "user" : "bot",
    includeLocusVersion: value.includeLocusVersion === true,
    forgeMode: oneOf(value.forgeMode, SLACK_REVIEWER_FORGE_MODES, "comment"),
    minSeverity: oneOf(value.minSeverity, SLACK_REVIEW_SEVERITIES, "minor"),
    minConfidence: oneOf(value.minConfidence, SLACK_REVIEW_CONFIDENCES, "low"),
    skipCategories: parseSlackReviewCategories(value.skipCategories),
    repos: strList(value.repos),
    ignorePaths: strList(value.ignorePaths, 100),
    skipLabels: Array.isArray(value.skipLabels)
      ? strList(value.skipLabels)
      : [...DEFAULT_SLACK_REVIEWER_SKIP_LABELS],
    baseBranches: strList(value.baseBranches),
    allowedRequesters: parseSlackRequesters(value.allowedRequesters),
    excludedUsers: parseSlackRequesters(value.excludedUsers),
    pathPrompts: parseSlackPathPrompts(value.pathPrompts),
    maxDiffChars: clampSlackReviewerNumber("maxDiffChars", value.maxDiffChars),
    maxFileChars: clampSlackReviewerNumber("maxFileChars", value.maxFileChars),
    contextLines: clampSlackReviewerNumber("contextLines", value.contextLines),
    maxComments: clampSlackReviewerNumber("maxComments", value.maxComments),
    maxOutputTokens: clampSlackReviewerNumber("maxOutputTokens", value.maxOutputTokens),
    unlimitedTokens: value.unlimitedTokens === true,
    skipDrafts: value.skipDrafts !== false,
    rereviewOnNewCommits: value.rereviewOnNewCommits !== false,
    rereviewOnThreadReply: value.rereviewOnThreadReply !== false,
    reactions: value.reactions === true,
    reactionMap: parseSlackReviewReactionMap(value.reactionMap),
    cloneRepo: value.cloneRepo !== false,
    maxToolRounds: clampSlackReviewerNumber("maxToolRounds", value.maxToolRounds),
    historyTools: value.historyTools !== false,
    historyDepth: clampSlackReviewerNumber("historyDepth", value.historyDepth),
    analyzers: parseSlackReviewAnalyzers(value.analyzers),
    repoGuidelines: value.repoGuidelines !== false,
    incrementalRereview: value.incrementalRereview !== false,
    ciContext: value.ciContext !== false,
    holdApprovalOnFailingCi: value.holdApprovalOnFailingCi !== false,
    linkedIssues: value.linkedIssues !== false,
    suggestions: value.suggestions !== false,
    dismissInThread: value.dismissInThread !== false,
    answerQuestions: value.answerQuestions === true,
    interactiveButtons: value.interactiveButtons !== false,
    fixInThread: value.fixInThread !== false,
    answerToolRounds: clampSlackReviewerNumber("answerToolRounds", value.answerToolRounds),
    mentionAuthor: value.mentionAuthor !== false,
    authorSlackIds: parseSlackAuthorMap(value.authorSlackIds),
    maxCostUsd: clampSlackReviewerCost(value.maxCostUsd),
    maxWatchedThreads: clampSlackReviewerNumber("maxWatchedThreads", value.maxWatchedThreads),
    prDiscussion: value.prDiscussion !== false,
    ciLogs: value.ciLogs !== false,
    ciFailures: parseSlackReviewCiFailures(value.ciFailures),
    resolveFixedThreads: value.resolveFixedThreads !== false,
    dismissOnPr: value.dismissOnPr !== false,
    learnFromDismissals: value.learnFromDismissals !== false,
    learnFromFixes: value.learnFromFixes !== false,
    splitLargePrs: value.splitLargePrs === true,
    postPartFindings: value.postPartFindings === true,
    partialReviews: value.partialReviews === true,
    ...(Array.isArray(value.hiddenTips) &&
    value.hiddenTips.some((row) => typeof row === "string" && row.trim())
      ? {
          hiddenTips: [
            ...new Set(
              value.hiddenTips
                .filter((row): row is string => typeof row === "string")
                .map((row) => row.trim())
                .filter(Boolean),
            ),
          ].slice(0, 20),
        }
      : {}),
    codeScanning: value.codeScanning === true,
    autoReview: value.autoReview === true,
    reviewOnPrComment: value.reviewOnPrComment === true,
    reviewOnMention: value.reviewOnMention !== false,
    maxConcurrentReviews: clampSlackReviewerNumber(
      "maxConcurrentReviews",
      value.maxConcurrentReviews,
    ),
    verifyFindings: value.verifyFindings !== false,
    adaptiveReview: value.adaptiveReview === true,
    shadowRouting: value.shadowRouting === true,
    livingSummary: value.livingSummary === true,
    ...(verifyProviderId ? { verifyProviderId } : {}),
    ...(verifyModel ? { verifyModel } : {}),
    verifyScope: oneOf(value.verifyScope, SLACK_REVIEW_VERIFY_SCOPES, "uncertain"),
    verifyToolRounds: clampSlackReviewerNumber("verifyToolRounds", value.verifyToolRounds),
    repoOverrides: parseSlackRepoOverrides(value.repoOverrides),
    linkedRepoPrompt: value.linkedRepoPrompt !== false,
    repoConfig: value.repoConfig !== false,
    guidelineFiles: Array.isArray(value.guidelineFiles)
      ? parseSlackGuidelineFiles(value.guidelineFiles)
      : [...SLACK_REVIEW_GUIDELINE_PATHS],
    guidelineBudgetChars: int(
      value.guidelineBudgetChars,
      SLACK_REVIEW_GUIDELINE_BUDGET_DEFAULT,
      ...SLACK_REVIEW_GUIDELINE_BUDGET_LIMITS,
    ),
    modelRoutes: parseSlackModelRoutes(value.modelRoutes),
    requestModels: parseSlackRequestModels(value.requestModels),
    specialistPasses: value.specialistPasses === true,
    specialistPassesList: parseSlackSpecialistPasses(value.specialistPassesList),
    specialistWhen: parseSlackSpecialistWhen(value.specialistWhen),
    triage: value.triage !== false,
    triageDetail: value.triageDetail === true,
    suggestReviewers: oneOf(value.suggestReviewers, SLACK_SUGGEST_REVIEWERS_MODES, "names"),
    digest: parseSlackReviewerDigest(value.digest),
    staleNudge: parseSlackReviewerStaleNudge(value.staleNudge),
    impactReport: parseSlackReviewerImpactReport(value.impactReport),
    status: parseStatus(value.status),
    shadows: parseSlackReviewerShadows(value.shadows),
    autoTune: oneOf(value.autoTune, SLACK_REVIEW_AUTO_TUNE_MODES, "off"),
    dependencyCheck: value.dependencyCheck !== false,
    dependencyAdvisories: value.dependencyAdvisories !== false,
    dependencyLicenses: parseSlackReviewDependencyLicenses(value.dependencyLicenses),
    secretScan: value.secretScan !== false,
    proveFindings: parseSlackReviewProve(value.proveFindings),
    languageServers: value.languageServers === true,
    ticketContext: value.ticketContext !== false,
    learnFromMisses: value.learnFromMisses !== false,
    accuracyWatch: parseSlackReviewerAccuracyWatch(value.accuracyWatch),
    productionContext: parseSlackReviewProductionContext(value.productionContext),
    crossRepoImpact: parseSlackReviewCrossRepoImpact(value.crossRepoImpact),
    docsDrift: parseSlackReviewDocsDrift(value.docsDrift),
    coverage: parseSlackReviewCoverage(value.coverage),
    fixLoop: parseSlackReviewFixLoop(value.fixLoop),
    outcomeWatch: parseSlackReviewOutcomeWatch(value.outcomeWatch),
    mergeGate: parseSlackReviewMergeGate(value.mergeGate),
    overlapCheck: parseSlackReviewOverlapCheck(value.overlapCheck),
    flagContext: parseSlackReviewFlagContext(value.flagContext),
    visualCheck: parseSlackReviewVisualCheck(value.visualCheck),
    ruleSuggestions: parseSlackReviewRuleSuggestions(value.ruleSuggestions),
    stackedPrs: value.stackedPrs !== false,
    releaseNotes: value.releaseNotes === true,
    ...(hostedElsewhere ? { hostedElsewhere } : {}),
    slackCommands: parseSlackReviewerCommandMode(value.slackCommands),
    ...(pausedUntil ? { pausedUntil } : {}),
  };
}

const OVERRIDE_EMPTY_MEANS_DEFAULT = new Set<string>([
  "providerId",
  "model",
  "verifyProviderId",
  "verifyModel",
]);

/**
 * Keep only the settings an override may change, clamped and defaulted the way a saved value
 * would be. An empty `providerId` / `model` / `verifyProviderId` / `verifyModel` is kept: it means
 * "the default". Undefined when nothing is left.
 */
export function parseSlackReviewerOverride(raw: unknown): SlackReviewerOverride | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const given: Record<string, unknown> = {};
  for (const key of SLACK_REVIEWER_OVERRIDE_KEYS) {
    if (value[key] !== undefined && value[key] !== null) given[key] = value[key];
  }
  if (!Object.keys(given).length) return undefined;
  const parsed = parseSlackReviewer({ ...given, id: "override", channelId: "" }) as unknown as
    Record<string, unknown> | undefined;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(given)) {
    if (OVERRIDE_EMPTY_MEANS_DEFAULT.has(key)) {
      const text = str(given[key]).trim().slice(0, 200);
      out[key] = text;
      continue;
    }
    if (parsed && parsed[key] !== undefined) out[key] = parsed[key];
  }
  return Object.keys(out).length ? (out as SlackReviewerOverride) : undefined;
}

const SHADOW_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** `shadows` rows, at most `SLACK_REVIEWER_SHADOWS_MAX`, with unique ids. */
export function parseSlackReviewerShadows(raw: unknown): SlackReviewerShadow[] {
  if (!Array.isArray(raw)) return [];
  const out: SlackReviewerShadow[] = [];
  for (const row of raw) {
    if (out.length >= SLACK_REVIEWER_SHADOWS_MAX) break;
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    const given = str(value.id).trim();
    let id = SHADOW_ID.test(given) ? given : `shadow-${out.length + 1}`;
    for (let n = 1; out.some((item) => item.id === id); n++) id = `shadow-${out.length + n}`;
    const rate = typeof value.sampleRate === "number" ? value.sampleRate : Number(value.sampleRate);
    const usd =
      typeof value.maxUsdPerDay === "number" ? value.maxUsdPerDay : Number(value.maxUsdPerDay);
    out.push({
      id,
      name: str(value.name).trim().replace(/\s+/g, " ").slice(0, 80) || `Shadow ${out.length + 1}`,
      override: parseSlackReviewerOverride(value.override) ?? {},
      sampleRate:
        value.sampleRate === undefined || value.sampleRate === null || !Number.isFinite(rate)
          ? 1
          : Math.min(1, Math.max(0, Math.round(rate * 100) / 100)),
      maxUsdPerDay:
        value.maxUsdPerDay === undefined || value.maxUsdPerDay === null || !Number.isFinite(usd)
          ? SLACK_REVIEWER_SHADOW_USD_DEFAULT
          : Math.min(
              SLACK_REVIEWER_SHADOW_USD_LIMITS[1],
              Math.max(SLACK_REVIEWER_SHADOW_USD_LIMITS[0], Math.round(usd * 100) / 100),
            ),
    });
  }
  return out;
}

/** A known finding category (any case, surrounding space ignored), or undefined. */
export function slackReviewCategory(value: unknown): SlackReviewCategory | undefined {
  const name = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (SLACK_REVIEW_CATEGORIES as readonly string[]).includes(name)
    ? (name as SlackReviewCategory)
    : undefined;
}

/** Known finding categories (any case), once each, in the order given. */
export function parseSlackReviewCategories(raw: unknown): SlackReviewCategory[] {
  const out: SlackReviewCategory[] = [];
  for (const row of strList(raw)) {
    const category = slackReviewCategory(row);
    if (category && !out.includes(category)) out.push(category);
  }
  return out;
}

/** Repo-relative file paths (no `..`, no leading `/`), once each, at most 12. */
export function parseSlackGuidelineFiles(raw: unknown): string[] {
  const out: string[] = [];
  for (const row of strList(raw, 50)) {
    const path = row.replace(/^\.\//, "").replace(/\\/g, "/");
    if (!path || path.startsWith("/") || path.split("/").includes("..")) continue;
    if (path.length > 200 || out.includes(path)) continue;
    out.push(path);
    if (out.length >= 12) break;
  }
  return out;
}

/** `repoOverrides` rows with at least one repo glob, at most `SLACK_REVIEWER_REPO_OVERRIDES_MAX`. */
export function parseSlackRepoOverrides(raw: unknown): SlackReviewerRepoOverride[] {
  if (!Array.isArray(raw)) return [];
  const out: SlackReviewerRepoOverride[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    const repos = strList(value.repos);
    if (!repos.length) continue;
    const text = (key: string, max = 200) => str(value[key]).trim().slice(0, max);
    const prompt = str(value.prompt).trim().slice(0, SLACK_REVIEWER_PROMPT_MAX);
    const providerId = text("providerId");
    const model = text("model");
    const verifyProviderId = text("verifyProviderId");
    const verifyModel = text("verifyModel");
    const ignorePaths = strList(value.ignorePaths, 100);
    const pathPrompts = parseSlackPathPrompts(value.pathPrompts);
    out.push({
      repos,
      ...(prompt ? { prompt } : {}),
      ...(providerId ? { providerId } : {}),
      ...(model ? { model } : {}),
      ...((SLACK_REVIEW_SEVERITIES as readonly unknown[]).includes(value.minSeverity)
        ? { minSeverity: value.minSeverity as SlackReviewSeverity }
        : {}),
      ...((SLACK_REVIEWER_FORGE_MODES as readonly unknown[]).includes(value.forgeMode)
        ? { forgeMode: value.forgeMode as SlackReviewerForgeMode }
        : {}),
      ...(value.maxComments !== undefined && value.maxComments !== null && value.maxComments !== ""
        ? { maxComments: clampSlackReviewerNumber("maxComments", value.maxComments) }
        : {}),
      ...(typeof value.verifyFindings === "boolean"
        ? { verifyFindings: value.verifyFindings }
        : {}),
      ...(verifyProviderId ? { verifyProviderId } : {}),
      ...(verifyModel ? { verifyModel } : {}),
      ...(ignorePaths.length ? { ignorePaths } : {}),
      ...(pathPrompts.length ? { pathPrompts } : {}),
      ...(typeof value.cloneRepo === "boolean" ? { cloneRepo: value.cloneRepo } : {}),
      ...(value.maxCostUsd !== undefined && value.maxCostUsd !== null && value.maxCostUsd !== ""
        ? { maxCostUsd: clampSlackReviewerCost(value.maxCostUsd) }
        : {}),
      ...(value.mergeGate !== undefined && value.mergeGate !== null
        ? { mergeGate: parseSlackReviewMergeGate(value.mergeGate) }
        : {}),
    });
    if (out.length >= SLACK_REVIEWER_REPO_OVERRIDES_MAX) break;
  }
  return out;
}

function lineCount(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.min(1_000_000, Math.round(n)) : undefined;
}

/** `modelRoutes` rows that name a model, at most `SLACK_REVIEWER_MODEL_ROUTES_MAX`. */
export function parseSlackModelRoutes(raw: unknown): SlackReviewerModelRoute[] {
  if (!Array.isArray(raw)) return [];
  const out: SlackReviewerModelRoute[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    const model = str(value.model).trim().slice(0, 200);
    if (!model) continue;
    const when =
      value.when && typeof value.when === "object" ? (value.when as Record<string, unknown>) : {};
    const maxDiffLines = lineCount(when.maxDiffLines);
    const minDiffLines = lineCount(when.minDiffLines);
    const paths = strList(when.paths, 20);
    const name = str(value.name).trim().slice(0, 60);
    const providerId = str(value.providerId).trim().slice(0, 200);
    out.push({
      ...(name ? { name } : {}),
      when: {
        ...(maxDiffLines !== undefined ? { maxDiffLines } : {}),
        ...(minDiffLines !== undefined ? { minDiffLines } : {}),
        ...(paths.length ? { paths } : {}),
      },
      ...(providerId ? { providerId } : {}),
      model,
    });
    if (out.length >= SLACK_REVIEWER_MODEL_ROUTES_MAX) break;
  }
  return out;
}

/** `{ alias: { providerId?, model } }`: aliases lower case, `[a-z0-9._-]`, at most 20. */
export function parseSlackRequestModels(raw: unknown): Record<string, SlackReviewerRequestModel> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, SlackReviewerRequestModel> = {};
  for (const [key, row] of Object.entries(raw as Record<string, unknown>)) {
    const alias = key.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(alias)) continue;
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    const model = str(value.model).trim().slice(0, 200);
    if (!model) continue;
    const providerId = str(value.providerId).trim().slice(0, 200);
    out[alias] = { ...(providerId ? { providerId } : {}), model };
    if (Object.keys(out).length >= SLACK_REVIEWER_REQUEST_MODELS_MAX) break;
  }
  return out;
}

/** Slack member ids (`U…` / `W…`, or `<@U…>`), upper case, once each. */
export function parseSlackRequesters(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const row of raw) {
    const id = slackUserIdFrom(row);
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= MAX_AUTHOR_MAPPINGS) break;
  }
  return out;
}

/**
 * `{ glob, prompt, minSeverity?, verify?, providerId?, model? }` rows with a glob and a prompt or
 * one of the other fields, trimmed, at most `SLACK_REVIEWER_PATH_PROMPTS_MAX`.
 */
export function parseSlackPathPrompts(raw: unknown): SlackReviewerPathPrompt[] {
  if (!Array.isArray(raw)) return [];
  const out: SlackReviewerPathPrompt[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    const glob = str(value.glob).trim().slice(0, 200);
    const prompt = str(value.prompt).trim().slice(0, SLACK_REVIEWER_PATH_PROMPT_MAX);
    const minSeverity = (SLACK_REVIEW_SEVERITIES as readonly unknown[]).includes(value.minSeverity)
      ? (value.minSeverity as SlackReviewSeverity)
      : undefined;
    const verify = value.verify === true;
    const providerId = str(value.providerId).trim().slice(0, 200);
    const model = str(value.model).trim().slice(0, 200);
    if (!glob || !(prompt || minSeverity || verify || model)) continue;
    out.push({
      glob,
      prompt,
      ...(minSeverity ? { minSeverity } : {}),
      ...(verify ? { verify } : {}),
      ...(model && providerId ? { providerId } : {}),
      ...(model ? { model } : {}),
    });
    if (out.length >= SLACK_REVIEWER_PATH_PROMPTS_MAX) break;
  }
  return out;
}

/**
 * A new reviewer as Settings adds it: defaults, no channel yet, the weekly impact post on, and
 * `preset` applied (`low-noise` unless another is picked), so a new reviewer starts quiet.
 * Saved reviewers keep the plain parse defaults.
 */
export function newSlackReviewer(
  id: string,
  index = 0,
  preset: SlackReviewerPreset = "low-noise",
): SlackReviewer {
  const blank = parseSlackReviewer(
    {
      id,
      channelId: "",
      impactReport: { enabled: true, trends: true },
      slackCommands: SLACK_REVIEWER_COMMAND_MODE_NEW_DEFAULT,
    },
    index,
  )!;
  return applySlackReviewerPreset(blank, preset);
}

/** Reviewers the service polls: enabled, pointed at a channel, and not moved to another machine. */
export function activeSlackReviewers(reviewers: SlackReviewer[] | undefined): SlackReviewer[] {
  return (reviewers ?? []).filter(
    (row) => row.enabled && row.channelId.trim() && !row.hostedElsewhere,
  );
}

export function parseSlackReviewers(raw: unknown): SlackReviewer[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SlackReviewer[] = [];
  raw.forEach((row, index) => {
    const parsed = parseSlackReviewer(row, index);
    if (!parsed || seen.has(parsed.id) || out.length >= MAX_SLACK_REVIEWERS) return;
    seen.add(parsed.id);
    out.push(parsed);
  });
  return out;
}

/** Repo files that hold reviewing rules, in the order they are sent. */
export const SLACK_REVIEW_GUIDELINE_PATHS: readonly string[] = [
  "AGENTS.md",
  "CLAUDE.md",
  "REVIEW.md",
  ".github/copilot-instructions.md",
  "CONTRIBUTING.md",
  ".github/CONTRIBUTING.md",
];
