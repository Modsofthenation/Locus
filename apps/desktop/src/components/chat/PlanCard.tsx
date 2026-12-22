import { useState } from "react";
import {
  acceptPlan,
  supportsOneShotCompletion,
  firstRunnableIndex,
  formatPlanRunPrompt,
  formatPlanStepPrompt,
  planPhase,
  startPlanRun,
  startPlanStepOnly,
  type AgentSession,
  type PlanItem,
  type SessionPlan,
} from "@locus/shared";
import { api } from "@/lib/api";
import { showNotice } from "@/lib/notice";
import { useStore } from "@/state/store";
import { IconTaskList, IconTaskDone, IconChevron, IconPlay } from "@/components/layout/Icons";
import { OverflowMenu, MenuItem, MenuSep } from "@/components/layout/OverflowMenu";

export function PlanCard({
  session,
  onStop,
  stopping,
}: {
  session: AgentSession;
  onStop?: () => void;
  stopping?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { state, dispatch } = useStore();
  const plan = session.plan;
  const turning = session.status === "running";
  const proposed = planPhase(plan) === "proposed";
  const [pinFrames, setPinFrames] = useState<{
    boardId: string;
    frames: { id: string; text?: string }[];
  } | null>(null);
  if (!plan || (!plan.items.length && !plan.files?.length && !plan.risks?.length)) return null;

  const locked = busy || turning;
  const included = plan.items.filter((item) => item.status !== "skipped");
  const done = included.filter((item) => item.status === "done").length;
  const complete = included.length > 0 && done === included.length;
  const running = turning && included.some((item) => item.status === "running");
  const tracking = running || done > 0;
  const provider = state.config?.providers.find((p) => p.id === session.providerId);
  const runnable = firstRunnableIndex(plan) >= 0;

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not update plan");
    } finally {
      setBusy(false);
    }
  }

  async function togglePause() {
    const updated = await api.patchSession(session.id, {
      pauseAfterRound: !session.pauseAfterRound,
    });
    dispatch({ type: "session", session: updated });
  }

  async function save(next: SessionPlan | null) {
    const updated = await api.patchSession(session.id, { plan: next });
    dispatch({ type: "session", session: updated });
  }

  async function accept() {
    const accepted = acceptPlan(plan!);
    await save(accepted);
  }

  async function pinToBoard() {
    const boardId = state.selectedBoardId ?? state.boards.find((row) => !row.archived)?.id;
    if (!boardId) {
      showNotice("Open or create a Board first, then pin the plan onto a frame.");
      return;
    }
    try {
      let board = state.boardDocuments[boardId] ?? (await api.board(boardId));
      const frames = board.objects.filter((row) => row.type === "frame");
      if (frames.length > 1) {
        setPinFrames({
          boardId,
          frames: frames.map((row) => ({ id: row.id, text: row.text })),
        });
        return;
      }
      let frameId: string | undefined = frames[0]?.id;
      if (!frameId) {
        board = await api.upsertBoardObjects(boardId, [
          {
            id: crypto.randomUUID(),
            type: "frame",
            x: 20,
            y: 20,
            w: 480,
            h: 360,
            text: "Plan",
          },
        ]);
        frameId = board.objects.find((row) => row.type === "frame")?.id;
      }
      if (!frameId) {
        showNotice("Could not find a frame on the board");
        return;
      }
      await commitPin(boardId, frameId);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not pin plan");
    }
  }

  async function commitPin(boardId: string, frameId: string) {
    try {
      const next = await api.pinBoardPlan(boardId, frameId, session.id);
      dispatch({ type: "board", board: next });
      dispatch({ type: "selectBoard", id: boardId });
      setPinFrames(null);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not pin plan");
    }
  }

  async function runStep(index: number) {
    const prepared = acceptPlan(startPlanStepOnly(plan!, index));
    const updated = await api.patchSession(session.id, { plan: prepared });
    dispatch({ type: "session", session: updated });
    await api.chat(session.id, formatPlanStepPrompt(prepared, index));
  }

  async function runFrom(fromIndex = 0) {
    if (firstRunnableIndex(plan!, fromIndex) < 0) return;
    const next = startPlanRun(acceptPlan(plan!), fromIndex);
    await save(next);
    await api.chat(session.id, formatPlanRunPrompt(next, fromIndex));
  }

  function updateStep(item: PlanItem, changes: Partial<PlanItem>) {
    const items = plan!.items.map((row) => (row.id === item.id ? { ...row, ...changes } : row));
    void perform(() => save({ ...plan!, items }));
  }

  function move(index: number, offset: number) {
    const items = [...plan!.items];
    items.splice(index + offset, 0, ...items.splice(index, 1));
    void perform(() => save({ ...plan!, items }));
  }

  return (
    <div className="plan-card" data-testid="plan-card">
      <button
        type="button"
        className="plan-card-head"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(!collapsed)}
      >
        <IconTaskList />
        <strong>
          {complete
            ? "Plan complete"
            : running
              ? "Implementing plan"
              : proposed
                ? "Proposed plan"
                : "Plan"}
        </strong>
        <span aria-live="polite">
          {tracking
            ? `${done} of ${included.length} complete`
            : `${plan.items.length} ${plan.items.length === 1 ? "step" : "steps"}`}
        </span>
        <IconChevron expanded={!collapsed} />
      </button>
      {tracking && <progress aria-label="Plan progress" value={done} max={included.length} />}
      {!collapsed && (
        <>
          <div className="plan-body">
            <ol>
              {plan.items.map((item, index) => {
                const skipped = item.status === "skipped";
                const finished = item.status === "done";
                const active = turning && item.status === "running";
                const toggle = () => updateStep(item, { status: skipped ? "pending" : "skipped" });
                return (
                  <li
                    key={item.id}
                    data-status={
                      active
                        ? "running"
                        : item.status === "running"
                          ? "pending"
                          : (item.status ?? "pending")
                    }
                  >
                    {finished || running ? (
                      <span
                        role="img"
                        aria-label={
                          finished
                            ? "Completed"
                            : active
                              ? "Running"
                              : skipped
                                ? "Skipped"
                                : "Pending"
                        }
                        className="plan-state"
                      >
                        {finished ? <IconTaskDone /> : skipped ? "−" : <span />}
                      </span>
                    ) : (
                      <input
                        type="checkbox"
                        aria-label={`Include step ${index + 1}`}
                        checked={!skipped}
                        disabled={locked}
                        onChange={toggle}
                      />
                    )}
                    <span className="plan-number">{String(index + 1).padStart(2, "0")}</span>
                    {editing === item.id && !locked ? (
                      <textarea
                        autoFocus
                        aria-label={`Step ${index + 1}`}
                        defaultValue={item.text}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing) return;
                          if (event.key === "Escape") {
                            event.stopPropagation();
                            event.currentTarget.value = item.text;
                            event.currentTarget.blur();
                          }
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            event.currentTarget.blur();
                          }
                        }}
                        onBlur={(event) => {
                          setEditing(undefined);
                          const text = event.currentTarget.value.trim();
                          if (text && text !== item.text) updateStep(item, { text });
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="plan-text"
                        disabled={locked}
                        title="Edit step"
                        onClick={() => setEditing(item.id)}
                      >
                        {item.text}
                      </button>
                    )}
                    {!turning && (
                      <OverflowMenu
                        title={`Actions for step ${index + 1}`}
                        disabled={locked}
                        align="right"
                      >
                        <MenuItem
                          testId={`plan-step-${index + 1}`}
                          disabled={locked || skipped}
                          onClick={() => void perform(() => runStep(index))}
                        >
                          Run this step
                        </MenuItem>
                        <MenuItem
                          testId={`plan-from-${index + 1}`}
                          disabled={locked || skipped || firstRunnableIndex(plan, index) < 0}
                          onClick={() => void perform(() => runFrom(index))}
                        >
                          Run from here
                        </MenuItem>
                        <MenuSep />
                        {/* The menu restores focus to its trigger in a microtask. */}
                        <MenuItem onClick={() => queueMicrotask(() => setEditing(item.id))}>
                          Edit step
                        </MenuItem>
                        {!finished && (
                          <MenuItem onClick={toggle}>
                            {skipped ? "Include step" : "Skip step"}
                          </MenuItem>
                        )}
                        <MenuItem disabled={!index} onClick={() => move(index, -1)}>
                          Move up
                        </MenuItem>
                        <MenuItem
                          disabled={index === plan.items.length - 1}
                          onClick={() => move(index, 1)}
                        >
                          Move down
                        </MenuItem>
                      </OverflowMenu>
                    )}
                  </li>
                );
              })}
            </ol>
            {plan.files?.length ? (
              <div className="plan-meta" data-testid="plan-files">
                <h3>Files</h3>
                <ul>
                  {plan.files.map((file) => (
                    <li key={file}>{file}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {plan.risks?.length ? (
              <div className="plan-meta" data-testid="plan-risks">
                <h3>Risks</h3>
                <ul>
                  {plan.risks.map((risk) => (
                    <li key={risk}>{risk}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          {pinFrames ? (
            <div className="plan-pin-frames" data-testid="plan-pin-frames">
              <p className="hint">Pin onto which frame?</p>
              <span className="row">
                {pinFrames.frames.map((frame) => (
                  <button
                    key={frame.id}
                    type="button"
                    className="btn small"
                    onClick={() => void commitPin(pinFrames.boardId, frame.id)}
                  >
                    {frame.text || "Frame"}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => setPinFrames(null)}
                >
                  Cancel
                </button>
              </span>
            </div>
          ) : null}

          <div className="plan-footer">
            {!tracking && (
              <span>
                {included.length} of {plan.items.length} selected
              </span>
            )}
            {running ? (
              <>
                {provider && supportsOneShotCompletion(provider) && (
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={busy || stopping}
                    onClick={() => void perform(togglePause)}
                  >
                    {session.pauseAfterRound ? "Resume" : "Pause after round"}
                  </button>
                )}
                {onStop && (
                  <button type="button" className="btn small" disabled={stopping} onClick={onStop}>
                    Stop
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn small ghost"
                  disabled={locked}
                  onClick={() => void pinToBoard()}
                >
                  Pin to Board
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  disabled={locked}
                  onClick={() => void perform(() => save(null))}
                >
                  Dismiss
                </button>
                {proposed && (
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={locked}
                    onClick={() => void perform(accept)}
                  >
                    Accept
                  </button>
                )}
                {!complete && (
                  <button
                    type="button"
                    className="btn small primary"
                    disabled={locked || !runnable}
                    onClick={() => void perform(() => runFrom())}
                  >
                    <IconPlay />
                    Run plan
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
