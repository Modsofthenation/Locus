import { useCallback, useEffect, useRef, useState } from "react";
import {
  SLACK_REVIEW_SEVERITIES,
  type AiProvider,
  type SlackAccuracyWatchResponse,
  type SlackAccuracyWatchResult,
  type SlackReviewAccuracyWatchCadence,
  type SlackReviewerAccuracyWatch,
  type SlackBenchmarkComparison,
  type SlackBenchmarkOverride,
  type SlackBenchmarkRunSummary,
  type SlackBenchmarkRunWithScore,
  type SlackBenchmarkSetDetail,
  type SlackBenchmarkSetSummary,
  type SlackBenchmarkSource,
  type SlackReviewer,
} from "@locus/shared";
import { api } from "@/lib/api";
import { Select } from "@/components/layout/Select";
import { BusyButton, InlineError } from "@/components/layout/Skeleton";
import { ModelPicker } from "./ModelPicker";
import { SettingsToggleRow } from "./SettingsBits";

function percent(value: number | undefined): string {
  return value === undefined ? "—" : `${Math.round(value * 100)}%`;
}

function usd(value: number | undefined): string {
  if (value === undefined) return "—";
  return `$${value < 0.01 && value > 0 ? value.toFixed(4) : value.toFixed(2)}`;
}

