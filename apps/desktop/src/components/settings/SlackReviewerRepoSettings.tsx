/**
 * Reviews → Reviewers → **Per repo and per request**: repo overrides, model routes and the model
 * aliases a Slack request may pick. Each editor keeps half-typed rows on screen and saves the
 * rows the shared normalizer accepts, on blur or when a select changes.
 */
import { useEffect, useState } from "react";
import {
  parseSlackModelRoutes,
  parseSlackRepoOverrides,
  parseSlackRequestModels,
  parseSlackReviewer,
  SLACK_REVIEW_GUIDELINE_BUDGET_LIMITS,
  SLACK_REVIEW_SEVERITIES,
  SLACK_REVIEWER_FORGE_MODES,
  SLACK_REVIEWER_MODEL_ROUTES_MAX,
  SLACK_REVIEWER_REPO_OVERRIDES_MAX,
  SLACK_REVIEWER_REQUEST_MODELS_MAX,
  type AiProvider,
  type SlackReviewer,
  type SlackReviewerModelRoute,
  type SlackReviewerPathPrompt,
  type SlackReviewerRepoOverride,
  type SlackReviewerRequestModel,
} from "@locus/shared";

type Draft = Record<string, string>;

function listText(value: string[] | undefined): string {
  return (value ?? []).join(", ");
}

function listOf(text: string | undefined): string[] {
  return (text ?? "")
    .split(/[,\n]/)
    .map((row) => row.trim())
    .filter(Boolean);
}

function flag(text: string | undefined): boolean | undefined {
  return text === "on" ? true : text === "off" ? false : undefined;
}

function flagText(value: boolean | undefined): string {
  return value === true ? "on" : value === false ? "off" : "";
}

