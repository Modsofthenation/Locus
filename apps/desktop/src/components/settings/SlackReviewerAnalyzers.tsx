/**
 * Reviews → Reviewers → Execution and verification → **Trusted analyzers**: Semgrep configs and an
 * ast-grep rules folder the operator controls. Saved through the shared normalizer on blur, so a
 * relative path (which would point into the PR's own files) never reaches the config.
 */
import { useEffect, useState } from "react";
import {
  isSlackSemgrepConfig,
  isAbsoluteAnalyzerPath,
  parseSlackReviewAnalyzers,
  SLACK_REVIEW_SEMGREP_CONFIGS_MAX,
  type SlackReviewAnalyzers,
} from "@locus/shared";

function rows(text: string): string[] {
  return text
    .split("\n")
    .map((row) => row.trim())
    .filter(Boolean);
}

export function SlackReviewerAnalyzersField(props: {
  reviewerId: string;
  value: SlackReviewAnalyzers;
  onCommit: (value: SlackReviewAnalyzers) => void;
}) {
  const saved = JSON.stringify(props.value);
  const [configs, setConfigs] = useState((props.value.semgrep?.configs ?? []).join("\n"));
  const [rulesDir, setRulesDir] = useState(props.value.astGrep?.rulesDir ?? "");
  useEffect(() => {
    setConfigs((props.value.semgrep?.configs ?? []).join("\n"));
    setRulesDir(props.value.astGrep?.rulesDir ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const commit = (nextConfigs: string, nextDir: string) => {
    const parsed = parseSlackReviewAnalyzers({
      semgrep: { configs: rows(nextConfigs) },
      astGrep: { rulesDir: nextDir.trim() },
    });
    if (JSON.stringify(parsed) !== saved) props.onCommit(parsed);
  };
  const rejected = rows(configs).filter((row) => !isSlackSemgrepConfig(row));
  const badDir = rulesDir.trim() !== "" && !isAbsoluteAnalyzerPath(rulesDir.trim());
  return (
    <div className="field" data-testid={`slack-reviewer-analyzers-${props.reviewerId}`}>
      <label htmlFor={`reviewer-semgrep-${props.reviewerId}`}>Trusted analyzers</label>
      <textarea
        id={`reviewer-semgrep-${props.reviewerId}`}
        rows={2}
        spellCheck={false}
        value={configs}
        placeholder={"/etc/locus/semgrep-rules.yml\np/default"}
        data-testid={`slack-reviewer-semgrep-${props.reviewerId}`}
        onChange={(e) => setConfigs(e.target.value)}
        onBlur={() => commit(configs, rulesDir)}
      />
      <span className="hint">
        Semgrep configs, one per line (at most {SLACK_REVIEW_SEMGREP_CONFIGS_MAX}): absolute paths
        to your rule files or folders, or registry ids such as <code>p/default</code> (downloaded,
        so Semgrep then needs the network). Run with <code>--metrics=off</code>, never with the
        repo&apos;s own config.
      </span>
      {rejected.length ? (
        <span className="hint warn">
          Not saved: {rejected.join(", ")}. Use an absolute path or a registry id; a relative path
          would point into the PR&apos;s own files.
        </span>
      ) : null}
      <input
        type="text"
        spellCheck={false}
        value={rulesDir}
        placeholder="/etc/locus/ast-grep-rules"
        aria-label="ast-grep rules folder"
        data-testid={`slack-reviewer-ast-grep-${props.reviewerId}`}
        onChange={(e) => setRulesDir(e.target.value)}
        onBlur={() => commit(configs, rulesDir)}
      />
      <span className="hint">
        ast-grep rules folder (absolute path). Both run only when their binary is on PATH, only on
        the changed files, in the CLI agent sandbox, with a 2-minute limit; with no sandbox they are
        skipped. Their hits go to the model as untrusted leads and to the double-check as evidence.
        ESLint and tsc are not run: their config is in the repo and can run the PR&apos;s code.
      </span>
      {badDir ? <span className="hint warn">Not saved: use an absolute path.</span> : null}
    </div>
  );
}
