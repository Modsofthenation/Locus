/**
 * Reviews → Reviewers → Accuracy → **Rule suggestions** (`ruleSuggestions`): the settings, and the
 * rules drafted from findings confirmed on several PRs, with Add (opens a PR) and Dismiss. Add,
 * Dismiss and Check now save the reviewer first, since the server reads the saved settings.
 */
import { useCallback, useEffect, useState } from "react";
import {
  parseSlackReviewRuleSuggestions,
  SLACK_REVIEW_RULE_KINDS,
  type SlackReviewer,
  type SlackReviewRuleKind,
  type SlackReviewRuleSuggestions,
  type SlackRuleSuggestion,
  type SlackRuleSuggestionsResponse,
} from "@locus/shared";
import { api } from "@/lib/api";
import { InlineError } from "@/components/layout/Skeleton";
import { SettingsToggleRow } from "./SettingsBits";
import { RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

const KIND_LABEL: Record<SlackReviewRuleKind, string> = {
  "review-md": "REVIEW.md bullet",
  semgrep: "Semgrep rule",
  eslint: "ESLint rule (snippet)",
};

function when(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

export function SlackReviewerRuleSuggestions(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
  onPersist?: () => Promise<boolean>;
}) {
  const { reviewer, onPatch } = props;
  const id = reviewer.id;
  const value = reviewer.ruleSuggestions;
  const testId = `slack-reviewer-rules-${id}`;
  const [data, setData] = useState<SlackRuleSuggestionsResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const set = (patch: Partial<SlackReviewRuleSuggestions>) =>
    onPatch({ ruleSuggestions: parseSlackReviewRuleSuggestions({ ...value, ...patch }) });

  const load = useCallback(async () => {
    try {
      setData(await api.slackReviewerRules(id));
    } catch {
      // A reviewer not saved yet, or an older server: settings still show, without the list.
      setData(null);
    }
  }, [id]);

  useEffect(() => {
    if (value.enabled) void load();
  }, [load, value.enabled]);

  const act = async (key: string, task: () => Promise<string | null>) => {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      if (props.onPersist && !(await props.onPersist())) {
        throw new Error("Save the reviewer settings first");
      }
      setNote(await task());
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not do that");
    } finally {
      setBusy(null);
    }
  };

  const toggleKind = (kind: SlackReviewRuleKind, on: boolean) => {
    const kinds = on
      ? SLACK_REVIEW_RULE_KINDS.filter((row) => row === kind || value.kinds.includes(row))
      : value.kinds.filter((row) => row !== kind);
    if (kinds.length) set({ kinds });
  };

  const suggestions = data?.suggestions ?? [];
  return (
    <div data-testid={testId}>
      <h4 className="slack-reviewer-section">Rule suggestions</h4>
      <SettingsToggleRow
        label="Suggest rules for recurring findings"
        hint="When reviews keep confirming the same problem (fixed by the author or voted 👍) on different PRs of a repo, draft a rule that would catch it without a review: a REVIEW.md bullet, a Semgrep rule or an ESLint snippet. One small model call per rule, at most once a day. Nothing is committed until someone adds it."
        on={value.enabled}
        testId={`${testId}-enabled`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <div className="grid-2">
            <RangeNumberField
              id={`${testId}-min`}
              label="PRs before a rule is suggested"
              hint="Different PRs with the same confirmed finding (2–20)."
              value={value.minOccurrences}
              min={2}
              max={20}
              onCommit={(minOccurrences) => set({ minOccurrences })}
            />
            <RangeNumberField
              id={`${testId}-window`}
              label="Look back (days)"
              hint="Confirmed findings older than this don't count (7–180)."
              value={value.windowDays}
              min={7}
              max={180}
              onCommit={(windowDays) => set({ windowDays })}
            />
          </div>
          <div className="field">
            <label>Kinds of rule, in order of preference</label>
            {SLACK_REVIEW_RULE_KINDS.map((kind) => (
              <label key={kind} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={value.kinds.includes(kind)}
                  data-testid={`${testId}-kind-${kind}`}
                  onChange={(event) => toggleKind(kind, event.currentTarget.checked)}
                />{" "}
                {KIND_LABEL[kind]}
              </label>
            ))}
          </div>
          <SettingsToggleRow
            label="Post suggestions in the channel"
            hint="Anyone who may ask for reviews can reply `@Locus add rule r3` or `@Locus dismiss rule r3`. Off: suggestions show only here."
            on={value.postInChannel}
            testId={`${testId}-post`}
            onChange={(postInChannel) => set({ postInChannel })}
          />
          <p className="hint">
            {data
              ? `${data.evidence} confirmed finding${data.evidence === 1 ? "" : "s"} kept${data.lastRun ? ` · last checked ${when(data.lastRun)}` : ""}.`
              : "Confirmed findings are collected from the next review on."}{" "}
            <button
              type="button"
              className="btn small ghost"
              disabled={busy !== null}
              data-testid={`${testId}-run`}
              onClick={() =>
                void act("run", async () => {
                  const { added } = await api.slackReviewerRulesRun(id);
                  return added.length
                    ? `Suggested ${added.map((row) => row.id).join(", ")}.`
                    : "No new recurring findings.";
                })
              }
            >
              {busy === "run" ? "Checking…" : "Check now"}
            </button>
          </p>
          {suggestions.length ? (
            <ul className="slack-reviewer-rules" data-testid={`${testId}-list`}>
              {suggestions.map((row: SlackRuleSuggestion) => (
                <li key={row.id} data-testid={`${testId}-row-${row.id}`}>
                  <strong>
                    {row.id} · {row.title}
                  </strong>{" "}
                  <span className="hint">
                    {KIND_LABEL[row.kind]} in <code>{row.path}</code> · {row.prs} PRs ·{" "}
                    {row.repo.split("/").slice(1).join("/")}
                  </span>
                  <div>{row.rule}</div>
                  {row.kind !== "review-md" ? (
                    <pre className="slack-reviewer-rule-code">
                      {row.kind === "eslint" ? row.snippet : row.content}
                    </pre>
                  ) : null}
                  <ul className="hint">
                    {row.examples.slice(0, 3).map((example) => (
                      <li key={`${example.pr}:${example.path}`}>
                        {example.pr} <code>{example.path}</code>: {example.body}
                      </li>
                    ))}
                  </ul>
                  {row.status === "pending" ? (
                    <>
                      <button
                        type="button"
                        className="btn small"
                        disabled={busy !== null}
                        data-testid={`${testId}-add-${row.id}`}
                        onClick={() =>
                          void act(`add:${row.id}`, async () => {
                            const added = await api.slackReviewerRuleAdd(id, row.id);
                            return added.pull ? `Opened PR #${added.pull.number}.` : null;
                          })
                        }
                      >
                        {busy === `add:${row.id}` ? "Opening PR…" : "Add (open PR)"}
                      </button>{" "}
                      <button
                        type="button"
                        className="btn small ghost"
                        disabled={busy !== null}
                        data-testid={`${testId}-dismiss-${row.id}`}
                        onClick={() =>
                          void act(`dismiss:${row.id}`, async () => {
                            await api.slackReviewerRuleDismiss(id, row.id);
                            return null;
                          })
                        }
                      >
                        Dismiss
                      </button>
                    </>
                  ) : row.status === "added" && row.pull ? (
                    <span className="hint">
                      Added: <a href={row.pull.url}>PR #{row.pull.number}</a>
                    </span>
                  ) : (
                    <span className="hint">Dismissed</span>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {note ? (
            <p className="hint" data-testid={`${testId}-note`}>
              {note}
            </p>
          ) : null}
          {error ? <InlineError message={error} /> : null}
        </>
      ) : null}
    </div>
  );
}
