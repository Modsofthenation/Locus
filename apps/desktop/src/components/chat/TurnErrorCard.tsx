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
  onRetry,
  onSwitchModel,
  onOpenSettings,
}: {
  info: TurnErrorInfo;
  raw: string;
  /** Actions only on the latest failure of a finished turn. */
  onRetry?: () => void;
  onSwitchModel?: () => void;
  onOpenSettings?: (tab: SettingsTab) => void;
}) {
  const locusBudget = info.kind === "budget" && isLocusBudget(raw);
  const actions = onRetry || onSwitchModel || onOpenSettings;
  return (
    <div className="bubble turn-error-card" data-testid="turn-error-card" data-kind={info.kind}>
      <strong className="turn-error-title">{info.title}</strong>
      <p className="turn-error-hint">{info.hint}</p>
      {actions ? (
        <div className="turn-error-actions">
          {onRetry ? (
            <button type="button" className="btn small" onClick={onRetry}>
              Retry
            </button>
          ) : null}
          {onSwitchModel ? (
            <button type="button" className="btn small ghost" onClick={onSwitchModel}>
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
