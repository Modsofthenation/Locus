import type { WorkerBoardRow, WorkerRanking, WorkerVerification } from "@locus/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { MenuItem, OverflowMenu } from "@/components/layout/OverflowMenu";
import {
  compareCostLabel,
  compareRecordLabel,
  compareTestsLabel,
  compareTimeLabel,
  orderByRank,
  rankById,
} from "@/lib/workerCompare";
import {
  attemptHasChanges,
  attemptTests,
  noAttemptFixed,
  recommendedAttempt,
} from "./attemptState";
import { DiffBlock } from "./WorkerDiff";
import { verdictLabel, verdictTone } from "@/lib/riskGate";

const FILES_SHOWN = 12;

/**
 * One card per parallel attempt: agent, status, diffstat, tests, time, cost and changed files,
 * with Pick this one (merge it, then offer to discard the rest), Diff, Open and, under ⋯,
 * Open PR and Discard. Attempts with no changes cannot be picked or opened as a PR.
 */
export function WorkersCompare(props: {
  parentId: string;
  rows: WorkerBoardRow[];
  providerName: (id: string) => string;
  statusOf: (row: WorkerBoardRow) => string;
  busy: string | null;
  openDiff: string | null;
  diffs: Record<string, string>;
  onToggleDiff: (id: string) => void;
  onPick: (row: WorkerBoardRow) => void;
  /** Open the attempt's chat. */
  onOpen?: (row: WorkerBoardRow) => void;
  /** Ask the attempt to open a pull request from its branch. */
  onOpenPr?: (row: WorkerBoardRow) => void;
  onDiscard?: (row: WorkerBoardRow) => void;
  /**
   * Re-run tests in every attempt on its own once all have stopped and none was verified.
   * Only for cheap, known suites (the bundled sample); otherwise Verify is the primary action.
   */
  autoVerify?: boolean;
  /** Shown above the cards when every attempt stopped and none has passing changes. */
  noFix?: ReactNode;
}) {
  const [ranking, setRanking] = useState<WorkerRanking | null>(null);
  const [rankBusy, setRankingBusy] = useState(false);
  const [rankError, setRankError] = useState<string | null>(null);
  const [verification, setVerification] = useState<WorkerVerification[]>([]);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState("");
  const ranks = rankById(ranking);
  const rows = orderByRank(props.rows, ranking);
  const anyRunning = props.rows.some((row) => row.status === "running");
  const autoRanked = useRef(false);
  const autoVerified = useRef(false);
  const canAutoRank = props.rows.length >= 2 && !anyRunning;
  const canVerify = props.rows.some((row) => row.worktreePath);
  const allStopped = props.rows.length > 0 && !anyRunning;
  const canAutoVerify =
    Boolean(props.autoVerify) && canVerify && allStopped && !verification.length;
  const recommended = recommendedAttempt(rows, ranking, verification);
  const stuck = allStopped && !verifying && noAttemptFixed(props.rows, verification);
  // Untested changes after the race: checking them is the next step, so Verify leads.
  const verifyFirst =
    canVerify &&
    allStopped &&
    !verification.length &&
    props.rows.some((row) => attemptHasChanges(row) && attemptTests(row, verification) !== "pass");

  // Rank once on its own when every attempt has stopped, so the evidence is waiting.
  useEffect(() => {
    if (!canAutoRank || autoRanked.current) return;
    autoRanked.current = true;
    void rank();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open
  }, [canAutoRank]);

  useEffect(() => {
    if (!canAutoVerify || autoVerified.current || props.busy) return;
    autoVerified.current = true;
    void verify();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open
  }, [canAutoVerify, props.busy]);

  async function verify() {
    setVerifying(true);
    setVerifyError("");
    setVerification([]);
    try {
      setVerification(await api.verifyWorkers(props.parentId));
    } catch (error) {
      setVerifyError(error instanceof Error ? error.message : String(error));
    } finally {
      setVerifying(false);
    }
  }

  async function rank() {
    setRankingBusy(true);
    setRankError(null);
    try {
      setRanking(await api.rankWorkers(props.parentId));
    } catch (err) {
      setRankError(err instanceof Error ? err.message : "Rank failed");
    } finally {
      setRankingBusy(false);
    }
  }

  return (
    <div className="workers-compare">
      <div className="workers-compare-bar">
        {canVerify ? (
          <button
            type="button"
            className={`btn small${verifyFirst && !verifying ? " primary" : ""}`}
            disabled={verifying || anyRunning || Boolean(props.busy)}
            title={anyRunning ? "Wait for every attempt to finish" : "Re-run tests in each attempt"}
            onClick={() => void verify()}
          >
            {verifying ? "Verifying attempts…" : "Verify all attempts"}
          </button>
        ) : null}
        <button
          type="button"
          className="btn small ghost"
          disabled={rankBusy || props.rows.length < 2}
          title={anyRunning ? "Some agents are still running" : undefined}
          onClick={() => void rank()}
        >
          {rankBusy ? "Ranking…" : ranking ? "Rank again" : "Rank"}
        </button>
        {verifyError ? (
          <span role="alert" className="hint is-danger">
            {verifyError}
          </span>
        ) : null}
        {ranking ? (
          <span className="hint">
            {ranking.source === "model"
              ? "Ranked by evidence (tests, lint/typecheck, scope); a model broke ties and wrote the reasons."
              : "Suggested from evidence: tests pass, green lint/typecheck, in scope, then smaller diff and lower cost."}
          </span>
        ) : null}
        {rankError ? <span className="hint is-danger">{rankError}</span> : null}
      </div>
      {stuck ? props.noFix : null}
      <div className="workers-compare-cols" role="list">
        {rows.map((row) => {
          const status = props.statusOf(row);
          const testState = attemptTests(row, verification);
          const tests = compareTestsLabel({ tests: testState });
          const entry = ranks.get(row.id);
          const verified = verification.find((result) => result.id === row.id);
          const files = row.files ?? [];
          const running = row.status === "running";
          const changed = attemptHasChanges(row);
          const isRecommended = recommended?.id === row.id;
          const disabled = running || verifying || Boolean(props.busy);
          return (
            <section
              key={row.id}
              role="listitem"
              className={`workers-board-card workers-compare-col${isRecommended ? " is-smallest" : ""}${changed ? "" : " is-empty"}`}
              aria-label={`Attempt ${row.role}`}
            >
              <header>
                <span className="workers-board-role" title={`Attempt ${row.role}`}>
                  #{row.role}
                </span>
                <span className="workers-board-agent">
                  {props.providerName(row.providerId)}
                  <span className="hint"> · {row.model}</span>
                </span>
                {isRecommended ? (
                  <span
                    className="pill workers-compare-rank"
                    title={
                      ranking?.source === "heuristic"
                        ? "Suggested from the evidence below"
                        : "Ranked first"
                    }
                  >
                    Recommended
                  </span>
                ) : null}
              </header>
              {entry?.reason ? <p className="workers-compare-reason">{entry.reason}</p> : null}
              {entry?.evidence?.length && ranking?.source === "model" ? (
                <ul className="workers-compare-evidence" aria-label="Evidence">
                  {entry.evidence.map((item) => (
                    <li key={item} className="hint">
                      {item}
                    </li>
                  ))}
                </ul>
              ) : null}
              <dl className="workers-compare-facts">
                <dt>Status</dt>
                <dd
                  className={`workers-board-status is-${status.toLowerCase().replace(/\s+/g, "-")}`}
                >
                  {status}
                </dd>
                <dt>Diff</dt>
                <dd className="workers-board-stat">
                  {changed ? (
                    <>
                      <span>{row.stat.files} files</span>
                      <span className="is-add">+{row.stat.insertions}</span>
                      <span className="is-del">−{row.stat.deletions}</span>
                    </>
                  ) : (
                    <span>No changes</span>
                  )}
                </dd>
                <dt>Tests</dt>
                <dd
                  className={`workers-compare-tests is-${tests.tone}`}
                  title={
                    verified
                      ? verified.checks.find((check) => check.step === "test")?.command
                      : row.testCommand
                  }
                >
                  {tests.text}
                  {verified?.checks.some(
                    (check) => check.step === "test" && check.status !== "skipped",
                  )
                    ? " (re-run)"
                    : ""}
                </dd>
                <dt>Time</dt>
                <dd>{compareTimeLabel(row)}</dd>
                <dt>Cost</dt>
                <dd>{compareCostLabel(row)}</dd>
                {compareRecordLabel(row) ? (
                  <>
                    <dt>Record</dt>
                    <dd title="Earlier races on this checkout, for this provider and model">
                      {compareRecordLabel(row)}
                    </dd>
                  </>
                ) : null}
                {row.verdict ? (
                  <>
                    <dt>Review</dt>
                    <dd
                      className={`workers-compare-tests is-${verdictTone(row.verdict) === "ok" ? "ok" : "danger"}`}
                      title={row.verdict.reasons.join("\n") || undefined}
                    >
                      {verdictLabel(row.verdict)}
                    </dd>
                  </>
                ) : null}
              </dl>
              {row.branch ? (
                <code className="workers-board-branch" title={row.worktreePath}>
                  {row.branch}
                </code>
              ) : null}
              {verified?.reason ? <p className="hint">{verified.reason}</p> : null}
              {verified?.checks.map((check) => (
                <details key={check.step}>
                  <summary>
                    {check.step} · {check.status}
                  </summary>
                  {check.command ? <code>{check.command}</code> : null}
                  {check.failedTests?.length ? (
                    <ul>
                      {check.failedTests.map((test) => (
                        <li key={test}>{test}</li>
                      ))}
                    </ul>
                  ) : null}
                  {check.output ? <pre className="artifact-diff">{check.output}</pre> : null}
                </details>
              ))}
              {row.error ? <p className="hint is-danger">{row.error}</p> : null}
              {files.length ? (
                <ul className="workers-compare-files" aria-label="Changed files">
                  {files.slice(0, FILES_SHOWN).map((path) => (
                    <li key={path}>
                      <code title={path}>{path}</code>
                    </li>
                  ))}
                  {files.length > FILES_SHOWN ? (
                    <li className="hint">+{files.length - FILES_SHOWN} more</li>
                  ) : null}
                </ul>
              ) : (
                <p className="hint">
                  {running ? "No changed files yet." : "This attempt changed no files."}
                </p>
              )}
              <div className="workers-board-actions">
                {changed ? (
                  <button
                    type="button"
                    className={`btn small${isRecommended ? " primary" : ""}`}
                    disabled={disabled}
                    title={running ? "Wait for the agent to finish or stop it" : undefined}
                    onClick={() => props.onPick(row)}
                  >
                    {props.busy === `${row.id}:Merge` ? "Merging…" : "Pick this one"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn small ghost"
                  aria-expanded={props.openDiff === row.id}
                  onClick={() => props.onToggleDiff(row.id)}
                >
                  {props.openDiff === row.id ? "Hide diff" : "Diff"}
                </button>
                {props.onOpen ? (
                  <button
                    type="button"
                    className="btn small ghost"
                    title="Open this attempt's chat"
                    onClick={() => props.onOpen!(row)}
                  >
                    Open
                  </button>
                ) : null}
                {props.onOpenPr || props.onDiscard ? (
                  <OverflowMenu
                    title={`More for attempt ${row.role}`}
                    ariaLabel={`More actions for attempt ${row.role}`}
                  >
                    {props.onOpenPr && changed ? (
                      <MenuItem
                        disabled={running || Boolean(props.busy)}
                        onClick={() => props.onOpenPr!(row)}
                      >
                        {props.busy === `${row.id}:Open PR` ? "Asking…" : "Open PR"}
                      </MenuItem>
                    ) : null}
                    {props.onDiscard ? (
                      <MenuItem
                        danger
                        disabled={Boolean(props.busy)}
                        onClick={() => props.onDiscard!(row)}
                      >
                        Discard
                      </MenuItem>
                    ) : null}
                  </OverflowMenu>
                ) : null}
              </div>
              {props.openDiff === row.id ? <DiffBlock diff={props.diffs[row.id] ?? ""} /> : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
