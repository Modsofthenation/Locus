/**
 * Reviews → Reviewers → Review context → **Production context** (`productionContext`): the Sentry
 * issues and incident.io incidents for the changed files, Datadog and PagerDuty for the services
 * they map to, read with the accounts in Settings → Integrations, and whether hot code is reviewed
 * more strictly.
 */
import { useEffect, useState } from "react";
import {
  formatSlackServiceMapText,
  formatSlackSentryProjectsText,
  parseSlackReviewProductionContext,
  parseSlackServiceMapText,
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

/** A `owner/repo[:glob] = name, name` box, committed on blur. */
function ServiceMapBox(props: {
  id: string;
  label: string;
  placeholder: string;
  hint: string;
  value: Record<string, string[]>;
  onCommit: (value: Record<string, string[]>) => void;
}) {
  const formatted = formatSlackServiceMapText(props.value);
  const [text, setText] = useState(formatted);
  useEffect(() => setText(formatted), [formatted]);
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <textarea
        id={props.id}
        rows={3}
        spellCheck={false}
        value={text}
        placeholder={props.placeholder}
        data-testid={props.id}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const next = parseSlackServiceMapText(text);
          if (formatSlackServiceMapText(next) !== formatted) props.onCommit(next);
        }}
      />
      <span className="hint">{props.hint}</span>
    </div>
  );
}

/** A text input committed on blur. */
function ProductionText(props: {
  id: string;
  label: string;
  placeholder?: string;
  value: string;
  onCommit: (value: string) => void;
}) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        value={text}
        spellCheck={false}
        placeholder={props.placeholder}
        data-testid={props.id}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text.trim() !== props.value) props.onCommit(text.trim());
        }}
      />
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
        label="Production context (Sentry, incident.io, Datadog, PagerDuty)"
        hint="Unresolved Sentry issues with a stack frame in a changed file, recent incident.io incidents that name one, and Datadog and PagerDuty for the services the changed files map to go with the review, read with the accounts in Settings → Integrations. Read-only; does nothing without an account, and never holds up a review (10 seconds at most)."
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
            <SettingsToggleRow
              label="Datadog services"
              on={prod.datadog}
              testId={`slack-reviewer-production-datadog-${id}`}
              onChange={(datadog) => set({ datadog })}
            />
            <SettingsToggleRow
              label="PagerDuty incidents"
              on={prod.pagerduty}
              testId={`slack-reviewer-production-pagerduty-${id}`}
              onChange={(pagerduty) => set({ pagerduty })}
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
          {prod.datadog ? (
            <>
              <ServiceMapBox
                id={`slack-reviewer-production-datadog-services-${id}`}
                label="Datadog services"
                placeholder={"acme/api = api\nacme/mono:services/billing/** = billing-api"}
                hint="One rule per line, owner/repo or owner/repo:path/glob = service, service. Each changed file takes the first rule that matches it; at most 3 services per review. Empty: Datadog isn't read."
                value={prod.datadogServices}
                onCommit={(datadogServices) => set({ datadogServices })}
              />
              <div className="grid-2">
                <ProductionText
                  id={`slack-reviewer-production-datadog-env-${id}`}
                  label="Datadog env"
                  placeholder="prod (empty: every env)"
                  value={prod.datadogEnv}
                  onCommit={(datadogEnv) => set({ datadogEnv })}
                />
                <ProductionText
                  id={`slack-reviewer-production-datadog-p95-${id}`}
                  label="p95 query (seconds)"
                  value={prod.datadogQueries.p95}
                  onCommit={(p95) => set({ datadogQueries: { ...prod.datadogQueries, p95 } })}
                />
              </div>
              <div className="grid-2">
                <ProductionText
                  id={`slack-reviewer-production-datadog-hits-${id}`}
                  label="Requests query"
                  value={prod.datadogQueries.hits}
                  onCommit={(hits) => set({ datadogQueries: { ...prod.datadogQueries, hits } })}
                />
                <ProductionText
                  id={`slack-reviewer-production-datadog-errors-${id}`}
                  label="Errors query"
                  value={prod.datadogQueries.errors}
                  onCommit={(errors) => set({ datadogQueries: { ...prod.datadogQueries, errors } })}
                />
              </div>
            </>
          ) : null}
          {prod.pagerduty ? (
            <ServiceMapBox
              id={`slack-reviewer-production-pagerduty-services-${id}`}
              label="PagerDuty services"
              placeholder={"acme/api = PABC123\nacme/mono:services/billing/** = PXYZ789"}
              hint="One rule per line, owner/repo or owner/repo:path/glob = service id, service id (the id in the service's URL). Empty: PagerDuty isn't read."
              value={prod.pagerdutyServices}
              onCommit={(pagerdutyServices) => set({ pagerdutyServices })}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
