import { useEffect, useState } from "react";
import { sessionDisplayName, type AgentSession } from "@locus/shared";
import { api } from "@/lib/api";
import { askConfirm } from "@/lib/dialog";
import { raceEvidence } from "@/lib/swarmReview";
import { WorkersBoard } from "../workers/WorkersBoard";
import { showErrorNotice } from "@/lib/notice";
import { formatSpend } from "@/lib/swarmMetrics";

export function SwarmRace({
  members,
  select,
  cost,
}: {
  members: AgentSession[];
  select: (id: string) => void;
  cost: (s: AgentSession) => number | undefined;
}) {
  const [compare, setCompare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [diffs, setDiffs] = useState<Array<{ id: string; diff: string }>>([]);
  const rows = members.map((s) => ({ s, ...raceEvidence(s) }));
  const first = Math.min(...rows.map((r) => r.first));
  const running = members.filter((s) => s.status === "running");
  const leader = members[0];
  const [watch, setWatch] = useState(false);
  const parent = leader?.compare?.parentId ?? leader?.id;
  useEffect(() => {
    if (!parent || !watch) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh(id: string) {
      try {
        const result = await api.workerDiffs(id);
        if (!active) return;
        setDiffs(result);
        timer = setTimeout(() => void refresh(id), 5000);
      } catch (e) {
        if (active) {
          setWatch(false);
          showErrorNotice(e, "Could not load changes");
        }
      }
    }
    void refresh(parent);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [watch, parent]);
  if (!leader) return <p>Start parallel attempts to see a race.</p>;
  async function stop() {
    if (
      !(await askConfirm({
        title: "Stop this race?",
        body:
          "Stop " + running.length + " running attempts in this group. Their files will remain.",
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      const results = await Promise.allSettled(running.map((s) => api.abortChat(s.id)));
      const failed = running.filter((_, i) => results[i]?.status === "rejected");
      if (failed.length) throw Error(failed.map(sessionDisplayName).join(", "));
    } catch (err) {
      showErrorNotice(err, "Some attempts could not be stopped");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="swarm-tools">
        <strong>Race · {members.length} attempts</strong>
        {leader.compare?.kind === "workers" && (
          <>
            <button onClick={() => setCompare(true)}>Compare attempts</button>
            <button aria-pressed={watch} onClick={() => setWatch(!watch)}>
              {watch ? "Pause diffs" : "Live diffs"}
            </button>
          </>
        )}
        <button disabled={!running.length || busy} onClick={() => void stop()}>
          Stop all attempts
        </button>
      </div>
      <div className="swarm-columns">
        {rows.map((r) => {
          const { s } = r;
          const usd = cost(s);
          const diff = diffs.find((d) => d.id === s.id)?.diff;
          return (
            <article key={s.id}>
              {/* Attempts share the race's title; the model is what tells them apart. */}
              <button title={sessionDisplayName(s)} onClick={() => select(s.id)}>
                {s.compare?.role && s.compare.role !== "parent" ? `#${s.compare.role} · ` : ""}
                {s.model || sessionDisplayName(s)}
              </button>
              <div>
                {s.status} · {r.paths.length} edited · {usd == null ? "Unpriced" : formatSpend(usd)}
              </div>
              <strong title={r.latest.command}>
                Tests · {r.latest.state === "none" ? "No result" : r.latest.state}
              </strong>
              {Number.isFinite(first) && first === r.first && <div>First passing test command</div>}
              {r.repeated.map(([cmd, n]) => (
                <div className="swarm-fault" key={cmd}>
                  {n} failures · {cmd}
                </div>
              ))}
              {s.taskList?.length ? (
                <div>
                  {s.taskList.filter((t) => t.status === "done").length}/{s.taskList.length} tasks
                  complete
                </div>
              ) : null}
              {r.paths.map((path) => (
                <div key={path}>{path}</div>
              ))}
              {diff?.trim() && diffs.some((d) => d.id !== s.id && d.diff === diff) && (
                <strong>Identical diff</strong>
              )}
              {diff !== undefined && (
                <details>
                  <summary>Changes</summary>
                  <pre>{diff || "No changes"}</pre>
                </details>
              )}
            </article>
          );
        })}
      </div>
      {compare && (
        <WorkersBoard session={leader} initialView="compare" onClose={() => setCompare(false)} />
      )}
    </>
  );
}
