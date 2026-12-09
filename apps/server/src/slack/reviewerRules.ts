/**
 * Rule suggestions (`ruleSuggestions`): turn findings that keep being confirmed on different PRs of
 * a repo into a rule that catches them without a review.
 *
 * - **Evidence.** A finding a follow-up review found fixed is noted when it happens
 *   (`noteResolvedRuleEvidence`, from `reviewRun.ts`). At each run the findings people voted 👍
 *   (and nobody 👎 or dismissed) on reviewed PRs, and the remembered fixes (`learnFromFixes`), are
 *   added too. Kept per reviewer, bounded (`mergeSlackRuleEvidence`).
 * - **Clustering** is deterministic and runs at most once a day per reviewer, after a live review
 *   like auto-tune, or from Settings (`force`). A cluster on `minOccurrences` PRs that wasn't
 *   proposed before gets one small model call that drafts a REVIEW.md bullet, a Semgrep rule or an
 *   ESLint `no-restricted-syntax` entry, validated in `@locus/shared` (`parseSlackRuleDraft`).
 * - **Presenting.** With `postInChannel` the draft is posted in the reviewer's channel. `@Locus
 *   add rule r3` (or `@Locus add it` in that post's thread), or **Add** in Settings, opens a PR
 *   adding it through the same forge path as the REVIEW.md proposal (`openRepoFilePull`).
 *   `@Locus dismiss rule r3` or **Dismiss** drops it. Nothing is committed without that.
 */
