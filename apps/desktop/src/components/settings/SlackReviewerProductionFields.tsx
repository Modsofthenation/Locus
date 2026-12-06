/**
 * Reviews → Reviewers → Review context → **Production context** (`productionContext`): the Sentry
 * issues and incident.io incidents for the changed files, read with the accounts in Settings →
 * Integrations, and whether hot code is reviewed more strictly.
 */
import { useEffect, useState } from "react";
import {
  formatSlackSentryProjectsText,
  parseSlackReviewProductionContext,
  parseSlackSentryProjectsText,
  type SlackReviewer,
  type SlackReviewProductionContext,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

function ProductionNumber(props: {
  id: string;
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);
  const commit = () => {
    const n = Math.round(Number(text));
    const next = Number.isFinite(n) ? Math.min(props.max, Math.max(props.min, n)) : props.value;
    setText(String(next));
    if (next !== props.value) props.onCommit(next);
  };
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="number"
        inputMode="numeric"
        min={props.min}
        max={props.max}
        value={text}
        data-testid={props.id}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      <span className="hint">{props.hint}</span>
    </div>
  );
}

export function SlackReviewerProductionFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const prod = reviewer.productionContext;
  const set = (patch: Partial<SlackReviewProductionContext>) =>
    onPatch({ productionContext: parseSlackReviewProductionContext({ ...prod, ...patch }) });
  const projectsText = formatSlackSentryProjectsText(prod.sentryProjects);
  const [projects, setProjects] = useState(projectsText);
  useEffect(() => setProjects(projectsText), [projectsText]);
  const id = reviewer.id;
  return (
    <>
      <SettingsToggleRow
        label="Production context (Sentry, incident.io)"
        hint="Unresolved Sentry issues with a stack frame in a changed file and recent incident.io incidents that name one go with the review, busiest first, read with the accounts in Settings → Integrations. Read-only; does nothing without an account, and never holds up a review (10 seconds at most)."
        on={prod.enabled}
        testId={`slack-reviewer-production-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {prod.enabled ? (
        <>
          <div className="grid-2">
            <SettingsToggleRow
              label="Sentry issues"
              on={prod.sentry}
              testId={`slack-reviewer-production-sentry-${id}`}
              onChange={(sentry) => set({ sentry })}
            />
            <SettingsToggleRow
              label="incident.io incidents"
              on={prod.incidents}
              testId={`slack-reviewer-production-incidents-${id}`}
              onChange={(incidents) => set({ incidents })}
            />
          </div>
          <div className="grid-2">
            <ProductionNumber
              id={`slack-reviewer-production-days-${id}`}
              label="Look back (days)"
              hint="Errors and incidents from this window (1–90)."
              value={prod.lookbackDays}
              min={1}
              max={90}
              onCommit={(lookbackDays) => set({ lookbackDays })}
            />
            <ProductionNumber
              id={`slack-reviewer-production-items-${id}`}
              label="Items"
              hint="Sentry issues, and incidents, kept for the review (1–10)."
              value={prod.maxItems}
              min={1}
              max={10}
              onCommit={(maxItems) => set({ maxItems })}
            />
          </div>
          <div className="grid-2">
            <ProductionNumber
              id={`slack-reviewer-production-hot-${id}`}
              label="Hot at (events)"
              hint="A changed file is hot when its Sentry issues had at least this many events in the window."
              value={prod.hotEvents}
              min={1}
              max={1_000_000}
              onCommit={(hotEvents) => set({ hotEvents })}
            />
            <SettingsToggleRow
              label="Stricter on hot code"
              hint="When a changed file is hot or an incident names it: floor down to minor, every finding but nits double-checked, and with proving on, up to 5 findings proved. For that review only."
              on={prod.strictOnHot}
              testId={`slack-reviewer-production-strict-${id}`}
              onChange={(strictOnHot) => set({ strictOnHot })}
            />
          </div>
          {prod.sentry ? (
            <div className="field">
              <label htmlFor={`slack-reviewer-production-projects-${id}`}>
                Sentry projects per repo
              </label>
              <textarea
                id={`slack-reviewer-production-projects-${id}`}
                rows={3}
                spellCheck={false}
                value={projects}
                placeholder={"acme/api = api, api-worker\nacme/* = web"}
                data-testid={`slack-reviewer-production-projects-${id}`}
                onChange={(e) => setProjects(e.target.value)}
                onBlur={() => {
                  const next = parseSlackSentryProjectsText(projects);
                  if (formatSlackSentryProjectsText(next) !== projectsText) {
                    set({ sentryProjects: next });
                  }
                }}
              />
              <span className="hint">
                One repo per line, <code>owner/repo = project, project</code> (<code>*</code>{" "}
                allowed, first match wins, <code>org/project</code> for a second Sentry org). A repo
                with no line searches every project the token can see.
              </span>
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}
