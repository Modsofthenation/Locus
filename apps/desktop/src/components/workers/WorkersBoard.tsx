import { withRiskConfirm } from "@/lib/riskGate";
import type { AgentSession, FirstRunReport, WorkerBoardRow } from "@locus/shared";
import { compareGroup, formatAttemptDuration, isSampleSession } from "@locus/shared";
import { useCallback, useEffect, useState } from "react";
import { BrainPickSuggestions } from "@/components/brain/BrainPickSuggestions";
import { Modal } from "@/components/layout/Modal";
import { api } from "@/lib/api";
import { askConfirm } from "@/lib/dialog";
import { sessionNeedsYou } from "@/lib/mobileShell";
import { discardOthersTitle, mergedPullRequestPrompt, otherAttempts } from "@/lib/workerCompare";
import { useStore } from "@/state/store";
import { NoAttemptFixed } from "./NoAttemptFixed";
import { WorkersCompare } from "./WorkersCompare";
import "./workers.css";

const REFRESH_MS = 4000;

export const OPEN_PR_PROMPT =
  "Commit any remaining changes on your branch, push the branch, and open a pull request against the base branch. Reply with the PR link.";

/** Kept for callers: Board and Compare are one view now, so both open the same cards. */
export type WorkersBoardView = "board" | "compare";

function statusLabel(row: WorkerBoardRow, session?: AgentSession): string {
  if (session && sessionNeedsYou(session)) return "Needs you";
  if (row.status === "running") return "Running";
  if (row.status === "error") return "Error";
  return row.status === "idle" ? "Done" : row.status;
}

/**
 * Side-by-side review of parallel attempts: one card each with the evidence (status, diff,
 * tests, time, cost), and Pick this one / Diff / Open, with Open PR and Discard under ⋯.
 * Picking merges the attempt and offers to discard the rest.
 */
