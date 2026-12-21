import { withRiskConfirm } from "@/lib/riskGate";
import {
  compareGroup,
  comparePeer,
  isSampleSession,
  isWorkerCompare,
  type AgentSession,
} from "@locus/shared";
import { useStore } from "@/state/store";
import { pickCompareWinner } from "@/lib/compare";
import { pendingApprovals, sessionNeedsYou } from "@/lib/mobileShell";
import { api } from "@/lib/api";
import { askAlert } from "@/lib/dialog";
import { showErrorNotice, showUndoNotice } from "@/lib/notice";
import { useEffect, useState } from "react";
import { WorkersBoard } from "@/components/workers/WorkersBoard";
import { MenuItem, OverflowMenu } from "@/components/layout/OverflowMenu";

const RACE_SHOWN_KEY = "locus.sampleRaceShown";

/** A sample race whose racers have all answered and stopped: time to pick a winner. */
export function sampleRaceFinished(parent: AgentSession, members: AgentSession[]): boolean {
  return (
    parent.compare?.role === "parent" &&
    isSampleSession(parent) &&
    members.length >= 2 &&
    members.every(
      (row) =>
        row.status !== "running" &&
        row.status !== "provisioning" &&
        row.messages.some((m) => m.role === "assistant"),
    )
  );
}

function raceShown(id: string): boolean {
  try {
    return (JSON.parse(window.localStorage.getItem(RACE_SHOWN_KEY) ?? "[]") as string[]).includes(
      id,
    );
  } catch {
    return false;
  }
}

function markRaceShown(id: string) {
  try {
    const seen = JSON.parse(window.localStorage.getItem(RACE_SHOWN_KEY) ?? "[]") as string[];
    window.localStorage.setItem(RACE_SHOWN_KEY, JSON.stringify([...seen, id].slice(-20)));
  } catch {
    /* private mode: Compare may open again next time */
  }
}

/** Tool approvals one click may grant across a race: not questions that need an answer. */
function bulkApprovals(members: AgentSession[]) {
  return pendingApprovals(members).filter(
    (row) => row.call.name !== "ask_user" && row.call.name !== "request_integration",
  );
}

function attemptStatus(member: AgentSession): string {
  if (sessionNeedsYou(member)) return "needs you";
  if (member.status === "running" || member.status === "provisioning") return "running";
  if (member.status === "error" || member.error) return "error";
  return member.messages.some((m) => m.role === "assistant") ? "done" : member.status;
}

async function showAllDiffs(id: string) {
  const rows = await api.workerDiffs(id);
  const text = rows
    .map((row) => `## Attempt ${row.role} ${row.branch ?? ""}\n${row.diff || "(no changes)"}`)
    .join("\n\n");
  await askAlert({ title: "Attempt diffs", body: text.slice(0, 4000) || "No diffs yet" });
}

