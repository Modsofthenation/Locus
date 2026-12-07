/**
 * Reviews → Reviewers → a reviewer: what people change by tagging the reviewer in Slack
 * (`@Locus quieter`, `pause`, `skip <glob>`, `undo`). Who may (`slackCommands`, in Triggers and
 * filters), the pause with a Resume button on the card, the recent changes on Overview, and
 * keeping the Settings draft in step with changes saved from Slack.
 */
import { useEffect, useRef } from "react";
import {
  applySlackReviewerCommandPatch,
  formatSlackReviewerChangeLines,
  slackReviewerPausedUntil,
  type SlackReviewer,
  type SlackReviewerCommandMode,
  type SlackReviewerSettingsChange,
} from "@locus/shared";
import { Select, type SelectOption } from "@/components/layout/Select";
import { formatAgo } from "@/lib/timeAgo";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

export const SLACK_COMMAND_OPTIONS: SelectOption<SlackReviewerCommandMode>[] = [
  {
    value: "requesters",
    label: "People who can ask for a review",
    hint: "Follows Who can ask for a review and Don't review for these people. Everyone in the channel when that list is empty.",
  },
  { value: "everyone", label: "Anyone in the channel" },
  { value: "off", label: "Nobody", hint: "Only here in Locus" },
];

/** "Who can change settings from Slack", for Triggers and filters. */
export function SlackCommandsField(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer } = props;
  return (
    <div className="field">
      <label>Who can change settings from Slack</label>
      <Select
        ariaLabel="Who can change settings from Slack"
        testId={`slack-reviewer-slack-commands-${reviewer.id}`}
        value={reviewer.slackCommands}
        options={SLACK_COMMAND_OPTIONS}
        onChange={(slackCommands) => props.onPatch({ slackCommands })}
      />
      <span className="hint">
        Tag the reviewer with <em>quieter</em> or <em>louder</em>, <em>pause for 2h</em> or{" "}
        <em>resume</em>, <em>skip docs/**</em> or <em>unskip docs/**</em>, or <em>undo</em>. It
        replies with what changed and saves it here. <em>help</em> and <em>settings</em> work for
        anyone unless this is Nobody.
      </span>
    </div>
  );
}

function pausedText(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "Paused until Mon 14 Dec, 09:00" with Resume, on the card header while paused. */
export function SlackReviewerPausedState(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const until = slackReviewerPausedUntil(props.reviewer, Date.now());
  if (until === undefined) return null;
  return (
    <span
      className="slack-reviewer-paused"
      data-testid={`slack-reviewer-paused-${props.reviewer.id}`}
    >
      <span className="provider-card-state slack-reviewer-state warn">
        Paused until {pausedText(until)}
      </span>
      <button
        type="button"
        className="btn small"
        data-testid={`slack-reviewer-resume-${props.reviewer.id}`}
        onClick={() =>
          props.onPatch((row) => applySlackReviewerCommandPatch(row, { pausedUntil: null }))
        }
      >
        Resume
      </button>
    </span>
  );
}

/** Slack markup in a change line, made readable: date tokens, code ticks. */
function plainLine(line: string): string {
  return line
    .replace(/<!date\^(\d+)\^[^|>]*\|[^>]*>/g, (_, sec: string) => pausedText(Number(sec) * 1000))
    .replace(/`/g, "");
}

/** Settings changed from Slack, newest first, for the Overview tab. Hidden while there are none. */
export function SlackReviewerSlackChanges(props: {
  reviewerId: string;
  changes?: SlackReviewerSettingsChange[];
}) {
  if (!props.changes?.length) return null;
  return (
    <>
      <h4 className="slack-reviewer-section">Changed from Slack</h4>
      <ul
        className="slack-reviewer-notes"
        data-testid={`slack-reviewer-slack-changes-${props.reviewerId}`}
      >
        {props.changes.map((row) => (
          <li key={row.id}>
            <span className="hint">
              {row.command} · {row.userName ?? row.userId ?? "someone"} · {formatAgo(row.at)}
              {row.undoneAt ? ` · undone ${formatAgo(row.undoneAt)}` : ""}
            </span>
            {formatSlackReviewerChangeLines(row.before, row.after).map((line) => (
              <div key={line}>{row.undoneAt ? <del>{plainLine(line)}</del> : plainLine(line)}</div>
            ))}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The key a change is seen under: it changes again when the change is undone. */
function changeKey(row: SlackReviewerSettingsChange): string {
  return `${row.id}:${row.undoneAt ?? ""}`;
}

/**
 * Apply settings changed from Slack to the Settings draft, so the next save from here doesn't put
 * the old values back. The first list only marks what is there (the draft was loaded after it);
 * each later change or undo is applied once, oldest first.
 */
export function useSlackChangeSync(
  changes: Record<string, SlackReviewerSettingsChange[]> | undefined,
  reviewers: SlackReviewer[],
  onPatch: (index: number, patch: Patch) => void,
): void {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!changes) return;
    const first = seen.current === null;
    const known = (seen.current ??= new Set());
    const fresh: Array<{ index: number; row: SlackReviewerSettingsChange; at: string }> = [];
    for (const [id, rows] of Object.entries(changes)) {
      const index = reviewers.findIndex((reviewer) => reviewer.id === id);
      for (const row of rows) {
        const key = changeKey(row);
        if (known.has(key)) continue;
        known.add(key);
        if (!first && index >= 0) fresh.push({ index, row, at: row.undoneAt ?? row.at });
      }
    }
    fresh.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const { index, row } of fresh) {
      onPatch(index, (current) =>
        applySlackReviewerCommandPatch(current, row.undoneAt ? row.before : row.after),
      );
    }
    // Only new lists matter; the reviewers and the callback are read as they are now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changes]);
}
