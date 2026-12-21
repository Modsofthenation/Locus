import type { AiProvider } from "./provider.js";

/** Result shapes of the provider self-test (`POST /api/providers/self-test`). */

export type SelfTestStepStatus = "pass" | "fail" | "warn" | "skip";

export type SelfTestStep = {
  id: "health" | "turn";
  label: string;
  status: SelfTestStepStatus;
  ms: number;
  detail?: string;
};

/**
 * `setup`: fixed on this machine or in Settings (install, log in, pick a model).
 * `locus`: Locus itself needs a code change (the CLI changed its flags, output or login text).
 * `provider`: the service is refusing or limiting (rate limit, outage); usually wait.
 */
export type SelfTestFindingArea = "setup" | "locus" | "provider";

export type SelfTestFinding = {
  severity: "error" | "warning";
  area: SelfTestFindingArea;
  problem: string;
  fix: string;
};

export type SelfTestTranscript = {
  command?: string;
  args?: string[];
  exitCode?: number;
  stdout: string[];
  stdoutLines: number;
  stderr: string;
};

export type ProviderSelfTest = {
  providerId: string;
  providerName: string;
  kind: AiProvider["kind"];
  cli: boolean;
  model?: string;
  ok: boolean;
  ms: number;
  version?: string;
  authMode?: string;
  steps: SelfTestStep[];
  findings: SelfTestFinding[];
  reply?: string;
  error?: string;
  transcript?: SelfTestTranscript;
};

function tail(text: string, lines = 8): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-lines)
    .join("\n");
}

function codeBlock(text: string): string {
  return `\`\`\`\n${text.replace(/```/g, "ˋˋˋ")}\n\`\`\``;
}

const STATUS_MARK: Record<SelfTestStepStatus, string> = {
  pass: "PASS",
  fail: "FAIL",
  warn: "WARN",
  skip: "SKIP",
};

/**
 * Markdown report of a self-test run, written to be pasted into a coding agent's prompt: what
 * passed, what failed, the diagnosis and the raw CLI output, without keys or environment.
 */
export function selfTestReport(
  results: ProviderSelfTest[],
  meta: { app?: string; platform?: string; at?: string; failingOnly?: boolean } = {},
): string {
  const failing = results.filter((r) => !r.ok);
  const lines: string[] = [
    "# Locus provider self-test",
    "",
    [
      meta.app ? `Locus ${meta.app}` : undefined,
      meta.platform ? `on ${meta.platform}` : undefined,
      meta.at ? `at ${meta.at}` : undefined,
    ]
      .filter(Boolean)
      .join(" "),
    `${results.length - failing.length} of ${results.length} providers working.`,
  ];
  if (failing.some((r) => r.findings.some((f) => f.area === "locus"))) {
    lines.push(
      "",
      "Some failures point at Locus' own code (packages/providers/src: the CLI's argv builder, stream parser or health check). Please investigate and fix those; the raw CLI output is below.",
    );
  }
  for (const r of meta.failingOnly ? failing : results) {
    lines.push(
      "",
      `## ${r.ok ? "OK" : "FAILING"}: ${r.providerName} (${r.kind}${r.model ? `, ${r.model}` : ""})`,
    );
    if (r.version || r.authMode) {
      lines.push(
        [r.version ? `version ${r.version}` : "", r.authMode ? `auth ${r.authMode}` : ""]
          .filter(Boolean)
          .join(", "),
      );
    }
    for (const step of r.steps) {
      lines.push(
        `- ${STATUS_MARK[step.status]} ${step.label} (${(step.ms / 1000).toFixed(1)} s)${step.detail ? `: ${step.detail}` : ""}`,
      );
    }
    if (r.findings.length) {
      lines.push("", "Diagnosis:");
      for (const f of r.findings) {
        lines.push(
          `- [${f.severity}, fix in ${f.area}] ${f.problem}`,
          `  Fix: ${f.fix.replace(/\n/g, "\n  ")}`,
        );
      }
    }
    if (!r.ok && r.transcript) {
      const t = r.transcript;
      if (t.command) {
        const args = (t.args ?? []).map((a) => (a.length > 200 ? `${a.slice(0, 200)}…` : a));
        lines.push("", "Command:", codeBlock([t.command, ...args].map(shellQuote).join(" ")));
      }
      lines.push(
        `Exit code: ${t.exitCode ?? "none (killed or still running)"}; stdout lines: ${t.stdoutLines}`,
      );
      if (t.stdout.length)
        lines.push("", "Last stdout lines:", codeBlock(t.stdout.slice(-25).join("\n")));
      if (t.stderr.trim()) lines.push("", "Stderr (tail):", codeBlock(tail(t.stderr, 30)));
    }
  }
  return `${lines.join("\n")}\n`;
}

function shellQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}
