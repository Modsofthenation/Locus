/** Reviews → Reviewers → a reviewer → In the thread, with mentions and remembered dismissals and fixes. */
import { useCallback, useEffect, useState } from "react";
import {
  formatSlackAuthorMapText,
  parseSlackAuthorMapText,
  slackReviewProposeSupported,
  resolveForgeAccount,
  parseSlackRepoNotesKey,
  splitSlackRepoNotesResponse,
  type GitForgeAccount,
  type SlackRepoNote,
  type SlackRepoFix,
  type SlackRepoMiss,
  type SlackReviewerMention,
  type SlackMentionOutcome,
  type SlackReviewer,
} from "@locus/shared";
import { api } from "@/lib/api";
import { formatAgo } from "@/lib/timeAgo";
import { BusyButton, InlineError } from "@/components/layout/Skeleton";
import { SlackReviewerSuggestField } from "./SlackReviewerTriageFields";
import { SettingsToggleRow } from "./SettingsBits";
import { NumberField } from "./SlackReviewerFields";
import { SlackReviewerFixLoopFields } from "./SlackReviewerFixLoopFields";
import { SlackReviewerOutcomeFields } from "./SlackReviewerOutcomeFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/** What people can do in the review thread and on the PR, and what the reviewer learns from it. */
export function SlackReviewerThreadSection(props: {
  reviewer: SlackReviewer;
  forges?: GitForgeAccount[];
  /** The model this reviewer will use (`previewReviewerModel`). */
  preview?: { provider: { name: string }; cli: boolean };
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch, preview } = props;
  return (
    <details className="slack-reviewer-details">
      <summary>In the thread</summary>
      <SettingsToggleRow
        label="Re-review when asked in the thread"
        hint={
          'A reply like "re-review", "review again" or "PTAL" in the review thread reviews again after new commits, and says which earlier findings were fixed. Checked about once a minute.'
        }
        on={reviewer.rereviewOnThreadReply}
        testId={`slack-reviewer-thread-rereview-${reviewer.id}`}
        onChange={(rereviewOnThreadReply) => onPatch({ rereviewOnThreadReply })}
      />
      {reviewer.rereviewOnThreadReply ? (
        <p className="hint">
          Reply <em>full re-review</em> to review the whole PR again, even on the same commit. A
          review that fails on a rate limit, overload or timeout is retried once. Reply{" "}
          <em>retry</em> to try again manually.
        </p>
      ) : null}
      <SettingsToggleRow
        label="Dismiss findings from the thread"
        hint={
          '"won\'t fix #2", "#1 is a false positive" or "dismiss all" in the thread: later reviews of the PR never raise those again. No model call.'
        }
        on={reviewer.dismissInThread}
        testId={`slack-reviewer-dismiss-${reviewer.id}`}
        onChange={(dismissInThread) => onPatch({ dismissInThread })}
      />
      <SettingsToggleRow
        label="Buttons on the final reply"
        hint={
          (reviewer.postAs === "user"
            ? "Only for bot posts: this reviewer posts as you, so its replies have no buttons. "
            : "") +
          "Adds 👍 / 👎, Dismiss, Fix and Explain under each finding (the first 10), and Re-review, Full re-review and Stop watching under the reply. Clicks do what the thread commands do. Needs Socket Mode with interactivity; a reply Slack refuses with buttons goes out as text."
        }
        on={reviewer.interactiveButtons}
        testId={`slack-reviewer-buttons-${reviewer.id}`}
        onChange={(interactiveButtons) => onPatch({ interactiveButtons })}
      />
      <SettingsToggleRow
        label="Fix findings from the thread"
        hint={
          '"fix #2", "fix #1 and #3" or "fix all" in the thread (or the Fix button, or "@locus fix #2" on the PR with "Review when asked on the PR" on) starts a Locus agent on the PR head branch with those findings, when the repo is linked in Settings → Repos. Pushing waits for approval like any agent. Only people the reviewer takes requests from.'
        }
        on={reviewer.fixInThread}
        testId={`slack-reviewer-fix-${reviewer.id}`}
        onChange={(fixInThread) => onPatch({ fixInThread })}
      />
      <SlackReviewerFixLoopFields reviewer={reviewer} onPatch={onPatch} />
      <SettingsToggleRow
        label="Dismiss findings from the PR"
        hint={
          '"won\'t fix #2" in a PR comment, or "won\'t fix" / "false positive" in a reply to one of the reviewer\'s inline comments, dismisses that finding too. The Slack thread is told.'
        }
        on={reviewer.dismissOnPr}
        testId={`slack-reviewer-dismiss-pr-${reviewer.id}`}
        onChange={(dismissOnPr) => onPatch({ dismissOnPr })}
      />
      <SettingsToggleRow
        label="Review when asked on the PR"
        hint={
          'A PR comment starting "@locus review" or "@locus re-review" reviews the PR again in its review thread. On PRs with no thread it works only with "Review new PRs nobody posted" on, which posts the PR to the channel. Checked every 5–10 minutes; the reviewer\'s own and bots\' comments never count.'
        }
        on={reviewer.reviewOnPrComment}
        testId={`slack-reviewer-pr-command-${reviewer.id}`}
        onChange={(reviewOnPrComment) => onPatch({ reviewOnPrComment })}
      />
      <SettingsToggleRow
        label="Respond when tagged"
        hint={
          '"@Locus review this" (or "@Locus" with a PR link) in a thread of this channel that the reviewer isn\'t watching reviews the PR there; the link comes from the reply, else the thread\'s first post, else the latest earlier reply with one. A question about that PR is answered when "Answer questions" is on. Any other tag, in a thread or a top-level post, gets a short reply saying what the reviewer can do. Every tag is listed under Mentions. Thread replies need the Slack app\'s message events (Socket Mode).'
        }
        on={reviewer.reviewOnMention}
        testId={`slack-reviewer-mention-${reviewer.id}`}
        onChange={(reviewOnMention) => onPatch({ reviewOnMention })}
      />
      <ReviewerMentions reviewerId={reviewer.id} />
      <SettingsToggleRow
        label="Learn from dismissals"
        hint="Dismissed findings are remembered for the whole repo, and the most recent go with later reviews of any PR there as the team's conventions."
        on={reviewer.learnFromDismissals}
        testId={`slack-reviewer-learn-${reviewer.id}`}
        onChange={(learnFromDismissals) => onPatch({ learnFromDismissals })}
      />
      {reviewer.learnFromDismissals ? (
        <RepoNotes reviewerId={reviewer.id} forges={props.forges} />
      ) : null}
      <SettingsToggleRow
        label="Learn from fixes"
        hint="Findings a follow-up review finds fixed are remembered for the whole repo, and the five most relevant go with later reviews of any PR there as issues this team acts on."
        on={reviewer.learnFromFixes}
        testId={`slack-reviewer-learn-fixes-${reviewer.id}`}
        onChange={(learnFromFixes) => onPatch({ learnFromFixes })}
      />
      {reviewer.learnFromFixes ? <RepoFixes reviewerId={reviewer.id} /> : null}
      {reviewer.learnFromMisses ? (
        <RepoMisses reviewerId={reviewer.id} forges={props.forges} />
      ) : null}
      <SlackReviewerOutcomeFields reviewer={reviewer} onPatch={onPatch} />
      <SettingsToggleRow
        label="Answer questions"
        hint={`@-mention ${reviewer.postAs === "user" ? "you" : "the Locus bot"} in the review thread to ask about the review. One small model call per question (at most ${10} per thread), counted in Recent reviews and your budget.`}
        on={reviewer.answerQuestions}
        testId={`slack-reviewer-questions-${reviewer.id}`}
        onChange={(answerQuestions) => onPatch({ answerQuestions })}
      />
      {reviewer.answerQuestions && reviewer.cloneRepo && !preview?.cli ? (
        <NumberField
          label="Answer lookup rounds"
          field="answerToolRounds"
          value={reviewer.answerToolRounds}
          hint="Rounds an answer may read a fresh clone of the PR head with the review's tools (0–10). The clone is deleted after the answer. 0: one completion over the diff, as before."
          onCommit={(answerToolRounds) => onPatch({ answerToolRounds })}
        />
      ) : null}
      <SettingsToggleRow
        label="Mention the PR author"
        hint="Starts the final message with an @-mention of the author, for authors mapped below."
        on={reviewer.mentionAuthor}
        testId={`slack-reviewer-mention-${reviewer.id}`}
        onChange={(mentionAuthor) => onPatch({ mentionAuthor })}
      />
      {reviewer.mentionAuthor ? (
        <AuthorMapField
          value={reviewer.authorSlackIds}
          testId={`slack-reviewer-authors-${reviewer.id}`}
          onCommit={(authorSlackIds) => onPatch({ authorSlackIds })}
        />
      ) : null}
      <SlackReviewerSuggestField reviewer={reviewer} onPatch={onPatch} />
      <NumberField
        label="Threads to watch"
        field="maxWatchedThreads"
        value={reviewer.maxWatchedThreads}
        hint="Most recent review threads checked for re-review requests, dismissals, questions and 👍 / 👎. Each costs one Slack call per thread poll (every minute by default, see Polling), or one every 10 minutes while Socket Mode delivers message events."
        onCommit={(maxWatchedThreads) => onPatch({ maxWatchedThreads })}
      />
    </details>
  );
}