export function WorkersBoard({
  session,
  onClose,
}: {
  session: AgentSession;
  onClose: () => void;
  /** Ignored: Board and Compare are one view. Kept so existing callers still type-check. */
  initialView?: WorkersBoardView;
}) {
  const { state, dispatch } = useStore();
  const parentId =
    session.compare?.role === "parent" ? session.id : (session.compare?.parentId ?? session.id);
  const [rows, setRows] = useState<WorkerBoardRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  /** The attempt just picked, with the race it won; offers a PR carrying the comparison. */
  const [picked, setPicked] = useState<{ row: WorkerBoardRow; all: WorkerBoardRow[] } | null>(null);
  const [prAsked, setPrAsked] = useState(false);
  const [firstRun, setFirstRun] = useState<FirstRunReport | null>(null);

  const refresh = useCallback(async () => {
    try {
      setRows(await api.workerBoard(parentId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load agents");
    }
  }, [parentId]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const sessionsById = new Map(state.sessions.map((row) => [row.id, row]));
  const members = compareGroup(sessionsById.get(parentId) ?? session, state.sessions);
  const providerName = (id: string) => state.config?.providers.find((p) => p.id === id)?.name ?? id;

  /** Run one action with busy/error bookkeeping. False when it threw. */
  async function act(id: string, label: string, work: () => Promise<void>): Promise<boolean> {
    setBusy(`${id}:${label}`);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed`);
      return false;
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  function merge(row: WorkerBoardRow): Promise<boolean> {
    return act(row.id, "Merge", async () => {
      const parent = await withRiskConfirm((approveRisk) =>
        api.mergeWorker(parentId, row.id, { approveRisk }),
      );
      dispatch({ type: "session", session: parent });
    });
  }

  function discardNow(row: WorkerBoardRow): Promise<boolean> {
    return act(row.id, "Discard", async () => {
      await api.discardWorker(row.id);
      dispatch({ type: "deleted", id: row.id });
    });
  }

  async function discard(row: WorkerBoardRow) {
    const ok = await askConfirm({
      title: `Discard attempt ${row.role}?`,
      body: row.worktreePath
        ? `Stops the agent and deletes its worktree and branch ${row.branch ?? ""}. Uncommitted and unmerged work is lost.`
        : "Stops the agent and deletes its chat and container.",
      confirmLabel: "Discard",
      danger: true,
    });
    if (ok) await discardNow(row);
  }

  /** Merge one attempt, then offer to discard the rest in one confirm. */
  async function pick(row: WorkerBoardRow, all: WorkerBoardRow[]) {
    if (!(await merge(row))) return;
    setPicked({ row, all });
    setPrAsked(false);
    if (isSampleSession(state.sessions.find((s) => s.id === parentId) ?? session)) {
      void api
        .firstRun()
        .then(setFirstRun)
        .catch(() => undefined);
    }
    const others = otherAttempts(all, row.id);
    if (!others.length) return;
    const ok = await askConfirm({
      title: discardOthersTitle(others.length),
      body: `Merged ${row.role}. Discarding stops ${others.map((o) => o.role).join(", ")} and deletes their worktrees and branches. Unmerged work is lost.`,
      confirmLabel: "Discard",
      danger: true,
    });
    if (!ok) return;
    for (const other of others) await discardNow(other);
  }

  async function toggleDiff(id: string) {
    if (open === id) {
      setOpen(null);
      return;
    }
    setOpen(id);
    try {
      const all = await api.workerDiffs(parentId);
      setDiffs(Object.fromEntries(all.map((row) => [row.id, row.diff])));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load diffs");
    }
  }

  async function discardAll(all: WorkerBoardRow[]) {
    if (!all.length) return;
    const ok = await askConfirm({
      title: all.length === 1 ? "Discard the attempt?" : `Discard all ${all.length} attempts?`,
      body: "Stops the agents and deletes their worktrees and branches. Unmerged work is lost.",
      confirmLabel: "Discard",
      danger: true,
    });
    if (!ok) return;
    for (const row of all) await discardNow(row);
  }

  const list = rows ?? [];
  const parentSession = sessionsById.get(parentId) ?? session;
  const sample = isSampleSession(parentSession);
  const openChat = (id: string) => {
    dispatch({ type: "select", id });
    onClose();
  };

  return (
    <Modal titleId="workers-board-title" className="workers-board-modal" onClose={onClose}>
      <div className="workers-compare-head">
        <h2 id="workers-board-title">Compare attempts</h2>
      </div>
      <p className="modal-lead">
        {`Each attempt works on its own branch${list.some((row) => row.worktreePath) ? " in a separate git worktree" : ""}. Pick one to merge into the base checkout; you can discard the rest.`}
      </p>
      {error ? <p className="scrim-note is-danger">{error}</p> : null}
      {picked ? (
        <div className="workers-compare-bar" role="status" data-testid="workers-picked">
          <span className="hint">
            {prAsked
              ? `Asked the agent to open a pull request for attempt ${picked.row.role}.`
              : `Merged attempt ${picked.row.role}. Open a pull request with this comparison in its description?`}
          </span>
          {firstRun?.totalMs !== undefined ? (
            <span className="hint" data-testid="first-run-time">
              First run to merged fix: {formatAttemptDuration(firstRun.totalMs)} (target under{" "}
              {formatAttemptDuration(firstRun.targetMs)}).
            </span>
          ) : null}
          {prAsked ? null : (
            <button
              type="button"
              className="btn small primary"
              disabled={Boolean(busy)}
              onClick={() =>
                void act(parentId, "Open PR", async () => {
                  await api.chat(
                    parentId,
                    mergedPullRequestPrompt(picked.row, picked.all, providerName),
                  );
                  setPrAsked(true);
                })
              }
            >
              {busy === `${parentId}:Open PR` ? "Asking…" : "Open pull request"}
            </button>
          )}
        </div>
      ) : null}
      {picked ? <BrainPickSuggestions sessionId={picked.row.id} /> : null}
      {rows === null ? <p className="hint">Loading…</p> : null}
      <WorkersCompare
        parentId={parentId}
        rows={list}
        providerName={providerName}
        statusOf={(row) => statusLabel(row, sessionsById.get(row.id))}
        busy={busy}
        openDiff={open}
        diffs={diffs}
        onToggleDiff={(id) => void toggleDiff(id)}
        onPick={(row) => void pick(row, list)}
        onOpen={(row) => openChat(row.id)}
        onOpenPr={(row) =>
          void act(row.id, "Open PR", async () => {
            await api.chat(row.id, OPEN_PR_PROMPT);
          })
        }
        onDiscard={(row) => void discard(row)}
        autoVerify={sample}
        noFix={
          picked ? null : (
            <NoAttemptFixed
              rows={list}
              sample={sample}
              busy={Boolean(busy)}
              onBack={() => openChat(parentId)}
              onDiscardAll={() => void discardAll(list)}
              onStarted={onClose}
            />
          )
        }
      />
      {members.length === 0 && rows?.length === 0 ? (
        <p className="hint">No parallel agents in this group any more.</p>
      ) : null}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
