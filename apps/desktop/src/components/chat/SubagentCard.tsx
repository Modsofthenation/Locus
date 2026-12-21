import { useSyncExternalStore } from "react";
import { clockNow, subscribeClock, formatToolDuration } from "@/lib/toolTiming";
import { ToolTiming } from "./ToolTiming";
import { agentLabel } from "@/lib/chatSubagents";
import { formatTokenCount, subagentStatusLabel, type SubagentLive } from "@locus/shared";
import { IconAgents, IconChevron } from "@/components/layout/Icons";

// Silence is a hint, never a timeout or an instruction to cancel work.
function ActivityAge({ at }: { at: string }) {
  const now = useSyncExternalStore(subscribeClock, clockNow, clockNow);
  const age = Math.max(0, now - Date.parse(at));
  if (!Number.isFinite(age)) return <>Running</>;
  const label = age >= 300_000 ? "Possibly stalled" : age >= 60_000 ? "Quiet" : "Running";
  return (
    <span title={at}>
      {label} · Last activity {formatToolDuration(age)} ago
    </span>
  );
}

export function SubagentStatus({ agent }: { agent: SubagentLive }) {
  if (agent.status === "running" && agent.providerCall?.lastActivityAt)
    return <ActivityAge at={agent.providerCall.lastActivityAt} />;
  return <>{subagentStatusLabel(agent.status)}</>;
}

export function SubagentCard({
  agent,
  onOpen,
}: {
  agent: SubagentLive;
  onOpen: (agent: SubagentLive) => void;
}) {
  const spend =
    (agent.inputTokens ?? 0) + (agent.outputTokens ?? 0) > 0
      ? `${formatTokenCount((agent.inputTokens ?? 0) + (agent.outputTokens ?? 0))} tok`
      : "";
  const preview = agent.lastLine?.trim() ?? "";
  return (
    <button
      type="button"
      className="subagent-card"
      data-testid="subagent-card"
      data-status={agent.status}
      onClick={() => onOpen(agent)}
    >
      <span className="subagent-card-icon" aria-hidden>
        <IconAgents />
      </span>
      <span className="subagent-card-copy">
        <strong>{agent.task}</strong>
        <span className="subagent-card-meta">
          {agentLabel(agent)}
          {agent.model ? ` · ${agent.model}` : ""}
          {" · "}
          <SubagentStatus agent={agent} />
          {agent.providerCall && agent.status !== "unknown" ? (
            <ToolTiming call={agent.providerCall} />
          ) : null}
          {spend ? ` · ${spend}` : ""}
          {preview ? ` · ${preview}` : ""}
        </span>
      </span>
      <IconChevron />
    </button>
  );
}

export function SubagentFold({
  agents,
  onOpen,
}: {
  agents?: SubagentLive[];
  onOpen: (agent: SubagentLive) => void;
}) {
  if (!agents?.length) return null;
  return (
    <div className="subagent-fold" data-testid="subagent-fold">
      {agents.map((row) => (
        <SubagentCard key={row.id} agent={row} onOpen={onOpen} />
      ))}
    </div>
  );
}