const NOTE_REASON: Record<SlackRepoNote["reason"], string> = {
  "false-positive": "false positive",
  "by-design": "by design",
  "wont-fix": "won't fix",
};

const MENTION_OUTCOME: Record<SlackMentionOutcome, string> = {
  review: "Reviewing",
  rereview: "Re-reviewing",
  answer: "Answered",
  stop: "Stopped watching",
  dismiss: "Dismissed",
  feedback: "Rated a finding",
  fix: "Asked for a fix",
  "no-pr": "No PR link",
  help: "Replied with help",
  limit: "Answer limit",
  "not-allowed": "Not allowed",
  stopped: "Post closed",
  paused: "Paused",
  settings: "Settings command",
};

/** Messages that tagged this reviewer and what it did with each, newest first. */
function ReviewerMentions(props: { reviewerId: string }) {
  const [rows, setRows] = useState<SlackReviewerMention[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setRows(await api.slackReviewerMentions(props.reviewerId));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load mentions");
    }
  }, [props.reviewerId]);
  return (
    <details
      className="slack-reviewer-details"
      data-testid={`slack-reviewer-mentions-${props.reviewerId}`}
      onToggle={(event) => {
        if ((event.currentTarget as HTMLDetailsElement).open && rows === null) void load();
      }}
    >
      <summary>Mentions{rows ? ` · ${rows.length}` : ""}</summary>
      {error ? <InlineError message={error} /> : null}
      {rows && !rows.length ? (
        <p className="hint">
          None yet. Messages in this channel that tag the reviewer show up here with what it did.
        </p>
      ) : null}
      {rows?.length ? (
        <>
          <ul className="slack-reviewer-notes">
            {rows.map((row) => (
              <li key={`${row.channelId}-${row.ts}`}>
                <span className="hint">
                  {MENTION_OUTCOME[row.outcome] ?? row.outcome} ·{" "}
                  {row.userName ?? row.userId ?? "someone"} · {row.threadTs ? "thread" : "post"}
                  {row.prs?.length ? ` · ${row.prs.join(", ")}` : ""} · {formatAgo(row.at)}
                </span>
                <div>{row.text || <em>(just the mention)</em>}</div>
              </li>
            ))}
          </ul>
          <button type="button" className="btn small ghost" onClick={() => void load()}>
            Refresh
          </button>
        </>
      ) : null}
    </details>
  );
}

