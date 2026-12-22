import { useContext, useState, useEffect } from "react";
import { ConversationContext } from "./ConversationControls";
import { retryDelay } from "@/lib/turnError";
import type { TurnErrorInfo } from "@/lib/turnError";
import type { SettingsTab } from "@/lib/settingsNav";

/** Locus' own daily budget stop (not a provider quota): its settings live under Advanced. */
function isLocusBudget(raw: string): boolean {
  return /^Budget reached:/i.test(raw.trim()) || /spend cap \(\$/i.test(raw);
}

/** A failed turn explained in plain words, with next steps and the raw error on demand. */
export function TurnErrorCard({
  info,
  raw,
  createdAt,
  onRetry,
  onSwitchModel,
  onOpenSettings,
}: {
  info: TurnErrorInfo;
  raw: string;
  createdAt?: string;
  /** Actions only on the latest failure of a finished turn. */
  onRetry?: () => void;
  onSwitchModel?: () => void;
  onOpenSettings?: (tab: SettingsTab) => void;
}) {
  const controls = useContext(ConversationContext);
  const delay = info.kind === "rate_limit" ? retryDelay(raw) : 0;
  const until = delay && createdAt ? Date.parse(createdAt) + delay * 1000 : 0;
  const [now, tick] = useState(Date.now);
  const [scheduled, schedule] = useState<number>();
  useEffect(() => {
    if (scheduled === undefined) return;
    if (!onRetry || scheduled !== until) {
      schedule(undefined);
      return;
    }
    if (now >= scheduled) {
      schedule(undefined);
      onRetry();
    }
  }, [now, scheduled, until, onRetry]);
  const waiting = !!onRetry && until > now;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting, until]);
  const locusBudget = info.kind === "budget" && isLocusBudget(raw);
  const actions = onRetry || onSwitchModel || onOpenSettings;
  return (
    <div className="bubble turn-error-card" data-testid="turn-error-card" data-kind={info.kind}>
      <strong className="turn-error-title">{info.title}</strong>
      <p className="turn-error-hint">{info.hint}</p>
      {actions ? (
        <div className="turn-error-actions">
          {waiting && (
            <button
              className="btn small"
              type="button"
              title="Stays active while this error card is open. Rewind still requires confirmation."
              onClick={() => schedule(scheduled ? undefined : until)}
            >
              {scheduled ? "Cancel automatic retry" : "Retry automatically once"}
            </button>
          )}
          {onRetry ? (
            <button type="button" className="btn small" disabled={waiting} onClick={onRetry}>
              {waiting ? "Retry in " + Math.ceil((until - now) / 1000) + "s" : "Retry"}
            </button>
          ) : null}
          {controls && info.kind === "context" && (
            <button
              className="btn small"
              type="button"
              onClick={() => controls.open({ kind: "handover" })}
            >
              Prepare shorter handover
            </button>
          )}
          {controls && (info.kind === "network" || info.kind === "rate_limit") && (
            <button
              className="btn small"
              type="button"
              onClick={() =>
                controls.insert(
                  "Inspect the current workspace and previous results. Resume the interrupted task from the last successful step and verify the result. Avoid repeating completed actions.",
                )
              }
            >
              Draft resume request
            </button>
          )}
          {onSwitchModel ? (
            <button
              type="button"
              className="btn small ghost"
              onClick={() => {
                schedule(undefined);
                onSwitchModel();
              }}
            >
              Switch model
            </button>
          ) : null}
          {onOpenSettings ? (
            <button
              type="button"
              className="btn small ghost"
              onClick={() => onOpenSettings(locusBudget ? "advanced" : "providers")}
            >
              {locusBudget ? "Open budget settings" : "Open provider settings"}
            </button>
          ) : null}
        </div>
      ) : null}
      <details className="turn-error-detail">
        <summary>Details</summary>
        <pre>{raw}</pre>
      </details>
    </div>
  );
}
