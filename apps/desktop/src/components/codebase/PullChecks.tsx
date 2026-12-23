import { useEffect, useState } from "react";
import type { CiFailureReport, PullRequestDetail } from "@locus/shared";
import { ErrorBanner, checkTone } from "./codebaseShared";
import { api } from "@/lib/api";

/** Every check, worst first, with the part of the log that says why one failed. */
export function PullChecks(props: { pull: PullRequestDetail; busy: boolean; onFix?: () => void }) {
  const { pull } = props;
  const [report, setReport] = useState<CiFailureReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const failing = pull.checks.filter((row) => checkTone(row.status) === "bad").length;

  useEffect(() => {
    setReport(null);
    setError(null);
    if (!failing) return;
    let cancelled = false;
    void api
      .pullCi(pull.repoId, pull.number)
      .then((next) => {
        if (!cancelled) setReport(next);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not read the logs");
      });
    return () => {
      cancelled = true;
    };
  }, [pull.repoId, pull.number, pull.headSha, failing]);

  const order = { bad: 0, busy: 1, muted: 2, ok: 3 };
  const checks = [...pull.checks].sort(
    (a, b) => order[checkTone(a.status)] - order[checkTone(b.status)],
  );
  if (!checks.length) return <p className="hint">No checks ran on this pull request.</p>;
  return (
    <div className="cb-stack">
      {failing && props.onFix ? (
        <div className="row-actions">
          <button type="button" className="btn small" disabled={props.busy} onClick={props.onFix}>
            Fix with agent
          </button>
        </div>
      ) : null}
      {error ? <ErrorBanner error={error} /> : null}
      <ul className="cb-rows check-list">
        {checks.map((row, index) => {
          const tone = checkTone(row.status);
          const found = report?.failures.find((item) => item.name === row.name);
          return (
            <li key={`${row.name}:${index}`} className="check-row">
              <span className={`check-dot ${tone}`} aria-hidden />
              <span className="cb-row-main">
                <strong>{row.name}</strong>
                <span className="meta">{row.status.replace(/_/g, " ")}</span>
              </span>
              {row.url ? (
                <a href={row.url} target="_blank" rel="noreferrer">
                  Open
                </a>
              ) : null}
              {tone === "bad" ? (
                found?.log ? (
                  <pre className="cb-log">{found.log.text}</pre>
                ) : report || error ? (
                  <p className="hint cb-log-note">{found?.note ?? "No log for this check."}</p>
                ) : (
                  <p className="hint cb-log-note">Reading the log…</p>
                )
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