/** Rows as typed, saved through `parse` when they change what is stored. */
function useDraftRows<T>(
  saved: T[],
  toDraft: (row: T) => Draft,
  parse: (rows: Draft[]) => T[],
  onCommit: (rows: T[]) => void,
) {
  const savedText = JSON.stringify(saved);
  const [rows, setRows] = useState<Draft[]>(() => saved.map(toDraft));
  useEffect(() => {
    // Saved elsewhere (another tab, a reload): show it, unless it is what these rows already save.
    setRows((current) =>
      JSON.stringify(parse(current)) === savedText ? current : saved.map(toDraft),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedText]);
  const commit = (next: Draft[]) => {
    const parsed = parse(next);
    if (JSON.stringify(parsed) !== savedText) onCommit(parsed);
  };
  const update = (index: number, patch: Draft, save = false) => {
    const next = rows.map((row, i) => (i === index ? { ...row, ...patch } : row));
    setRows(next);
    if (save) commit(next);
  };
  const remove = (index: number) => {
    const next = rows.filter((_, i) => i !== index);
    setRows(next);
    commit(next);
  };
  return { rows, setRows, commit, update, remove };
}

function ProviderSelect(props: {
  value: string;
  providers: AiProvider[];
  label: string;
  onChange: (value: string) => void;
}) {
  return (
    <select
      aria-label={props.label}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
    >
      <option value="">Same provider</option>
      {props.providers.map((row) => (
        <option key={row.id} value={row.id}>
          {row.name}
        </option>
      ))}
    </select>
  );
}

function overrideDraft(row: SlackReviewerRepoOverride): Draft {
  return {
    repos: listText(row.repos),
    prompt: row.prompt ?? "",
    providerId: row.providerId ?? "",
    model: row.model ?? "",
    minSeverity: row.minSeverity ?? "",
    forgeMode: row.forgeMode ?? "",
    maxComments: row.maxComments === undefined ? "" : String(row.maxComments),
    verifyFindings: flagText(row.verifyFindings),
    cloneRepo: flagText(row.cloneRepo),
    maxCostUsd: row.maxCostUsd === undefined ? "" : String(row.maxCostUsd),
    ignorePaths: listText(row.ignorePaths),
    // Kept as JSON: path rules and the check's model are edited in config.json.
    extra: JSON.stringify({
      ...(row.pathPrompts ? { pathPrompts: row.pathPrompts } : {}),
      ...(row.verifyProviderId ? { verifyProviderId: row.verifyProviderId } : {}),
      ...(row.verifyModel ? { verifyModel: row.verifyModel } : {}),
    }),
  };
}

function parseOverrideDrafts(rows: Draft[]): SlackReviewerRepoOverride[] {
  return parseSlackRepoOverrides(
    rows.map((row) => ({
      ...(JSON.parse(row.extra || "{}") as object),
      repos: listOf(row.repos),
      prompt: row.prompt,
      providerId: row.providerId,
      model: row.model,
      minSeverity: row.minSeverity,
      forgeMode: row.forgeMode,
      maxComments: row.maxComments,
      verifyFindings: flag(row.verifyFindings),
      cloneRepo: flag(row.cloneRepo),
      maxCostUsd: row.maxCostUsd,
      ignorePaths: listOf(row.ignorePaths),
    })),
  );
}

/** `repoOverrides`: settings for some repos, first match wins. */
export function RepoOverridesField(props: {
  reviewer: SlackReviewer;
  providers: AiProvider[];
  onCommit: (value: SlackReviewerRepoOverride[]) => void;
}) {
  const { rows, setRows, commit, update, remove } = useDraftRows(
    props.reviewer.repoOverrides,
    overrideDraft,
    parseOverrideDrafts,
    props.onCommit,
  );
  const id = props.reviewer.id;
  return (
    <div className="field" data-testid={`slack-reviewer-repo-overrides-${id}`}>
      <label>Settings per repo</label>
      {rows.map((row, index) => {
        const text = (key: string, label: string, placeholder = "", type = "text") => (
          <input
            type={type}
            spellCheck={false}
            aria-label={`${label} ${index + 1}`}
            placeholder={placeholder}
            value={row[key] ?? ""}
            data-testid={`slack-reviewer-override-${key}-${index}`}
            onChange={(e) => update(index, { [key]: e.target.value })}
            onBlur={() => commit(rows)}
          />
        );
        const select = (key: string, label: string, options: readonly string[]) => (
          <select
            aria-label={`${label} ${index + 1}`}
            value={row[key] ?? ""}
            data-testid={`slack-reviewer-override-${key}-${index}`}
            onChange={(e) => update(index, { [key]: e.target.value }, true)}
          >
            <option value="">{label}: as above</option>
            {options.map((option) => (
              <option key={option} value={option}>
                {label}: {option}
              </option>
            ))}
          </select>
        );
        return (
          <div key={index} className="slack-reviewer-override">
            {text("repos", "Repos", "acme/web, acme/web-*")}
            <div className="slack-reviewer-rule-extras">
              <ProviderSelect
                label={`Provider ${index + 1}`}
                value={row.providerId ?? ""}
                providers={props.providers}
                onChange={(providerId) => update(index, { providerId }, true)}
              />
              {text("model", "Model", "Model (as above)")}
              {select("minSeverity", "Floor", SLACK_REVIEW_SEVERITIES)}
              {select("forgeMode", "On the PR", SLACK_REVIEWER_FORGE_MODES)}
              {select("verifyFindings", "Double-check", ["on", "off"])}
              {select("cloneRepo", "Clone", ["on", "off"])}
              {text("maxComments", "Max comments", "Max comments", "number")}
              {text("maxCostUsd", "Cost cap USD", "Cost cap $", "number")}
            </div>
            {text("ignorePaths", "Also ignore", "Also ignore: public/**, *.svg")}
            <textarea
              rows={2}
              aria-label={`Extra instructions ${index + 1}`}
              placeholder="Added to the review prompt for these repos."
              value={row.prompt ?? ""}
              data-testid={`slack-reviewer-override-prompt-${index}`}
              onChange={(e) => update(index, { prompt: e.target.value })}
              onBlur={() => commit(rows)}
            />
            <button type="button" className="btn small ghost" onClick={() => remove(index)}>
              Remove
            </button>
          </div>
        );
      })}
      {rows.length < SLACK_REVIEWER_REPO_OVERRIDES_MAX ? (
        <button
          type="button"
          className="btn small ghost"
          data-testid={`slack-reviewer-override-add-${id}`}
          onClick={() => setRows((list) => [...list, overrideDraft({ repos: [] })])}
        >
          Add repo settings
        </button>
      ) : null}
      <span className="hint">
        For PRs in matching repos (owner/repo, * as a wildcard), the first matching row replaces the
        settings it sets. Its instructions are added to the review prompt, its ignore paths to the
        ignore list. Path rules and the double-check model for a repo go in config.json.
      </span>
    </div>
  );
}

function routeDraft(row: SlackReviewerModelRoute): Draft {
  return {
    name: row.name ?? "",
    maxDiffLines: row.when.maxDiffLines === undefined ? "" : String(row.when.maxDiffLines),
    minDiffLines: row.when.minDiffLines === undefined ? "" : String(row.when.minDiffLines),
    paths: listText(row.when.paths),
    providerId: row.providerId ?? "",
    model: row.model,
  };
}

function parseRouteDrafts(rows: Draft[]): SlackReviewerModelRoute[] {
  return parseSlackModelRoutes(
    rows.map((row) => ({
      name: row.name,
      when: {
        maxDiffLines: row.maxDiffLines,
        minDiffLines: row.minDiffLines,
        paths: listOf(row.paths),
      },
      providerId: row.providerId,
      model: row.model,
    })),
  );
}

/** `modelRoutes`: pick a model by diff size or changed paths. */
export function ModelRoutesField(props: {
  reviewer: SlackReviewer;
  providers: AiProvider[];
  onCommit: (value: SlackReviewerModelRoute[]) => void;
}) {
  const { rows, setRows, commit, update, remove } = useDraftRows(
    props.reviewer.modelRoutes,
    routeDraft,
    parseRouteDrafts,
    props.onCommit,
  );
  const id = props.reviewer.id;
  return (
    <div className="field" data-testid={`slack-reviewer-model-routes-${id}`}>
      <label>Model by size or path</label>
      {rows.map((row, index) => {
        const text = (key: string, label: string, placeholder: string, type = "text") => (
          <input
            type={type}
            spellCheck={false}
            aria-label={`${label} ${index + 1}`}
            placeholder={placeholder}
            value={row[key] ?? ""}
            data-testid={`slack-reviewer-route-${key}-${index}`}
            onChange={(e) => update(index, { [key]: e.target.value })}
            onBlur={() => commit(rows)}
          />
        );
        return (
          <div key={index} className="slack-reviewer-rule-extras">
            {text("name", "Name", "small-diff")}
            {text("maxDiffLines", "At most lines", "≤ lines", "number")}
            {text("minDiffLines", "At least lines", "≥ lines", "number")}
            {text("paths", "Paths", "auth/**, billing/**")}
            <ProviderSelect
              label={`Route provider ${index + 1}`}
              value={row.providerId ?? ""}
              providers={props.providers}
              onChange={(providerId) => update(index, { providerId }, true)}
            />
            {text("model", "Model", "model id")}
            <button type="button" className="btn small ghost" onClick={() => remove(index)}>
              Remove
            </button>
          </div>
        );
      })}
      {rows.length < SLACK_REVIEWER_MODEL_ROUTES_MAX ? (
        <button
          type="button"
          className="btn small ghost"
          data-testid={`slack-reviewer-route-add-${id}`}
          onClick={() => setRows((list) => [...list, routeDraft({ when: {}, model: "" })])}
        >
          Add model route
        </button>
      ) : null}
      <span className="hint">
        The first row whose conditions all hold picks the model (lines are added + deleted lines in
        reviewable files; a path matches a changed file). Precedence: “with &lt;alias&gt;” in the
        request, then a path rule&apos;s model, then these routes, then the repo or reviewer model.
      </span>
    </div>
  );
}

function aliasDrafts(map: Record<string, SlackReviewerRequestModel>): Draft[] {
  return Object.entries(map).map(([alias, row]) => ({
    alias,
    providerId: row.providerId ?? "",
    model: row.model,
  }));
}

function parseAliasDrafts(rows: Draft[]): Record<string, SlackReviewerRequestModel> {
  return parseSlackRequestModels(
    Object.fromEntries(
      rows.map((row) => [row.alias ?? "", { providerId: row.providerId, model: row.model }]),
    ),
  );
}

/** The optional parts of a `pathPrompts` row: floor, double-check, model escalation. */
export function PathRuleExtras(props: {
  row: SlackReviewerPathPrompt;
  index: number;
  providers: AiProvider[];
  onChange: (patch: Partial<SlackReviewerPathPrompt>, save: boolean) => void;
  onBlur: () => void;
}) {
  const { row, index } = props;
  return (
    <div className="slack-reviewer-rule-extras">
      <select
        aria-label={`Floor for path ${index + 1}`}
        value={row.minSeverity ?? ""}
        data-testid={`slack-reviewer-path-floor-${index}`}
        onChange={(e) =>
          props.onChange(
            {
              minSeverity: (e.target.value || undefined) as SlackReviewerPathPrompt["minSeverity"],
            },
            true,
          )
        }
      >
        <option value="">Floor: as above</option>
        {SLACK_REVIEW_SEVERITIES.map((severity) => (
          <option key={severity} value={severity}>
            Floor: {severity}
          </option>
        ))}
      </select>
      <label className="slack-reviewer-inline-check">
        <input
          type="checkbox"
          checked={row.verify === true}
          data-testid={`slack-reviewer-path-verify-${index}`}
          onChange={(e) => props.onChange({ verify: e.target.checked || undefined }, true)}
        />
        Double-check
      </label>
      <ProviderSelect
        label={`Provider for path ${index + 1}`}
        value={row.providerId ?? ""}
        providers={props.providers}
        onChange={(providerId) => props.onChange({ providerId: providerId || undefined }, true)}
      />
      <input
        type="text"
        spellCheck={false}
        aria-label={`Model for path ${index + 1}`}
        placeholder="Model (as above)"
        value={row.model ?? ""}
        data-testid={`slack-reviewer-path-model-${index}`}
        onChange={(e) => props.onChange({ model: e.target.value || undefined }, false)}
        onBlur={props.onBlur}
      />
    </div>
  );
}

/** `guidelineFiles` (one per line) and `guidelineBudgetChars`. */
export function GuidelineFilesField(props: {
  reviewer: SlackReviewer;
  onCommit: (patch: Pick<SlackReviewer, "guidelineFiles" | "guidelineBudgetChars">) => void;
}) {
  const { reviewer } = props;
  const [files, setFiles] = useState(reviewer.guidelineFiles.join("\n"));
  const [budget, setBudget] = useState(String(reviewer.guidelineBudgetChars));
  useEffect(() => setFiles(reviewer.guidelineFiles.join("\n")), [reviewer.guidelineFiles]);
  useEffect(
    () => setBudget(String(reviewer.guidelineBudgetChars)),
    [reviewer.guidelineBudgetChars],
  );
  const save = () => {
    const parsed = parseSlackReviewer({
      ...reviewer,
      guidelineFiles: listOf(files),
      guidelineBudgetChars: budget,
    })!;
    setFiles(parsed.guidelineFiles.join("\n"));
    setBudget(String(parsed.guidelineBudgetChars));
    if (
      parsed.guidelineFiles.join("\n") !== reviewer.guidelineFiles.join("\n") ||
      parsed.guidelineBudgetChars !== reviewer.guidelineBudgetChars
    ) {
      props.onCommit({
        guidelineFiles: parsed.guidelineFiles,
        guidelineBudgetChars: parsed.guidelineBudgetChars,
      });
    }
  };
  const [min, max] = SLACK_REVIEW_GUIDELINE_BUDGET_LIMITS;
  return (
    <>
      <div className="field">
        <label htmlFor={`reviewer-guideline-files-${reviewer.id}`}>Guideline files</label>
        <textarea
          id={`reviewer-guideline-files-${reviewer.id}`}
          rows={3}
          spellCheck={false}
          value={files}
          data-testid={`slack-reviewer-guideline-files-${reviewer.id}`}
          onChange={(e) => setFiles(e.target.value)}
          onBlur={save}
        />
        <span className="hint">
          Repo-root files read in this order, up to 3. The nearest AGENTS.md or REVIEW.md above each
          changed folder is added too (up to 6). A .locus/review.yml can list its own first.
        </span>
      </div>
      <div className="field">
        <label htmlFor={`reviewer-guideline-budget-${reviewer.id}`}>Guideline characters</label>
        <input
          id={`reviewer-guideline-budget-${reviewer.id}`}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={budget}
          data-testid={`slack-reviewer-guideline-budget-${reviewer.id}`}
          onChange={(e) => setBudget(e.target.value)}
          onBlur={save}
        />
        <span className="hint">
          All guideline files together, about 4 characters per token. Each file gets at most half.
        </span>
      </div>
    </>
  );
}

/** `requestModels`: aliases "with <alias>" in a Slack request may pick. */
export function RequestModelsField(props: {
  reviewer: SlackReviewer;
  providers: AiProvider[];
  onCommit: (value: Record<string, SlackReviewerRequestModel>) => void;
}) {
  const savedText = JSON.stringify(props.reviewer.requestModels);
  const [rows, setRows] = useState<Draft[]>(() => aliasDrafts(props.reviewer.requestModels));
  useEffect(() => {
    setRows((current) =>
      JSON.stringify(parseAliasDrafts(current)) === savedText
        ? current
        : aliasDrafts(props.reviewer.requestModels),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedText]);
  const commit = (next: Draft[]) => {
    const parsed = parseAliasDrafts(next);
    if (JSON.stringify(parsed) !== savedText) props.onCommit(parsed);
  };
  const update = (index: number, patch: Draft, save = false) => {
    const next = rows.map((row, i) => (i === index ? { ...row, ...patch } : row));
    setRows(next);
    if (save) commit(next);
  };
  const id = props.reviewer.id;
  return (
    <div className="field" data-testid={`slack-reviewer-request-models-${id}`}>
      <label>Models a request may pick</label>
      {rows.map((row, index) => (
        <div key={index} className="slack-reviewer-rule-extras">
          <input
            type="text"
            spellCheck={false}
            aria-label={`Alias ${index + 1}`}
            placeholder="opus"
            value={row.alias ?? ""}
            data-testid={`slack-reviewer-alias-${index}`}
            onChange={(e) => update(index, { alias: e.target.value })}
            onBlur={() => commit(rows)}
          />
          <ProviderSelect
            label={`Alias provider ${index + 1}`}
            value={row.providerId ?? ""}
            providers={props.providers}
            onChange={(providerId) => update(index, { providerId }, true)}
          />
          <input
            type="text"
            spellCheck={false}
            aria-label={`Alias model ${index + 1}`}
            placeholder="model id"
            value={row.model ?? ""}
            data-testid={`slack-reviewer-alias-model-${index}`}
            onChange={(e) => update(index, { model: e.target.value })}
            onBlur={() => commit(rows)}
          />
          <button
            type="button"
            className="btn small ghost"
            onClick={() => {
              const next = rows.filter((_, i) => i !== index);
              setRows(next);
              commit(next);
            }}
          >
            Remove
          </button>
        </div>
      ))}
      {rows.length < SLACK_REVIEWER_REQUEST_MODELS_MAX ? (
        <button
          type="button"
          className="btn small ghost"
          data-testid={`slack-reviewer-alias-add-${id}`}
          onClick={() => setRows((list) => [...list, { alias: "", providerId: "", model: "" }])}
        >
          Add model alias
        </button>
      ) : null}
      <span className="hint">
        “@Locus review with opus” runs that review on the alias&apos;s model. Names not listed here
        are ignored with a note in the trace. Requests also understand “security only”, “focus on
        …”, “include nits”, “blockers only” and “full”.
      </span>
    </div>
  );
}
