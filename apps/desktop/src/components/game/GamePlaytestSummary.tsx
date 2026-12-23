import { summarizePlaytest } from "@locus/shared";

export function GamePlaytestSummary(props: {
  report: string;
  fixing: boolean;
  onFix: () => void;
  onDismiss: () => void;
}) {
  const summary = summarizePlaytest(props.report);
  return (
    <div className={`game-playtest ${summary.ok ? "is-ok" : "is-bad"}`} role="status">
      <strong>{summary.headline}</strong>
      {summary.points.length ? (
        <ul>
          {summary.points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      ) : null}
      <div className="control-cluster">
        {summary.ok || summary.notRun ? null : (
          <button type="button" className="btn small" disabled={props.fixing} onClick={props.onFix}>
            Fix it
          </button>
        )}
        <button type="button" className="btn small ghost" onClick={props.onDismiss}>
          Dismiss
        </button>
      </div>
      <details>
        <summary>Full report</summary>
        <pre>{props.report}</pre>
      </details>
    </div>
  );
}