function seconds(ms: number | undefined): string {
  if (!ms) return "—";
  return ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${(ms / 60_000).toFixed(1)}m`;
}

function signed(value: number | undefined, format: (n: number) => string): string {
  if (value === undefined) return "—";
  if (value === 0) return "±0";
  return `${value > 0 ? "+" : "−"}${format(Math.abs(value))}`;
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/** "acme/api" or PR links, one per line or space: links win when there are any. */
function buildInput(
  text: string,
  count: number,
): { repo?: string; urls?: string[]; count?: number } {
  const urls = text
    .split(/\s+/)
    .filter((part) => /^https?:\/\/.+\/(pull|merge_requests|pull-requests)\/\d+/.test(part));
  return urls.length ? { urls } : { repo: text.trim(), count };
}

function runLabel(run: SlackBenchmarkRunSummary): string {
  const parts = [run.label, run.model, run.override?.prompt !== undefined ? "edited prompt" : ""];
  return parts.filter(Boolean).join(" · ") || "Saved settings";
}

/** Where an expected finding came from. */
export const SOURCE_LABEL: Record<SlackBenchmarkSource, string> = {
  "human-comment": "Human comment",
  "later-fix": "Later fix",
  "later-bug": "Later bug",
  manual: "Manual",
};

/** Recall per expected-finding source, e.g. "Human comment 2/3 · Later bug 0/1". */
function sourceRecall(score: SlackBenchmarkRunSummary["score"]): string {
  return (Object.keys(SOURCE_LABEL) as SlackBenchmarkSource[])
    .filter((key) => score.bySource?.[key]?.expected)
    .map(
      (key) =>
        `${SOURCE_LABEL[key]} ${score.bySource[key]!.found}/${score.bySource[key]!.expected}`,
    )
    .join(" · ");
}

const STATUS_LABEL: Record<SlackBenchmarkRunSummary["status"], string> = {
  running: "Running",
  done: "Done",
  cancelled: "Cancelled",
  stopped: "Stopped",
  failed: "Failed",
};

/**
 * Reviews → Reviewers → Benchmark: build a set of past PRs from a repo's history, replay it through
 * this reviewer's dry run (optionally with an edited prompt or model), and compare two runs.
 */
export function SlackReviewerBenchmark(props: {
  reviewer: SlackReviewer;
  providers: AiProvider[];
  onPatch: (patch: Partial<SlackReviewer>) => void;
  onPersist: () => Promise<boolean>;
}) {
  const { reviewer } = props;
  const id = reviewer.id;
  const [open, setOpen] = useState(false);
  const [sets, setSets] = useState<SlackBenchmarkSetSummary[] | null>(null);
  const [setId, setSetId] = useState("");
  const [detail, setDetail] = useState<SlackBenchmarkSetDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const [bugsOnly, setBugsOnly] = useState(false);
  const [count, setCount] = useState(10);
  const [building, setBuilding] = useState(false);
  const [skipped, setSkipped] = useState<Array<{ url: string; reason: string }>>([]);
  const [edit, setEdit] = useState(false);
  const [prompt, setPrompt] = useState(reviewer.prompt);
  const [model, setModel] = useState({
    providerId: reviewer.providerId ?? "",
    model: reviewer.model ?? "",
  });
  const [label, setLabel] = useState("");
  const [maxUsd, setMaxUsd] = useState("");
  const [starting, setStarting] = useState(false);
  const [viewed, setViewed] = useState<SlackBenchmarkRunWithScore | null>(null);
  const [pickA, setPickA] = useState("");
  const [pickB, setPickB] = useState("");
  const [comparison, setComparison] = useState<SlackBenchmarkComparison | null>(null);
  const viewedRef = useRef(viewed);
  viewedRef.current = viewed;

  const loadSets = useCallback(async () => {
    try {
      const { sets: rows } = await api.slackBenchmarkSets(id);
      setSets(rows);
      setSetId((current) =>
        rows.some((row) => row.id === current) ? current : (rows.at(-1)?.id ?? ""),
      );
      setError(null);
    } catch (err) {
      setError(errorText(err, "Could not load benchmarks"));
    }
  }, [id]);

  const loadDetail = useCallback(async () => {
    if (!setId) {
      setDetail(null);
      return;
    }
    try {
      const next = await api.slackBenchmarkSet(id, setId);
      setDetail(next);
      // Show the newest run unless another finished run of this set is open.
      const shown = viewedRef.current;
      const keep =
        shown &&
        shown.setId === setId &&
        shown.status !== "running" &&
        next.runs.some((row) => row.id === shown.id && row.status !== "running");
      const newest = next.runs[0];
      if (!keep) setViewed(newest ? await api.slackBenchmarkRun(id, setId, newest.id) : null);
    } catch (err) {
      setError(errorText(err, "Could not load the set"));
    }
  }, [id, setId]);

  useEffect(() => {
    if (open) void loadSets();
  }, [open, loadSets]);

  useEffect(() => {
    if (open) {
      setComparison(null);
      void loadDetail();
    }
  }, [open, loadDetail]);

  // Watch a running run every 2 s until it ends.
  const running = detail?.runs.find((row) => row.status === "running");
  useEffect(() => {
    if (!open || !running) return;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const run = await api.slackBenchmarkRun(id, running.setId, running.id);
          setViewed(run);
          if (run.status !== "running") {
            await loadDetail();
            await loadSets();
          }
        } catch {
          /* next tick */
        }
      })();
    }, 2_000);
    return () => clearInterval(timer);
  }, [open, running, id, loadDetail, loadSets]);

  const build = async () => {
    setBuilding(true);
    setError(null);
    setSkipped([]);
    try {
      const result = await api.slackBenchmarkBuild(id, {
        ...buildInput(source, count),
        ...(setId ? { setId } : {}),
        ...(bugsOnly ? { bugsOnly: true } : {}),
      });
      setSkipped(result.skipped.filter((row) => row.url));
      setSetId(result.set.id);
      await loadSets();
      await loadDetail();
    } catch (err) {
      setError(errorText(err, "Could not build the set"));
    } finally {
      setBuilding(false);
    }
  };

  const start = async () => {
    if (!setId) return;
    setStarting(true);
    setError(null);
    try {
      if (!(await props.onPersist())) throw new Error("Save the reviewer settings first");
      const override: SlackBenchmarkOverride = {};
      if (edit) {
        if (prompt !== reviewer.prompt) override.prompt = prompt;
        if (
          model.providerId !== (reviewer.providerId ?? "") ||
          model.model !== (reviewer.model ?? "")
        ) {
          override.providerId = model.providerId;
          override.model = model.model;
        }
      }
      const cap = Number(maxUsd);
      await api.slackBenchmarkStart(id, setId, {
        ...(Object.keys(override).length ? { override } : {}),
        ...(maxUsd.trim() && cap > 0 ? { maxUsd: cap } : {}),
        ...(label.trim() ? { label: label.trim() } : {}),
      });
      setViewed(null);
      await loadDetail();
    } catch (err) {
      setError(errorText(err, "Could not start the run"));
    } finally {
      setStarting(false);
    }
  };

  const removeExpected = async (caseId: string, expectedId: string) => {
    const row = detail?.set.cases.find((item) => item.id === caseId);
    if (!row) return;
    try {
      const set = await api.slackBenchmarkUpdateCase(id, setId, caseId, {
        expected: row.expected.filter((item) => item.id !== expectedId),
      });
      setDetail((current) => (current ? { ...current, set } : current));
    } catch (err) {
      setError(errorText(err, "Could not update the case"));
    }
  };

  const removeCase = async (caseId: string) => {
    try {
      const set = await api.slackBenchmarkDeleteCase(id, setId, caseId);
      setDetail((current) => (current ? { ...current, set } : current));
      void loadSets();
    } catch (err) {
      setError(errorText(err, "Could not remove the case"));
    }
  };

  const compare = async () => {
    try {
      setComparison(await api.slackBenchmarkCompare(id, setId, pickA, pickB));
    } catch (err) {
      setError(errorText(err, "Could not compare the runs"));
    }
  };

  const testId = (name: string) => `slack-benchmark-${name}-${id}`;
  const runs = detail?.runs ?? [];
  return (
    <details
      className="slack-reviewer-details"
      data-testid={testId("section")}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>Benchmark</summary>
      <p className="hint">
        Replay past PRs through this reviewer as dry runs, at the commit humans reviewed, and score
        what it finds against their inline comments, later fixes, and later bugs: reverts or bug
        fixes on the base branch that touched the PR&apos;s lines (GitHub). Recall is expected
        findings found ÷ expected. The precision proxy is findings near an expected one ÷ findings:
        humans don&apos;t comment on everything, so an unmatched finding may still be right. Runs
        spend tokens and count against daily budget caps.
      </p>
      <div className="slack-reviewer-test-row">
        <input
          value={source}
          placeholder="acme/api, or PR links"
          spellCheck={false}
          aria-label="Repository or pull request links"
          data-testid={testId("source")}
          onChange={(e) => setSource(e.target.value)}
        />
        <input
          type="number"
          className="slack-benchmark-count"
          min={1}
          max={20}
          value={count}
          aria-label="Merged PRs to add"
          title="Merged PRs to add"
          onChange={(e) => setCount(Math.min(20, Math.max(1, Number(e.target.value) || 1)))}
        />
        <BusyButton
          className="btn small"
          busy={building}
          busyLabel="Reading PRs…"
          disabled={!source.trim()}
          data-testid={testId("build")}
          onClick={() => void build()}
        >
          {setId ? "Add to set" : "Build set"}
        </BusyButton>
      </div>
      <SettingsToggleRow
        label="Only PRs that later broke"
        hint="Add only merged PRs that were reverted, or whose added lines a bug fix on the base branch changed within 30 days. Scored on those missed bugs."
        on={bugsOnly}
        testId={testId("bugs-only")}
        onChange={setBugsOnly}
      />
      {skipped.length ? (
        <p className="hint" data-testid={testId("skipped")}>
          Left out:{" "}
          {skipped
            .map((row) => `${row.url.replace(/^https?:\/\/[^/]+\//, "")} (${row.reason})`)
            .join("; ")}
          .
        </p>
      ) : null}
      {error ? <InlineError message={error} /> : null}

      <AccuracyWatch
        reviewer={reviewer}
        open={open}
        hasCases={sets === null ? undefined : sets.some((row) => row.cases > 0)}
        testId={testId}
        onPatch={props.onPatch}
      />

      {sets?.length ? (
        <div className="slack-reviewer-test-row slack-benchmark-set-row">
          <Select
            ariaLabel="Benchmark set"
            testId={testId("set")}
            value={setId}
            options={[
              ...sets.map((row) => ({
                value: row.id,
                label: row.name,
                hint: `${row.cases} cases, ${row.expected} expected`,
              })),
              { value: "", label: "New set…" },
            ]}
            onChange={(value) => {
              setSetId(value);
              setPickA("");
              setPickB("");
            }}
          />
          {setId ? (
            <button
              type="button"
              className="btn small danger"
              onClick={() => {
                void (async () => {
                  try {
                    await api.slackBenchmarkDeleteSet(id, setId);
                    setSetId("");
                    await loadSets();
                  } catch (err) {
                    setError(errorText(err, "Could not delete the set"));
                  }
                })();
              }}
            >
              Delete set
            </button>
          ) : null}
        </div>
      ) : sets ? (
        <p className="hint">No sets yet. Name a repo to build one from its merged PRs.</p>
      ) : null}

      {detail && setId ? (
        <>
          <details className="slack-benchmark-cases" data-testid={testId("cases")}>
            <summary>
              {detail.set.cases.length} {detail.set.cases.length === 1 ? "case" : "cases"},{" "}
              {detail.set.cases.reduce((sum, row) => sum + row.expected.length, 0)} expected
              findings
            </summary>
            <ul>
              {detail.set.cases.map((row) => (
                <li key={row.id}>
                  <a href={row.url} target="_blank" rel="noreferrer">
                    {row.pr}
                  </a>{" "}
                  at <code>{row.headSha.slice(0, 7)}</code>
                  {row.title ? ` · ${row.title}` : ""}{" "}
                  <button
                    type="button"
                    className="btn small ghost"
                    aria-label={`Remove ${row.pr}`}
                    onClick={() => void removeCase(row.id)}
                  >
                    Remove
                  </button>
                  <ul>
                    {row.expected.map((item) => (
                      <li key={item.id}>
                        <code>
                          {item.path}
                          {item.line
                            ? `:${item.startLine ? `${item.startLine}-` : ""}${item.line}`
                            : ""}
                        </code>{" "}
                        <span className="hint">
                          {SOURCE_LABEL[item.source] ?? item.source}
                          {item.fixedBy ? `, fixed in ${item.fixedBy}` : ""}
                        </span>{" "}
                        {item.note.split("\n")[0]}{" "}
                        <button
                          type="button"
                          className="btn small ghost"
                          aria-label={`Remove expected ${item.id} of ${row.pr}`}
                          onClick={() => void removeExpected(row.id, item.id)}
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </details>

          <SettingsToggleRow
            label="Try different settings"
            hint="Run with an edited prompt or model without saving them, to compare against a run on the saved settings."
            on={edit}
            testId={testId("edit")}
            onChange={setEdit}
          />
          {edit ? (
            <>
              <div className="field">
                <label htmlFor={testId("prompt")}>Review prompt for this run</label>
                <textarea
                  id={testId("prompt")}
                  rows={5}
                  value={prompt}
                  data-testid={testId("prompt")}
                  onChange={(e) => setPrompt(e.target.value)}
                />
              </div>
              <ModelPicker
                providers={props.providers}
                providerId={model.providerId}
                model={model.model}
                showCosts={false}
                onChange={setModel}
              />
            </>
          ) : null}
          <div className="slack-reviewer-test-row">
            <input
              value={label}
              placeholder="Label (optional)"
              aria-label="Run label"
              onChange={(e) => setLabel(e.target.value)}
            />
            <input
              className="slack-benchmark-count"
              value={maxUsd}
              placeholder="Max $"
              inputMode="decimal"
              aria-label="Stop the run at this estimated spend"
              onChange={(e) => setMaxUsd(e.target.value)}
            />
            {running ? (
              <button
                type="button"
                className="btn small"
                data-testid={testId("cancel")}
                onClick={() =>
                  void api.slackBenchmarkCancel(id, setId, running.id).catch(() => undefined)
                }
              >
                Cancel
              </button>
            ) : (
              <BusyButton
                className="btn small"
                busy={starting}
                busyLabel="Starting…"
                disabled={!detail.set.cases.length}
                data-testid={testId("run")}
                onClick={() => void start()}
              >
                Run benchmark
              </BusyButton>
            )}
          </div>
          {running ? (
            <p className="hint" data-testid={testId("progress")}>
              Running:{" "}
              {viewed?.id === running.id
                ? viewed.cases.filter((row) => row.status !== "queued" && row.status !== "running")
                    .length
                : running.finished}{" "}
              of {running.cases} cases done.
            </p>
          ) : null}

          {runs.length ? (
            <table className="model-cost-table slack-benchmark-runs" data-testid={testId("runs")}>
              <thead>
                <tr>
                  <th title="Compare from">A</th>
                  <th title="Compare to">B</th>
                  <th>Run</th>
                  <th>Status</th>
                  <th className="num">Recall</th>
                  <th className="num" title="Findings near an expected finding ÷ findings">
                    Precision (proxy)
                  </th>
                  <th className="num">Findings</th>
                  <th className="num">Cost</th>
                  <th className="num">Time</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr
                    key={run.id}
                    className={viewed?.id === run.id ? "current" : undefined}
                    onClick={() => {
                      void api
                        .slackBenchmarkRun(id, setId, run.id)
                        .then(setViewed, () => undefined);
                    }}
                  >
                    <td>
                      <input
                        type="radio"
                        name={`bench-a-${id}`}
                        aria-label={`Compare from ${run.startedAt}`}
                        checked={pickA === run.id}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => setPickA(run.id)}
                      />
                    </td>
                    <td>
                      <input
                        type="radio"
                        name={`bench-b-${id}`}
                        aria-label={`Compare to ${run.startedAt}`}
                        checked={pickB === run.id}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => setPickB(run.id)}
                      />
                    </td>
                    <td title={run.startedAt}>{runLabel(run)}</td>
                    <td title={run.reason}>{STATUS_LABEL[run.status]}</td>
                    <td className="num">
                      {percent(run.score.recall)} ({run.score.found}/{run.score.expected})
                    </td>
                    <td className="num">{percent(run.score.precisionProxy)}</td>
                    <td className="num">{run.score.findings}</td>
                    <td className="num">{usd(run.score.usd)}</td>
                    <td className="num">{seconds(run.score.wallMs ?? run.score.reviewMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {runs.length > 1 ? (
            <button
              type="button"
              className="btn small"
              disabled={!pickA || !pickB || pickA === pickB}
              data-testid={testId("compare")}
              onClick={() => void compare()}
            >
              Compare A → B
            </button>
          ) : null}

          {comparison ? (
            <BenchmarkComparison comparison={comparison} testId={testId("diff")} />
          ) : null}
          {viewed && !comparison ? (
            <BenchmarkRunCases run={viewed} testId={testId("result")} />
          ) : null}
        </>
      ) : null}
    </details>
  );
}

const WATCH_CADENCES: Array<{ value: SlackReviewAccuracyWatchCadence; label: string }> = [
  { value: "off", label: "Off" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
];

function watchResultText(row: SlackAccuracyWatchResult): string {
  const when = new Date(row.at).toLocaleString();
  const why = row.reason === "change" ? "after a change" : "scheduled";
  if (row.status !== "done") {
    return `${when} · ${why} · ${row.status === "skipped" ? "skipped" : "failed"}${row.note ? `: ${row.note}` : ""}`;
  }
  const drops = row.drops?.length
    ? ` · dropped ${row.drops.map((drop) => `${drop.metric} −${drop.points} pts`).join(", ")}`
    : "";
  return `${when} · ${why} ${row.sample !== undefined ? `· ${row.sample} cases ` : ""}· recall ${percent(row.recall)} · precision ${percent(row.precision)}${row.usd !== undefined ? ` · ${usd(row.usd)}` : ""}${drops}`;
}

/**
 * Accuracy watch (`accuracyWatch`): run the benchmark on a schedule and after prompt or model
 * changes, warn in the channel when recall or the precision proxy drops, and list recent runs.
 */
function AccuracyWatch(props: {
  reviewer: SlackReviewer;
  open: boolean;
  hasCases: boolean | undefined;
  testId: (name: string) => string;
  onPatch: (patch: Partial<SlackReviewer>) => void;
}) {
  const { reviewer, testId } = props;
  const watch = reviewer.accuracyWatch;
  const [data, setData] = useState<SlackAccuracyWatchResponse | null>(null);
  const patch = (next: Partial<SlackReviewerAccuracyWatch>) =>
    props.onPatch({ accuracyWatch: { ...watch, ...next } });

  useEffect(() => {
    if (!props.open) return;
    let live = true;
    api
      .slackReviewerAccuracyWatch(reviewer.id)
      .then((next) => live && setData(next))
      .catch(() => live && setData(null));
    return () => {
      live = false;
    };
  }, [props.open, reviewer.id]);

  const results = data?.results.slice(0, 5) ?? [];
  return (
    <div className="slack-accuracy-watch" data-testid={testId("watch")}>
      <h4>Accuracy watch</h4>
      <p className="hint">
        Run the newest set with cases on a schedule and compare it with the previous watch run. When
        recall or the precision proxy drops by the points below, the reviewer warns in its channel
        once and adds it to the next digest. Skipped when a daily budget cap is reached.
      </p>
      <div className="slack-reviewer-test-row">
        <Select
          ariaLabel="Accuracy watch schedule"
          testId={testId("watch-cadence")}
          value={watch.cadence}
          options={WATCH_CADENCES}
          onChange={(cadence) => patch({ cadence })}
        />
        <input
          type="number"
          className="slack-benchmark-count"
          min={1}
          max={50}
          value={watch.dropPoints}
          aria-label="Warn on a drop of (points)"
          title="Warn on a drop of (points)"
          data-testid={testId("watch-drop")}
          onChange={(e) =>
            patch({
              dropPoints: Math.min(50, Math.max(1, Math.round(Number(e.target.value) || 1))),
            })
          }
        />
      </div>
      <SettingsToggleRow
        label="Also run after prompt or model changes"
        hint="About 10 minutes after the prompt, model or check model last changed."
        on={watch.onChange}
        disabled={watch.cadence === "off"}
        testId={testId("watch-on-change")}
        onChange={(onChange) => patch({ onChange })}
      />
      {watch.cadence !== "off" && props.hasCases === false ? (
        <p className="hint" data-testid={testId("watch-no-cases")}>
          This reviewer has no benchmark cases yet, so every watch run is skipped. Build a set
          below.
        </p>
      ) : null}
      {data?.running ? (
        <p className="hint" data-testid={testId("watch-running")}>
          A watch run started {new Date(data.running.at).toLocaleString()} is in progress.
        </p>
      ) : null}
      {results.length ? (
        <ul className="hint" data-testid={testId("watch-results")}>
          {results.map((row) => (
            <li key={`${row.at}-${row.runId ?? ""}`}>{watchResultText(row)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function BenchmarkRunCases(props: { run: SlackBenchmarkRunWithScore; testId: string }) {
  const { run } = props;
  const severities = SLACK_REVIEW_SEVERITIES.filter((row) => run.score.bySeverity[row]);
  const categories = Object.entries(run.score.byCategory);
  return (
    <div className="slack-reviewer-dry-findings" data-testid={props.testId}>
      <p>
        {run.label ?? "Run"} · {STATUS_LABEL[run.status]}
        {run.reason ? ` (${run.reason})` : ""} · recall {percent(run.score.recall)}
        {run.score.bugRecall !== undefined
          ? ` · missed bugs found ${percent(run.score.bugRecall)}`
          : ""}{" "}
        · precision proxy {percent(run.score.precisionProxy)} ·{" "}
        {(run.score.inputTokens + run.score.outputTokens).toLocaleString("en-US")} tokens ·{" "}
        {usd(run.score.usd)}
      </p>
      {sourceRecall(run.score) ? (
        <p className="hint" data-testid={`${props.testId}-sources`}>
          Found by source: {sourceRecall(run.score)}.
        </p>
      ) : null}
      {severities.length || categories.length ? (
        <p className="hint">
          {[
            ...severities.map(
              (row) =>
                `${row} ${run.score.bySeverity[row]!.matched}/${run.score.bySeverity[row]!.findings}`,
            ),
            ...categories.map(([name, row]) => `${name} ${row.matched}/${row.findings}`),
          ].join(" · ")}{" "}
          matched.
        </p>
      ) : null}
      <ol>
        {run.score.perCase.map((row) => {
          const result = run.cases.find((item) => item.caseId === row.caseId);
          return (
            <li key={row.caseId}>
              <strong>{row.pr}</strong>{" "}
              {row.status === "done"
                ? `found ${row.found.length}/${row.expected}, ${row.matched}/${row.findings} findings matched`
                : `${row.status}${result?.reason ? `: ${result.reason}` : ""}`}
              {row.missed.length && result ? (
                <span className="hint">
                  {" "}
                  · missed{" "}
                  {row.missed
                    .map((missed) => result.expected.find((item) => item.id === missed))
                    .map((item) => (item ? `${item.path}${item.line ? `:${item.line}` : ""}` : ""))
                    .join(", ")}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const METRIC_ROWS: Array<{
  key: keyof SlackBenchmarkComparison["metrics"];
  label: string;
  format: (n: number) => string;
}> = [
  { key: "recall", label: "Recall", format: (n) => `${Math.round(n * 100)}%` },
  { key: "bugRecall", label: "Later bugs found", format: (n) => `${Math.round(n * 100)}%` },
  { key: "precisionProxy", label: "Precision (proxy)", format: (n) => `${Math.round(n * 100)}%` },
  { key: "found", label: "Expected found", format: String },
  { key: "findings", label: "Findings", format: String },
  { key: "failed", label: "Failed cases", format: String },
  { key: "usd", label: "Cost", format: (n) => usd(n) },
  {
    key: "inputTokens",
    label: "Input tokens",
    format: (n) => Math.round(n).toLocaleString("en-US"),
  },
  { key: "reviewMs", label: "Review time", format: (n) => seconds(n) },
];

function BenchmarkComparison(props: { comparison: SlackBenchmarkComparison; testId: string }) {
  const { comparison } = props;
  const changed = comparison.cases.filter((row) => row.newlyFound.length || row.newlyMissed.length);
  return (
    <div data-testid={props.testId}>
      <table className="model-cost-table">
        <thead>
          <tr>
            <th>Metric</th>
            <th className="num">A</th>
            <th className="num">B</th>
            <th className="num">Change</th>
          </tr>
        </thead>
        <tbody>
          {METRIC_ROWS.map((row) => {
            const value = comparison.metrics[row.key];
            return (
              <tr key={row.key}>
                <td>{row.label}</td>
                <td className="num">{value.a === undefined ? "—" : row.format(value.a)}</td>
                <td className="num">{value.b === undefined ? "—" : row.format(value.b)}</td>
                <td className="num">{signed(value.delta, row.format)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {changed.length ? (
        <ul className="slack-benchmark-diff">
          {changed.map((row) => (
            <li key={row.caseId}>
              <strong>{row.pr}</strong>
              {row.newlyFound.length
                ? ` · newly found ${row.newlyFound.map((item) => `${item.path}${item.line ? `:${item.line}` : ""}`).join(", ")}`
                : ""}
              {row.newlyMissed.length
                ? ` · newly missed ${row.newlyMissed.map((item) => `${item.path}${item.line ? `:${item.line}` : ""}`).join(", ")}`
                : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">No case found or missed anything new.</p>
      )}
    </div>
  );
}
