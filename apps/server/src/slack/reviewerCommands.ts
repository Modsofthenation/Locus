/**
 * Settings commands sent by tagging the reviewer in Slack (`@Locus quieter`, `@Locus pause for
 * 2h`, `@Locus skip docs/**`, `@Locus impact off`, `@Locus undo`, `help`, `settings`). `help`
 * answers even with Slack commands off. Called before anything else
 * reads a tagged message, from the channel scan, unwatched-thread mentions and watched threads, so
 * a command is never taken for a review request or a question. Parsing, permissions and what each
 * command changes are pure (`slackReviewerCommands.ts` in `@locus/shared`).
 *
 * A change is written through the Config save path (`prepareSavedConfig`, then
 * `store.saveConfig`), the same as Settings, so a later Settings save sees it and managed policy
 * stays in force; a field the policy locks is refused. Each change is kept in the reviewer's state
 * (`slackChanges`, newest first) with who asked, so Settings can show it and `undo` can revert it.
 */
import { randomBytes } from "node:crypto";
import {
  addSlackReviewerSettingsChange,
  applySlackReviewerCommandPatch,
  formatSlackReviewerChangeReply,
  parseSlackReviewerCommand,
  planSlackReviewerCommand,
  slackDateText,
  slackReviewerCommandAllowed,
  slackReviewerQuestion,
  SLACK_REVIEWER_COMMAND_FIELDS,
  type LocusConfig,
  type SlackMessage,
  type SlackReviewer,
  type SlackReviewerCommandField,
  type SlackReviewerCommandName,
  type SlackReviewerCommandPatch,
  type SlackReviewerSettingsChange,
} from "@locus/shared";
import { prepareSavedConfig } from "../core/configSave.js";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import type { ReviewerState } from "./reviewerState.js";
import { recordMention } from "./reviewerMentions.js";
import { handleRuleCommand } from "./reviewerRules.js";

const FIELD_NAME: Record<SlackReviewerCommandField, string> = {
  minSeverity: "the severity floor",
  minConfidence: "the confidence floor",
  maxComments: "comments per review",
  ignorePaths: "skipped paths",
  pausedUntil: "pausing",
  impactReport: "the weekly impact post",
};

/**
 * Fields of a reviewer that managed policy locks. Policy has no reviewer locks today; a lock
 * named `slackReviewers` or `slackReviewers.<field>` in `managedPolicy.locked` is honoured.
 */
export function lockedReviewerFields(
  config: Pick<LocusConfig, "managedPolicy">,
  fields: SlackReviewerCommandField[],
): SlackReviewerCommandField[] {
  const locked = config.managedPolicy?.active ? (config.managedPolicy.locked ?? []) : [];
  if (locked.includes("slackReviewers")) return fields;
  return fields.filter((field) => locked.includes(`slackReviewers.${field}`));
}

/**
 * Write `patch` to one reviewer through the Config save path. Returns the saved reviewer, or the
 * reason it couldn't be saved.
 */
export async function saveReviewerPatch(
  ctx: Pick<SlackReviewerContext, "store">,
  reviewerId: string,
  patch: SlackReviewerCommandPatch,
): Promise<{ ok: true; reviewer: SlackReviewer } | { ok: false; error: string }> {
  const current = await ctx.store.loadConfig();
  let saved: SlackReviewer | undefined;
  const body: LocusConfig = {
    ...structuredClone(current),
    slackReviewers: (current.slackReviewers ?? []).map((row) => {
      if (row.id !== reviewerId) return row;
      saved = applySlackReviewerCommandPatch(row, patch);
      return saved;
    }),
  };
  if (!saved) return { ok: false, error: "This reviewer was removed in Locus." };
  const prepared = prepareSavedConfig(current, body, ctx.store.dataDir);
  if (!prepared.ok) return { ok: false, error: prepared.error };
  await ctx.store.saveConfig(prepared.config);
  return {
    ok: true,
    reviewer: prepared.config.slackReviewers?.find((row) => row.id === reviewerId) ?? saved,
  };
}

/**
 * Handle `message` if it is a settings command for `reviewer`: reply in `threadTs`, save any
 * change, and log it. Returns false when it isn't one (or Slack commands are off), so the caller
 * handles it as before; true when it was, whatever came of it (the caller saves the state).
 */