import { randomUUID } from "node:crypto";
import {
  addSlackRuleSuggestion,
  buildSlackRuleDraftMessage,
  buildSlackRuleSection,
  clusterSlackRuleEvidence,
  formatSlackRuleSuggestionPost,
  mergeSlackRuleEvidence,
  nextSlackRuleId,
  parseSlackRuleCommand,
  parseSlackRuleDraft,
  slackRepoNotesKey,
  slackReviewerRequesterAllowed,
  slackReviewPullLabel,
  slackRuleBranch,
  slackRuleEvidenceFrom,
  slackRulePullBody,
  slackRulePullTitle,
  slackRuleRunDue,
  slackRuleSuggestionFrom,
  SLACK_RULE_DRAFT_MAX_TOKENS,
  SLACK_RULE_DRAFTS_PER_RUN,
  SLACK_RULE_REVIEW_PATH,
  SLACK_RULE_SYSTEM,
  type ParsedPullUrl,
  type SlackMessage,
  type SlackPriorFinding,
  type SlackReviewer,
  type SlackRuleCluster,
  type SlackRuleDraft,
  type SlackRuleEvidence,
  type SlackRuleSuggestion,
  type SlackRuleSuggestionState,
  type SlackRuleSuggestionsResponse,
  type TokenUsage,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import type { ReviewerState } from "./reviewerState.js";
import { addUsage, errorText, pickReviewProvider, reviewerMentionIds } from "./reviewerHelpers.js";
import { openRepoFilePull } from "./reviewerRepoNotes.js";
import { REVIEW_TIMEOUT_MS, CLI_REVIEW_TIMEOUT_MS } from "./reviewModel.js";
import { SlackTuneError } from "./reviewerAutoTune.js";

/**
 * Note findings a follow-up review found fixed as rule evidence. Called where `result.resolved` is
 * recorded; does nothing unless `ruleSuggestions` is on. Changes `rs`; the caller saves.
 */
export function noteResolvedRuleEvidence(
  rs: ReviewerState,
  reviewer: Pick<SlackReviewer, "ruleSuggestions">,
  pr: Pick<ParsedPullUrl, "host" | "owner" | "repo" | "number">,
  resolved: SlackPriorFinding[],
  at: string,
  now: number,
): void {
  if (!reviewer.ruleSuggestions?.enabled || !resolved.length) return;
  const state = (rs.ruleSuggestions ??= {});
  state.evidence = mergeSlackRuleEvidence(
    state.evidence,
    slackRuleEvidenceFrom(resolved, {
      repo: slackRepoNotesKey(pr),
      pr: slackReviewPullLabel(pr),
      how: "fixed",
      at,
    }),
    now,
  );
}

/**
 * Findings people voted 👍 on (and nobody 👎) in the reviewer's reviewed PRs, not dismissed, plus
 * the remembered fixes per repo.
 */
export function confirmedRuleEvidence(rs: ReviewerState): SlackRuleEvidence[] {
  const out: SlackRuleEvidence[] = [];
  for (const [key, entry] of Object.entries(rs.reviewed ?? {})) {
    const findings = entry.findings ?? [];
    const feedback = entry.feedback;
    if (!findings.length || !feedback || feedback.sha !== (entry.findingsSha ?? entry.sha)) {
      continue;
    }
    const tally = new Map<number, { up: number; down: number }>();
    for (const [voteKey, vote] of Object.entries(feedback.votes)) {
      const id = Number(voteKey.split(":")[0]);
      if (!Number.isInteger(id)) continue;
      const row = tally.get(id) ?? { up: 0, down: 0 };
      row[vote]++;
      tally.set(id, row);
    }
    const hash = key.indexOf("#");
    const repo = hash > 0 ? key.slice(0, hash) : "";
    const slash = key.indexOf("/");
    if (!repo || slash < 0) continue;
    const pr = key.slice(slash + 1);
    const upvoted = [...tally]
      .filter(([, row]) => row.up > 0 && row.down === 0)
      .map(([id]) => findings[id - 1])
      .filter((row): row is SlackPriorFinding => Boolean(row))
      .filter(
        (row) =>
          !(entry.dismissed ?? []).some((gone) => gone.path === row.path && gone.body === row.body),
      );
    out.push(...slackRuleEvidenceFrom(upvoted, { repo, pr, how: "upvoted", at: entry.at }));
  }
  for (const [repo, fixes] of Object.entries(rs.repoFixes ?? {})) {
    for (const fix of fixes) {
      out.push({
        repo,
        pr: fix.pr,
        path: fix.path,
        severity: fix.severity,
        ...(fix.category ? { category: fix.category } : {}),
        body: fix.body,
        how: "fixed",
        at: fix.at,
      });
    }
  }
  return out;
}

/** One small completion that drafts a rule for a cluster. Undefined when it gives nothing usable. */
async function draftRule(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  cluster: SlackRuleCluster,
): Promise<SlackRuleDraft | undefined> {
  const config = await ctx.store.loadConfig();
  const pick = pickReviewProvider(config, reviewer);
  if (!pick) return undefined;
  const usage: TokenUsage & { cacheWriteTokens?: number } = { inputTokens: 0, outputTokens: 0 };
  let text = "";
  try {
    for await (const event of ctx.complete({
      provider: pick.provider,
      model: pick.model,
      system: SLACK_RULE_SYSTEM,
      messages: [
        {
          id: `slack-review-rule-${randomUUID()}`,
          role: "user",
          content: buildSlackRuleDraftMessage(cluster, reviewer.ruleSuggestions.kinds),
          createdAt: new Date(ctx.now()).toISOString(),
        },
      ],
      allowedTools: [],
      maxTokens: SLACK_RULE_DRAFT_MAX_TOKENS,
      signal: AbortSignal.timeout(pick.cli ? CLI_REVIEW_TIMEOUT_MS : REVIEW_TIMEOUT_MS),
    })) {
      if (event.type === "text") text += event.text;
      else if (event.type === "usage") addUsage(usage, event);
    }
  } catch {
    return undefined;
  } finally {
    await ctx.deps.budgets
      ?.record(
        { id: `slack-reviewer:${reviewer.id}`, providerId: pick.provider.id, model: pick.model },
        usage,
        config,
      )
      .catch(() => undefined);
  }
  return parseSlackRuleDraft(text, reviewer.ruleSuggestions.kinds);
}

/**
 * Look for recurring confirmed findings and draft rules for them: at most once a day per reviewer
 * (`force` skips that, for Settings), at most `SLACK_RULE_DRAFTS_PER_RUN` drafts per run. Returns
 * the suggestions it added. Does nothing unless `ruleSuggestions` is on.
 */
export async function maybeSuggestRules(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  opts: { force?: boolean } = {},
): Promise<SlackRuleSuggestion[]> {
  const settings = reviewer.ruleSuggestions;
  if (!settings?.enabled) return [];
  const now = ctx.now();
  const state = await ctx.loadState();
  const rs = state.reviewers[reviewer.id];
  if (!rs) return [];
  const rules: SlackRuleSuggestionState = (rs.ruleSuggestions ??= {});
  if (!opts.force && !slackRuleRunDue(rules.lastRun, now)) return [];
  rules.lastRun = new Date(now).toISOString();
  rules.evidence = mergeSlackRuleEvidence(rules.evidence, confirmedRuleEvidence(rs), now);
  const clusters = clusterSlackRuleEvidence(rules.evidence, {
    minOccurrences: settings.minOccurrences,
    windowDays: settings.windowDays,
    now,
    proposed: rules.proposed ?? [],
  }).slice(0, SLACK_RULE_DRAFTS_PER_RUN);
  await ctx.saveState().catch(() => undefined);
  const added: SlackRuleSuggestion[] = [];
  for (const cluster of clusters) {
    const draft = await draftRule(ctx, reviewer, cluster);
    if (!draft) continue;
    const { id, nextId } = nextSlackRuleId(rules);
    const suggestion = slackRuleSuggestionFrom(cluster, draft, {
      id,
      at: new Date(ctx.now()).toISOString(),
    });
    Object.assign(rules, addSlackRuleSuggestion(rules, suggestion), { nextId });
    if (settings.postInChannel) {
      const config = await ctx.store.loadConfig();
      const mention = reviewerMentionIds(config, reviewer)[0];
      try {
        const ts = await ctx.postToChannel(
          reviewer,
          formatSlackRuleSuggestionPost(suggestion, mention ? `<@${mention}>` : "@Locus"),
        );
        const kept = rules.suggestions?.find((row) => row.id === suggestion.id);
        if (ts && kept) kept.postTs = ts;
      } catch (err) {
        if (ctx.noteSlackError(err)) throw err;
      }
    }
    added.push(rules.suggestions?.find((row) => row.id === suggestion.id) ?? suggestion);
    await ctx.saveState().catch(() => undefined);
  }
  return added;
}

/** The reviewer's rule suggestions for Settings, newest first. */
export async function reviewerRuleSuggestions(
  ctx: SlackReviewerContext,
  reviewer: Pick<SlackReviewer, "id" | "ruleSuggestions">,
): Promise<SlackRuleSuggestionsResponse> {
  const state = await ctx.loadState();
  const rules = state.reviewers[reviewer.id]?.ruleSuggestions;
  return {
    enabled: reviewer.ruleSuggestions?.enabled === true,
    ...(rules?.lastRun ? { lastRun: rules.lastRun } : {}),
    evidence: rules?.evidence?.length ?? 0,
    suggestions: structuredClone([...(rules?.suggestions ?? [])].reverse()),
  };
}

function findSuggestion(rs: ReviewerState | undefined, id: string): SlackRuleSuggestion {
  const row = rs?.ruleSuggestions?.suggestions?.find((item) => item.id === id);
  if (!row) throw new SlackTuneError(`No rule suggestion ${id}`, 404);
  return row;
}

/**
 * Open a PR adding a suggestion: its bullet to REVIEW.md's "Rules learned from recurring review
 * findings" section, or its Semgrep file. Marks it added. 409 when it was already decided.
 */
export async function addRuleSuggestion(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  id: string,
  by: string,
  opts: { announce?: boolean } = {},
): Promise<SlackRuleSuggestion> {
  const state = await ctx.loadState();
  const suggestion = findSuggestion(state.reviewers[reviewer.id], id);
  if (suggestion.status === "added") {
    throw new SlackTuneError(
      `Rule ${id} was already added${suggestion.pull ? ` (${suggestion.pull.url})` : ""}`,
      409,
    );
  }
  const review = suggestion.path === SLACK_RULE_REVIEW_PATH;
  const pull = await openRepoFilePull(
    ctx,
    suggestion.repo,
    ({ existing }) => ({
      content: review ? buildSlackRuleSection([suggestion.content], existing) : suggestion.content,
      unchangedError: `${suggestion.path} already has this rule`,
    }),
    {
      path: suggestion.path,
      title: slackRulePullTitle(suggestion),
      body: () => slackRulePullBody(suggestion),
      branch: (taken) => slackRuleBranch(suggestion, taken),
    },
  );
  suggestion.status = "added";
  suggestion.pull = pull;
  suggestion.decidedAt = new Date(ctx.now()).toISOString();
  suggestion.decidedBy = by;
  await ctx.saveState().catch(() => undefined);
  if (opts.announce && suggestion.postTs) {
    await ctx
      .postInThread(
        reviewer,
        suggestion.postTs,
        `:white_check_mark: Opened <${pull.url}|PR #${pull.number}> adding rule ${id} to \`${suggestion.path}\` (from Locus Settings).`,
      )
      .catch(() => undefined);
  }
  return structuredClone(suggestion);
}

/** Dismiss a pending suggestion. Its evidence stays proposed, so the cluster isn't drafted again. */
export async function dismissRuleSuggestion(
  ctx: SlackReviewerContext,
  reviewerId: string,
  id: string,
  by: string,
): Promise<SlackRuleSuggestion> {
  const state = await ctx.loadState();
  const suggestion = findSuggestion(state.reviewers[reviewerId], id);
  if (suggestion.status !== "pending") {
    throw new SlackTuneError(`Rule ${id} was already ${suggestion.status}`, 409);
  }
  suggestion.status = "dismissed";
  suggestion.decidedAt = new Date(ctx.now()).toISOString();
  suggestion.decidedBy = by;
  await ctx.saveState().catch(() => undefined);
  return structuredClone(suggestion);
}

/**
 * Handle `@Locus add rule r3`, `@Locus dismiss rule r3`, and `@Locus add it` / `dismiss it` in a
 * suggestion's thread. Returns false when the message isn't one (or rule suggestions are off), so
 * the caller handles it as before; true when it was, whatever came of it.
 */
export async function handleRuleCommand(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  rs: ReviewerState,
  input: { message: SlackMessage; replyTs: string; threadTs?: string; mentionIds: string[] },
): Promise<boolean> {
  if (!reviewer.ruleSuggestions?.enabled) return false;
  const parsed = parseSlackRuleCommand(input.message.text, input.mentionIds);
  if (!parsed) return false;
  const reply = (text: string) =>
    ctx.postInThread(reviewer, input.replyTs, text).catch(() => undefined);
  const userId = input.message.userId;
  if (reviewer.slackCommands !== "everyone" && !slackReviewerRequesterAllowed(reviewer, userId)) {
    await reply(
      ":no_entry: Only people who may ask this reviewer for reviews can add or dismiss rules.",
    );
    return true;
  }
  const suggestions = rs.ruleSuggestions?.suggestions ?? [];
  const suggestion = parsed.id
    ? suggestions.find((row) => row.id === parsed.id)
    : suggestions.find((row) => row.postTs && row.postTs === input.threadTs);
  if (!suggestion) {
    await reply(
      parsed.id
        ? `:grey_question: There is no rule suggestion ${parsed.id}.`
        : ":grey_question: Say which rule: `add rule r3` or `dismiss rule r3`, or reply in the suggestion's thread.",
    );
    return true;
  }
  const by = userId ?? input.message.userName ?? "someone";
  try {
    if (parsed.action === "add") {
      const added = await addRuleSuggestion(ctx, reviewer, suggestion.id, by);
      await reply(
        `:white_check_mark: Opened <${added.pull!.url}|PR #${added.pull!.number}> adding rule ${added.id} to \`${added.path}\`.`,
      );
    } else {
      await dismissRuleSuggestion(ctx, reviewer.id, suggestion.id, by);
      await reply(`:wastebasket: Dismissed rule ${suggestion.id}. It won't be suggested again.`);
    }
  } catch (err) {
    await reply(
      `:warning: Couldn't ${parsed.action} rule ${suggestion.id}: ${errorText(err).slice(0, 300)}`,
    );
  }
  return true;
}
