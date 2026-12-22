import {
  DESIGN_AUDIT_KIND_LABELS,
  summarizeDesignAudit,
  type DesignAuditIssue,
} from "@locus/shared";

/** Design checks for the canvas: contrast, alt text, labels, tap targets, overflow. */
export function DesignChecksPanel(props: {
  issues: DesignAuditIssue[] | null;
  running: boolean;
  viewportLabel: string;
  minTarget: number;
  onRun: () => void;
  onFocus: (issue: DesignAuditIssue) => void;
  onAskAgent: () => void;
}) {
  const issues = props.issues;
  const summary = issues ? summarizeDesignAudit(issues) : null;
  const sorted = issues
    ? [...issues].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1))
    : [];
  return (
    <section className="design-side-section" aria-label="Design checks">
      <div className="design-side-head">
        <span>Checks</span>
        <span className="meta">
          {props.running
            ? "Checking…"
            : summary
              ? `${summary.errors} error${summary.errors === 1 ? "" : "s"} · ${summary.warnings} warning${summary.warnings === 1 ? "" : "s"}`
              : "Not run yet"}
        </span>
      </div>
      <p className="hint">
        {props.viewportLabel} · tap targets ≥ {props.minTarget}px · WCAG AA contrast. The agent gets
        the same list after each Playwright check.
      </p>
      <div className="design-side-actions">
        <button type="button" className="btn small" disabled={props.running} onClick={props.onRun}>
          {props.running ? "Checking…" : "Run checks"}
        </button>
        <button
          type="button"
          className="btn small ghost"
          disabled={props.running || !sorted.length}
          onClick={props.onAskAgent}
        >
          Ask agent to fix
        </button>
      </div>
      {issues && !issues.length ? (
        <p className="design-checks-clean" role="status">
          No contrast, label, tap-target, or overflow issues found.
        </p>
      ) : null}
      {sorted.length ? (
        <ul className="design-check-list">
          {sorted.map((issue, index) => (
            <li key={`${issue.kind}-${issue.selector}-${index}`}>
              <button
                type="button"
                className={`design-check is-${issue.severity}`}
                title={issue.selector === "html" ? undefined : "Show on the canvas"}
                onClick={() => props.onFocus(issue)}
              >
                <span className="design-check-kind">{DESIGN_AUDIT_KIND_LABELS[issue.kind]}</span>
                <span className="design-check-msg">{issue.message}</span>
                {issue.selector !== "html" ? <code>{issue.selector}</code> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
