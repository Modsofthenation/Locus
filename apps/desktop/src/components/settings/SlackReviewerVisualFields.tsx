/**
 * Reviews → Reviewers → Execution → **Visual check** (`visualCheck`): where the preview is, which
 * routes to screenshot at which widths, whether the model looks at them, and the accessibility
 * scan (`visualCheck.accessibility`).
 */
import { useEffect, useState } from "react";
import {
  formatSlackVisualRoutesText,
  parseSlackReviewVisualCheck,
  parseSlackVisualRoutesText,
  SLACK_A11Y_IMPACTS,
  type SlackReviewAccessibilityCheck,
  type SlackReviewVisualCheck,
  type SlackReviewer,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";
import { ListField, RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/** A one-line text field that saves on blur. */
function CommitText(props: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  hint: string;
  onCommit: (value: string) => void;
}) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="text"
        spellCheck={false}
        value={text}
        placeholder={props.placeholder}
        data-testid={props.id}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text.trim() !== props.value) props.onCommit(text.trim());
        }}
      />
      <span className="hint">{props.hint}</span>
    </div>
  );
}

export function SlackReviewerVisualFields(props: {
  reviewer: SlackReviewer;
  /** The reviewer's model is a CLI agent, which can't be sent images. */
  cli?: boolean;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch, cli } = props;
  const value = reviewer.visualCheck;
  const id = reviewer.id;
  const set = (patch: Partial<SlackReviewVisualCheck>) =>
    onPatch({ visualCheck: parseSlackReviewVisualCheck({ ...value, ...patch }) });
  const a11y = value.accessibility;
  const setA11y = (patch: Partial<SlackReviewAccessibilityCheck>) =>
    set({ accessibility: { ...a11y, ...patch } });
  const routesText = formatSlackVisualRoutesText(value.routes);
  const [routes, setRoutes] = useState(routesText);
  useEffect(() => setRoutes(routesText), [routesText]);
  return (
    <>
      <SettingsToggleRow
        label="Visual check"
        hint="For a PR that changes UI files and has a preview deployment, screenshot the routes it touches on the preview (and the base, side by side), post them in the thread, and let the model look for layout breaks. Needs Chrome or Chromium on this machine and the files:write Slack scope. Never holds up a review for more than 90 seconds."
        on={value.enabled}
        testId={`slack-reviewer-visual-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <CommitText
            id={`slack-reviewer-visual-preview-${id}`}
            label="Preview URL"
            value={value.previewUrl}
            placeholder="deployments"
            hint="deployments: the forge's deployment statuses for the PR head (Vercel, Netlify, Render and GitLab environments set them). Or a template with {number}, {branch}, {branchSlug}, {sha} or {shortSha}, like https://pr-{number}.preview.acme.dev. Only public http(s) addresses are opened."
            onCommit={(previewUrl) => set({ previewUrl: previewUrl || "deployments" })}
          />
          <CommitText
            id={`slack-reviewer-visual-base-${id}`}
            label="Base URL"
            value={value.baseUrl}
            placeholder="https://staging.acme.dev"
            hint="The deployment to compare with, screenshotted at the same routes. Empty: the preview only."
            onCommit={(baseUrl) => set({ baseUrl })}
          />
          <div className="field">
            <label htmlFor={`slack-reviewer-visual-routes-${id}`}>Routes per file</label>
            <textarea
              id={`slack-reviewer-visual-routes-${id}`}
              rows={3}
              spellCheck={false}
              value={routes}
              placeholder={
                "src/pages/settings/** = /settings, /settings/billing\nsrc/components/** = /"
              }
              data-testid={`slack-reviewer-visual-routes-${id}`}
              onChange={(e) => setRoutes(e.target.value)}
              onBlur={() => {
                const next = parseSlackVisualRoutesText(routes);
                if (formatSlackVisualRoutesText(next) !== routesText) set({ routes: next });
              }}
            />
            <span className="hint">
              One <code>glob = /route, /route</code> per line. A changed UI file that matches no
              line adds <code>/</code>.
            </span>
          </div>
          <ListField
            label="UI files"
            value={value.uiPaths}
            placeholder="**/*.{tsx,jsx,vue,svelte,css,scss,html}"
            hint="Globs, one per line ({a,b} allowed). A PR that changes none is not checked."
            testId={`slack-reviewer-visual-ui-${id}`}
            onCommit={(uiPaths) => set({ uiPaths })}
          />
          <div className="grid-2">
            <RangeNumberField
              id={`slack-reviewer-visual-max-routes-${id}`}
              label="Routes per review"
              hint="Each route is screenshotted at every width (1–8)."
              value={value.maxRoutes}
              min={1}
              max={8}
              onCommit={(maxRoutes) => set({ maxRoutes })}
            />
            <CommitText
              id={`slack-reviewer-visual-widths-${id}`}
              label="Widths (px)"
              value={value.widths.join(", ")}
              placeholder="1280, 390"
              hint="Up to 3 viewport widths, 320–2560."
              onCommit={(text) =>
                set({
                  widths: text
                    .split(/[\s,]+/)
                    .map(Number)
                    .filter((n) => Number.isFinite(n) && n > 0),
                })
              }
            />
          </div>
          <SettingsToggleRow
            label="Inspect screenshots"
            hint={
              cli
                ? "This reviewer runs a CLI agent, which can't be sent images: screenshots are posted but not inspected."
                : "One extra model call with the images, asking only for visible breaks the change introduced. Its findings join the review."
            }
            on={value.inspect}
            testId={`slack-reviewer-visual-inspect-${id}`}
            onChange={(inspect) => set({ inspect })}
          />
          <SettingsToggleRow
            label="Accessibility scan"
            hint="Run axe-core on each page the visual check loads. With a base URL, only violations the base hasn't got are reported (by rule and element); without one, serious and critical ones on changed components, or on the page when none map. They join the review as findings."
            on={a11y.enabled}
            testId={`slack-reviewer-visual-a11y-${id}`}
            onChange={(enabled) => setA11y({ enabled })}
          />
          {a11y.enabled ? (
            <>
              <div className="grid-2">
                <div className="field">
                  <label htmlFor={`slack-reviewer-visual-a11y-impact-${id}`}>Lowest impact</label>
                  <select
                    id={`slack-reviewer-visual-a11y-impact-${id}`}
                    value={a11y.minImpact}
                    data-testid={`slack-reviewer-visual-a11y-impact-${id}`}
                    onChange={(e) =>
                      setA11y({
                        minImpact: e.target.value as SlackReviewAccessibilityCheck["minImpact"],
                      })
                    }
                  >
                    {SLACK_A11Y_IMPACTS.map((impact) => (
                      <option key={impact} value={impact}>
                        {impact}
                      </option>
                    ))}
                  </select>
                  <span className="hint">axe impact. Without a base, serious is the floor.</span>
                </div>
                <RangeNumberField
                  id={`slack-reviewer-visual-a11y-max-${id}`}
                  label="Accessibility findings"
                  hint="At most this many per review (1–20)."
                  value={a11y.maxFindings}
                  min={1}
                  max={20}
                  onCommit={(maxFindings) => setA11y({ maxFindings })}
                />
              </div>
              <ListField
                label="Rules to skip"
                value={a11y.rules.disable}
                placeholder="color-contrast"
                hint="axe rule ids, one per line."
                testId={`slack-reviewer-visual-a11y-disable-${id}`}
                onCommit={(disable) => setA11y({ rules: { disable } })}
              />
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}