/** Dismissed findings this reviewer remembers per repo, each with Forget. */
function RepoNotes(props: { reviewerId: string; forges?: GitForgeAccount[] }) {
  const [notes, setNotes] = useState<Record<string, SlackRepoNote[]> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [proposed, setProposed] = useState<Record<string, { url: string; number: number }>>({});
  const [proposing, setProposing] = useState<string | null>(null);
  const propose = async (repo: string) => {
    setProposing(repo);
    try {
      const pr = await api.slackReviewerProposeNotes(props.reviewerId, repo);
      setProposed((rows) => ({ ...rows, [repo]: pr }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the pull request");
    } finally {
      setProposing(null);
    }
  };
  const load = useCallback(async () => {
    try {
      setNotes(splitSlackRepoNotesResponse(await api.slackReviewerNotes(props.reviewerId)).notes);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load remembered dismissals");
    }
  }, [props.reviewerId]);
  const forget = async (input: { repo?: string; index?: number }) => {
    try {
      await api.slackReviewerForgetNotes(props.reviewerId, input);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not forget that");
    }
  };
  const repos = Object.entries(notes ?? {});
  const total = repos.reduce((sum, [, rows]) => sum + rows.length, 0);
  return (
    <details
      className="slack-reviewer-details"
      data-testid={`slack-reviewer-notes-${props.reviewerId}`}
      onToggle={(event) => {
        if ((event.currentTarget as HTMLDetailsElement).open && notes === null) void load();
      }}
    >
      <summary>Remembered dismissals{notes ? ` · ${total}` : ""}</summary>
      {error ? <InlineError message={error} /> : null}
      {notes && !total ? (
        <p className="hint">
          None yet. Findings dismissed in a review thread or on the PR show up here.
        </p>
      ) : null}
      {repos.map(([repo, rows]) => (
        <div key={repo} className="slack-reviewer-notes-repo">
          <div className="slack-reviewer-notes-head">
            <strong>{repo}</strong>
            <ProposeNotesButton
              repo={repo}
              forges={props.forges}
              busy={proposing === repo}
              onPropose={() => void propose(repo)}
            />
            <button type="button" className="btn small ghost" onClick={() => void forget({ repo })}>
              Forget all
            </button>
          </div>
          {proposed[repo] ? (
            <p className="hint" data-testid={`slack-reviewer-notes-proposed-${repo}`}>
              Opened{" "}
              <a href={proposed[repo]!.url} target="_blank" rel="noreferrer">
                PR #{proposed[repo]!.number}
              </a>{" "}
              adding these to REVIEW.md. The reviewer reads REVIEW.md from the base branch as repo
              guidelines, so once it merges, use Forget all here so the same notes aren&apos;t sent
              twice.
            </p>
          ) : null}
          <ul className="slack-reviewer-notes">
            {rows.map((row, index) => (
              <li key={`${row.path}-${index}`}>
                <span className="hint">
                  {NOTE_REASON[row.reason]} · {row.pr} · {row.severity} · <code>{row.path}</code>
                </span>
                <div>{row.body}</div>
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => void forget({ repo, index })}
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </details>
  );
}

/** Findings this reviewer remembers as fixed after a review, per repo, each with Forget. */
function RepoFixes(props: { reviewerId: string }) {
  const [fixes, setFixes] = useState<Record<string, SlackRepoFix[]> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setFixes(splitSlackRepoNotesResponse(await api.slackReviewerNotes(props.reviewerId)).fixes);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load remembered fixes");
    }
  }, [props.reviewerId]);
  const forget = async (input: { repo?: string; index?: number }) => {
    try {
      await api.slackReviewerForgetNotes(props.reviewerId, { ...input, fixes: true });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not forget that");
    }
  };
  const repos = Object.entries(fixes ?? {});
  const total = repos.reduce((sum, [, rows]) => sum + rows.length, 0);
  return (
    <details
      className="slack-reviewer-details"
      data-testid={`slack-reviewer-fixes-${props.reviewerId}`}
      onToggle={(event) => {
        if ((event.currentTarget as HTMLDetailsElement).open && fixes === null) void load();
      }}
    >
      <summary>Remembered fixes{fixes ? ` · ${total}` : ""}</summary>
      {error ? <InlineError message={error} /> : null}
      {fixes && !total ? (
        <p className="hint">None yet. Findings a follow-up review finds fixed show up here.</p>
      ) : null}
      {repos.map(([repo, rows]) => (
        <div key={repo} className="slack-reviewer-notes-repo">
          <div className="slack-reviewer-notes-head">
            <strong>{repo}</strong>
            <button type="button" className="btn small ghost" onClick={() => void forget({ repo })}>
              Forget all
            </button>
          </div>
          <ul className="slack-reviewer-notes">
            {rows.map((row, index) => (
              <li key={`${row.path}-${index}`}>
                <span className="hint">
                  fixed · {row.pr} · {row.severity}
                  {row.category ? ` · ${row.category}` : ""} · <code>{row.path}</code>
                </span>
                <div>{row.body}</div>
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => void forget({ repo, index })}
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </details>
  );
}

/**
 * People's inline comments on reviewed PRs that no finding matched, per repo, each with Forget,
 * and Propose as REVIEW.md rules.
 */
function RepoMisses(props: { reviewerId: string; forges?: GitForgeAccount[] }) {
  const [misses, setMisses] = useState<Record<string, SlackRepoMiss[]> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [proposed, setProposed] = useState<Record<string, { url: string; number: number }>>({});
  const [proposing, setProposing] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setMisses(splitSlackRepoNotesResponse(await api.slackReviewerNotes(props.reviewerId)).misses);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load missed points");
    }
  }, [props.reviewerId]);
  const forget = async (input: { repo?: string; index?: number }) => {
    try {
      await api.slackReviewerForgetNotes(props.reviewerId, { ...input, misses: true });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not forget that");
    }
  };
  const propose = async (repo: string) => {
    setProposing(repo);
    try {
      const pr = await api.slackReviewerProposeNotes(props.reviewerId, repo);
      setProposed((rows) => ({ ...rows, [repo]: pr }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the pull request");
    } finally {
      setProposing(null);
    }
  };
  const repos = Object.entries(misses ?? {});
  const total = repos.reduce((sum, [, rows]) => sum + rows.length, 0);
  return (
    <details
      className="slack-reviewer-details"
      data-testid={`slack-reviewer-misses-${props.reviewerId}`}
      onToggle={(event) => {
        if ((event.currentTarget as HTMLDetailsElement).open && misses === null) void load();
      }}
    >
      <summary>Missed by reviews{misses ? ` · ${total}` : ""}</summary>
      {error ? <InlineError message={error} /> : null}
      {misses && !total ? (
        <p className="hint">
          None yet. Inline comments people leave on a reviewed PR that no finding matched show up
          here.
        </p>
      ) : null}
      {repos.map(([repo, rows]) => (
        <div key={repo} className="slack-reviewer-notes-repo">
          <div className="slack-reviewer-notes-head">
            <strong>{repo}</strong>
            <ProposeNotesButton
              repo={repo}
              forges={props.forges}
              busy={proposing === repo}
              onPropose={() => void propose(repo)}
            />
            <button type="button" className="btn small ghost" onClick={() => void forget({ repo })}>
              Forget all
            </button>
          </div>
          {proposed[repo] ? (
            <p className="hint" data-testid={`slack-reviewer-misses-proposed-${repo}`}>
              Opened{" "}
              <a href={proposed[repo]!.url} target="_blank" rel="noreferrer">
                PR #{proposed[repo]!.number}
              </a>{" "}
              adding these to REVIEW.md as rules. Once it merges, use Forget all here.
            </p>
          ) : null}
          <ul className="slack-reviewer-notes">
            {rows.map((row, index) => (
              <li key={`${row.path}-${index}`}>
                <span className="hint">
                  missed · {row.pr}
                  {row.author ? ` · ${row.author}` : ""} ·{" "}
                  <code>
                    {row.path}
                    {row.line ? `:${row.line}` : ""}
                  </code>
                </span>
                <div>{row.body}</div>
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => void forget({ repo, index })}
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </details>
  );
}

/**
 * "Propose as REVIEW.md": opens a PR on the repo's forge. Disabled on forges whose API this can't
 * branch and commit on (only GitHub and GitLab can), with the reason as a tooltip.
 */
function ProposeNotesButton(props: {
  repo: string;
  forges?: GitForgeAccount[];
  busy: boolean;
  onPropose: () => void;
}) {
  const target = parseSlackRepoNotesKey(props.repo);
  const account =
    target && props.forges?.length
      ? resolveForgeAccount(props.forges, { url: target.repoUrl })
      : undefined;
  // Without the account list, let the server decide and explain.
  const supported = !props.forges?.length || slackReviewProposeSupported(account?.kind);
  return (
    <BusyButton
      className="btn small ghost"
      busy={props.busy}
      disabled={!supported}
      title={
        supported
          ? "Open a pull request that adds these as conventions to the repo's REVIEW.md"
          : undefined
      }
      disabledReason={
        supported
          ? undefined
          : `Not supported on this forge (${account?.kind ?? "no Git account"}). GitHub, GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps only.`
      }
      data-testid={`slack-reviewer-notes-propose-${props.repo}`}
      onClick={props.onPropose}
    >
      Propose as REVIEW.md
    </BusyButton>
  );
}

function AuthorMapField(props: {
  value: Record<string, string>;
  testId?: string;
  onCommit: (value: Record<string, string>) => void;
}) {
  const formatted = formatSlackAuthorMapText(props.value);
  const [text, setText] = useState(formatted);
  useEffect(() => setText(formatted), [formatted]);
  return (
    <div className="field">
      <label htmlFor={props.testId}>PR authors in Slack</label>
      <textarea
        id={props.testId}
        rows={3}
        spellCheck={false}
        value={text}
        placeholder={"alice = U0123ABCD\nbob = U0456EFGH"}
        data-testid={props.testId}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const next = parseSlackAuthorMapText(text);
          setText(formatSlackAuthorMapText(next));
          if (formatSlackAuthorMapText(next) !== formatted) props.onCommit(next);
        }}
      />
      <span className="hint">
        Git login = Slack member ID, one per line (Slack profile → ⋯ → Copy member ID). Lines that
        don&apos;t parse are dropped.
      </span>
    </div>
  );
}
