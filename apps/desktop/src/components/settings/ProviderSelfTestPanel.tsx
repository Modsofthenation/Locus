import { useState } from "react";
import {
  selfTestReport,
  type ProviderSelfTest,
  type SelfTestFinding,
  type SelfTestStep,
} from "@locus/shared";
import { api } from "@/lib/api";
import { APP_VERSION } from "@/lib/appInfo";
import { runLocusFix } from "@/lib/locusFix";
import { showErrorNotice } from "@/lib/notice";
import { useStore } from "@/state/store";

const AREA_LABEL: Record<SelfTestFinding["area"], string> = {
  setup: "Fix on this machine",
  provider: "Provider side",
  locus: "Locus needs a fix",
};

const STEP_MARK: Record<SelfTestStep["status"], string> = {
  pass: "✓",
  fail: "✗",
  warn: "!",
  skip: "–",
};

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function verdict(result: ProviderSelfTest): { label: string; tone: string } {
  if (!result.ok) return { label: "Failing", tone: "fail" };
  if (result.findings.length) return { label: "Working, with warnings", tone: "warn" };
  return { label: "Working", tone: "pass" };
}

/**
 * Settings → Providers: run a real one-word turn on every enabled provider through the chat
 * stream path, show what failed and why, and hand failures that look like Locus bugs to a
 * Locus fix agent running on a provider that passed.
 */
export function ProviderSelfTestPanel() {
  const { state, dispatch } = useStore();
  const [running, setRunning] = useState<string | "all" | null>(null);
  const [results, setResults] = useState<ProviderSelfTest[]>([]);
  const [platform, setPlatform] = useState<string>();
  const [at, setAt] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [fixing, setFixing] = useState(false);

  async function run(ids?: string[]) {
    setRunning(ids?.length === 1 ? ids[0]! : "all");
    setCopied(false);
    try {
      const out = await api.selfTestProviders(ids ? { ids } : {});
      setPlatform(out.platform);
      setAt(new Date().toISOString());
      // Retesting one provider replaces its row and keeps the others.
      setResults((prev) => {
        if (!ids) return out.results;
        const byId = new Map(prev.map((r) => [r.providerId, r]));
        for (const r of out.results) byId.set(r.providerId, r);
        return [...byId.values()];
      });
    } catch (err) {
      showErrorNotice(err, "Could not run the provider self-test");
    } finally {
      setRunning(null);
    }
  }

  const meta = { app: APP_VERSION, ...(platform ? { platform } : {}), ...(at ? { at } : {}) };
  const report = results.length ? selfTestReport(results, meta) : "";
  // The fixing agent's context is clipped, so it gets the failures only.
  const fixReport = results.some((r) => !r.ok)
    ? selfTestReport(results, { ...meta, failingOnly: true })
    : undefined;

  async function copyReport() {
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
    } catch (err) {
      showErrorNotice(err, "Could not copy the report");
    }
  }

  const failing = results.filter((r) => !r.ok);
  const fixer = results.find((r) => r.ok);
  const locusSuspect = failing.some((r) => r.findings.some((f) => f.area === "locus"));

  async function fix() {
    if (!fixer || !fixReport) return;
    setFixing(true);
    try {
      await runLocusFix({
        source: "Provider self-test",
        error: failing
          .map((r) => `${r.providerName}: ${r.findings[0]?.problem ?? r.error ?? "failed"}`)
          .join("\n"),
        context: fixReport,
        providerId: fixer.providerId,
        config: state.config,
        dispatch,
      });
    } catch (err) {
      showErrorNotice(err, "Could not start the Locus fix");
    } finally {
      setFixing(false);
    }
  }

  return (
    <section className="provider-self-test" aria-label="Provider self-test">
      <div className="provider-self-test-head">
        <h3 className="provider-group-label">Self-test</h3>
        <div className="provider-self-test-actions">
          {report ? (
            <button type="button" className="btn small ghost" onClick={() => void copyReport()}>
              {copied ? "Copied" : "Copy report"}
            </button>
          ) : null}
          {failing.length ? (
            <button
              type="button"
              className="btn small"
              data-testid="self-test-fix"
              disabled={!fixer || !fixReport || fixing}
              title={
                fixer
                  ? `Start an agent on the Locus source, running on ${fixer.providerName}, that checks whether these failures are Locus bugs and fixes them if so`
                  : "No provider passed, so there is none to run the fixing agent on"
              }
              onClick={() => void fix()}
            >
              {fixing ? "Starting…" : "Fix in Locus"}
            </button>
          ) : null}
          <button
            type="button"
            className="btn small"
            data-testid="self-test-run"
            disabled={running !== null}
            onClick={() => void run()}
          >
            {running === "all" ? "Testing…" : results.length ? "Run again" : "Run self-test"}
          </button>
        </div>
      </div>
      {!results.length ? (
        <p className="hint">
          Sends one short prompt to every enabled provider, the same way a chat turn does, and
          explains anything that fails. Uses saved settings and a few tokens per provider.
        </p>
      ) : (
        <>
          <p className="hint">
            {results.length - failing.length} of {results.length} working.
            {locusSuspect
              ? " Some failures look like Locus bugs: Fix in Locus hands them to an agent on the Locus source."
              : failing.length
                ? " Each failure says what to change."
                : ""}
          </p>
          <ul className="provider-self-test-list">
            {results.map((r) => {
              const v = verdict(r);
              return (
                <li
                  key={r.providerId}
                  className={`provider-self-test-row ${v.tone}`}
                  data-testid={`self-test-${r.providerId}`}
                >
                  <div className="provider-self-test-row-head">
                    <strong>{r.providerName}</strong>
                    <span className={`provider-self-test-pill ${v.tone}`}>{v.label}</span>
                    <span className="hint">
                      {[r.model, r.version ? `v${r.version}` : undefined, seconds(r.ms)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <button
                      type="button"
                      className="btn small ghost"
                      disabled={running !== null}
                      onClick={() => void run([r.providerId])}
                    >
                      {running === r.providerId ? "Testing…" : "Retest"}
                    </button>
                  </div>
                  <ul className="provider-self-test-steps">
                    {r.steps.map((step) => (
                      <li key={step.id} className={step.status}>
                        <span aria-hidden="true">{STEP_MARK[step.status]}</span> {step.label}
                        {step.detail ? <span className="hint"> — {step.detail}</span> : null}
                      </li>
                    ))}
                  </ul>
                  {r.findings.length ? (
                    <ul className="provider-self-test-findings">
                      {r.findings.map((f) => (
                        <li key={f.problem} className={`${f.severity} area-${f.area}`}>
                          <span className="provider-self-test-area">{AREA_LABEL[f.area]}</span>
                          <span>{f.problem}</span>
                          <span className="hint provider-self-test-fix">{f.fix}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