export async function handleReviewerCommand(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  rs: ReviewerState,
  input: {
    message: SlackMessage;
    /** Where to reply: the thread the message is in, or the message itself when top-level. */
    replyTs: string;
    /** The thread root, when the message is a thread reply. */
    threadTs?: string;
    mentionIds: string[];
  },
): Promise<boolean> {
  // "@Locus add rule r3": rule suggestions, read before settings commands.
  if (await handleRuleCommand(ctx, reviewer, rs, input)) return true;
  const { message, mentionIds } = input;
  const parsed = parseSlackReviewerCommand(message.text, mentionIds, { now: ctx.now() });
  if (!parsed) return false;
  const name: SlackReviewerCommandName = parsed.ok ? parsed.command.name : parsed.name;
  // With Slack commands off only `help` is a command; anything else is handled as before.
  if (slackReviewerCommandAllowed(reviewer, name, message.userId) === "off") return false;
  const record = (outcome: "settings" | "not-allowed") =>
    recordMention(ctx, rs, {
      channelId: reviewer.channelId,
      message,
      ...(input.threadTs ? { threadTs: input.threadTs } : {}),
      mentionIds,
      outcome,
    });
  // Like a review request from someone who may not ask: ignored without a reply.
  if (slackReviewerCommandAllowed(reviewer, name, message.userId) !== "ok") {
    record("not-allowed");
    return true;
  }
  record("settings");
  const reply = (text: string) => ctx.postInThread(reviewer, input.replyTs, text);
  if (!parsed.ok) {
    await reply(`:thinking_face: ${parsed.error}`);
    return true;
  }
  // The saved reviewer, not the poll's copy: an earlier command in this poll may have changed it.
  const config = await ctx.store.loadConfig();
  const saved = (config.slackReviewers ?? []).find((row) => row.id === reviewer.id);
  if (!saved) return true;
  const mention = mentionIds[0] ? `<@${mentionIds[0]}>` : "@Locus";
  const plan = planSlackReviewerCommand(saved, parsed.command, {
    now: ctx.now(),
    log: rs.slackChanges,
    mention,
  });
  if (plan.kind === "reply") {
    await reply(plan.text);
    return true;
  }
  const fields = SLACK_REVIEWER_COMMAND_FIELDS.filter((field) => field in plan.after);
  const locked = lockedReviewerFields(config, fields);
  if (locked.length) {
    await reply(
      `:lock: Sorry, ${locked.map((field) => FIELD_NAME[field]).join(" and ")} ${locked.length === 1 ? "is" : "are"} set by your organization's policy, so I can't change ${locked.length === 1 ? "it" : "them"} from Slack.`,
    );
    return true;
  }
  let result: Awaited<ReturnType<typeof saveReviewerPatch>>;
  try {
    result = await saveReviewerPatch(ctx, reviewer.id, plan.after);
  } catch (err) {
    result = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!result.ok) {
    await reply(`:warning: I couldn't save that: ${result.error}`);
    return true;
  }
  const at = new Date(ctx.now()).toISOString();
  const asker = message.userId ?? message.userName ?? "someone";
  if (plan.kind === "undo") {
    rs.slackChanges = (rs.slackChanges ?? []).map((row) =>
      row.id === plan.entryId ? { ...row, undoneAt: at, undoneBy: asker } : row,
    );
  } else {
    const entry: SlackReviewerSettingsChange = {
      id: randomBytes(6).toString("hex"),
      at,
      command: name,
      ...(message.userId ? { userId: message.userId } : {}),
      ...(message.userName ? { userName: message.userName } : {}),
      text: slackReviewerQuestion(message.text, mentionIds) ?? "",
      channelId: reviewer.channelId,
      ts: message.ts,
      ...(input.threadTs ? { threadTs: input.threadTs } : {}),
      before: plan.before,
      after: plan.after,
    };
    rs.slackChanges = addSlackReviewerSettingsChange(rs.slackChanges, entry);
  }
  const undone =
    plan.kind === "undo"
      ? `Reverted \`${plan.undone.command}\` from ${plan.undone.userId ? `<@${plan.undone.userId}>` : (plan.undone.userName ?? "someone")}.`
      : undefined;
  await reply(
    formatSlackReviewerChangeReply({
      command: name,
      before: plan.before,
      after: plan.after,
      ...(message.userId ? { userId: message.userId } : {}),
      ...(parsed.command.name === "pause" ? { open: parsed.command.open } : {}),
      ...(plan.kind === "change" && plan.note ? { note: plan.note } : {}),
      ...(undone ? { note: undone } : {}),
      mention,
    }),
  );
  return true;
}

/** The reply to a review request while the reviewer is paused (`pausedUntil`). */
export function pausedReply(
  reviewer: Pick<SlackReviewer, "slackCommands">,
  until: number,
  mentionIds: string[],
): string {
  const mention = mentionIds[0] ? `<@${mentionIds[0]}>` : "@Locus";
  return `:double_vertical_bar: Reviews are paused until ${slackDateText(until)}, so I won't review this. ${
    reviewer.slackCommands === "off"
      ? "Resume the reviewer in Locus, then post the link again."
      : `Say \`${mention} resume\`, then post the link again.`
  }`;
}