export function CompareBanner({ session }: { session: AgentSession }) {
  const { state, dispatch } = useStore();
  const members = compareGroup(session, state.sessions);
  const peer = comparePeer(session, state.sessions);
  const [boardOpen, setBoardOpen] = useState(false);
  const [approving, setApproving] = useState(false);
  /** Files this attempt changed, read when its ⋯ menu opens; Merge needs at least one. */
  const [changedFiles, setChangedFiles] = useState<number | null>(null);
  const parentId = session.compare?.role === "parent" ? session.id : session.compare?.parentId;
  const parent =
    session.compare?.role === "parent"
      ? session
      : state.sessions.find((row) => row.id === parentId);
  const raceDone = parent ? sampleRaceFinished(parent, members) : false;
  // A sample race ends where the point of it is: Compare, once, when the last racer stops.
  useEffect(() => {
    if (!raceDone || !parent || raceShown(parent.id)) return;
    markRaceShown(parent.id);
    setBoardOpen(true);
  }, [raceDone, parent]);
  useEffect(() => setChangedFiles(null), [session.id]);
  const board = boardOpen ? (
    <WorkersBoard session={session} onClose={() => setBoardOpen(false)} />
  ) : null;

  async function keep(winner: AgentSession, losers: AgentSession[]) {
    try {
      const kept = await pickCompareWinner(winner, ...losers);
      const archived = losers.filter((row) => row.id !== winner.id);
      for (const loser of archived) {
        dispatch({ type: "session", session: { ...loser, archived: true, compare: undefined } });
      }
      dispatch({ type: "session", session: kept });
      dispatch({ type: "select", id: kept.id });
      if (archived.length) {
        showUndoNotice(
          archived.length === 1
            ? `Archived ${archived[0]!.title}`
            : `Archived ${archived.length} chats`,
          () => {
            void (async () => {
              for (const loser of archived) {
                try {
                  const restored = await api.patchSession(loser.id, {
                    archived: false,
                    compare: loser.compare ?? null,
                  });
                  dispatch({ type: "session", session: restored });
                } catch {
                  dispatch({ type: "session", session: { ...loser, archived: false } });
                }
              }
            })();
          },
        );
      }
    } catch {
      /* stay in compare */
    }
  }

  async function approveAll(rows: ReturnType<typeof bulkApprovals>) {
    setApproving(true);
    try {
      for (const row of rows) {
        const updated = await api.resolveApproval(row.sessionId, row.call.id, "approved");
        dispatch({ type: "session", session: updated });
      }
    } catch (err) {
      showErrorNotice(err, "Could not approve");
    } finally {
      setApproving(false);
    }
  }

  function mergeIntoParent() {
    void withRiskConfirm((approveRisk) =>
      api.mergeWorker(session.compare!.parentId!, session.id, { approveRisk }),
    )
      .then((merged) => {
        dispatch({ type: "session", session: merged });
        dispatch({ type: "select", id: merged.id });
      })
      .catch((err: unknown) =>
        askAlert({
          title: "Merge",
          body: err instanceof Error ? err.message : "Merge failed",
        }),
      );
  }

  if (isWorkerCompare(session.compare) && members.length >= 2) {
    const isParent = session.compare?.role === "parent";
    const sample = parent ? isSampleSession(parent) : isSampleSession(session);
    const approvals = bulkApprovals(members);
    const waiting = new Set(approvals.map((row) => row.sessionId)).size;
    const childParentId = isParent ? undefined : session.compare?.parentId;
    return (
      <div className="compare-banner" role="group" aria-label="Parallel attempts">
        <span className="compare-label">
          {sample ? (raceDone ? "Race finished" : "Racing") : "Attempts"}
        </span>
        {members.map((member) => {
          const status = attemptStatus(member);
          return (
            <button
              key={member.id}
              type="button"
              className={`btn small ${member.id === session.id ? "primary" : ""}`}
              aria-pressed={member.id === session.id}
              aria-label={`Attempt ${member.compare?.role ?? "?"} · ${member.model}: ${status}`}
              title={`Attempt ${member.compare?.role ?? "?"} · ${member.model}`}
              onClick={() => dispatch({ type: "select", id: member.id })}
            >
              {member.compare?.role ?? "?"}
              <span className={`compare-worker-status is-${status.replace(/\s+/g, "-")}`}>
                {status}
              </span>
            </button>
          );
        })}
        <span className="compare-spacer" />
        {waiting >= 2 ? (
          <button
            type="button"
            className="btn small"
            disabled={approving}
            title={approvals
              .map((row) => {
                const command = row.call.arguments?.command;
                return `${row.title}: ${row.call.name}${typeof command === "string" ? ` ${command}` : ""}`;
              })
              .join("\n")}
            onClick={() => void approveAll(approvals)}
          >
            {approving ? "Approving…" : `Approve for all attempts (${approvals.length})`}
          </button>
        ) : null}
        {isParent || childParentId ? (
          <button type="button" className="btn small primary" onClick={() => setBoardOpen(true)}>
            Compare &amp; pick
          </button>
        ) : null}
        <OverflowMenu
          title="More attempt actions"
          ariaLabel="More attempt actions"
          onOpen={() => {
            if (!childParentId) return;
            void api
              .workerBoard(childParentId)
              .then((rows) =>
                setChangedFiles(rows.find((row) => row.id === session.id)?.stat.files ?? 0),
              )
              .catch(() => setChangedFiles(0));
          }}
        >
          {childParentId ? (
            <MenuItem onClick={() => dispatch({ type: "select", id: childParentId })}>
              Back to the original chat
            </MenuItem>
          ) : null}
          {childParentId && changedFiles ? (
            <MenuItem onClick={mergeIntoParent}>Merge this attempt into the original chat</MenuItem>
          ) : null}
          {isParent ? null : (
            <MenuItem
              title="Archive the other attempts and keep chatting here"
              onClick={() =>
                void keep(
                  session,
                  members.filter((row) => row.id !== session.id),
                )
              }
            >
              Keep only this attempt
            </MenuItem>
          )}
          <MenuItem onClick={() => void showAllDiffs(session.id)}>Show all diffs</MenuItem>
        </OverflowMenu>
        {board}
      </div>
    );
  }

  if (!peer) return null;

  const selfRole = session.compare?.role ?? "A";
  const peerRole = peer.compare?.role ?? "B";

  return (
    <div className="compare-banner" role="group" aria-label="A/B compare">
      <span className="compare-label">A/B</span>
      <button
        type="button"
        className={`btn small ${selfRole === "A" ? "primary" : ""}`}
        aria-pressed={selfRole === "A"}
        onClick={() => dispatch({ type: "select", id: selfRole === "A" ? session.id : peer.id })}
      >
        A · {selfRole === "A" ? session.model : peer.model}
      </button>
      <button
        type="button"
        className={`btn small ${selfRole === "B" ? "primary" : ""}`}
        aria-pressed={selfRole === "B"}
        onClick={() => dispatch({ type: "select", id: selfRole === "B" ? session.id : peer.id })}
      >
        B · {selfRole === "B" ? session.model : peer.model}
      </button>
      <span className="compare-spacer" />
      <button type="button" className="btn small" onClick={() => void keep(session, [peer])}>
        Keep {selfRole}
      </button>
      <button type="button" className="btn small" onClick={() => void keep(peer, [session])}>
        Keep {peerRole}
      </button>
      <button
        type="button"
        className="btn small ghost"
        onClick={() => void showAllDiffs(session.id)}
      >
        Diffs
      </button>
    </div>
  );
}
