import {
  isClaudeCodeProvider,
  isCodexCliProvider,
  isCursorCliProvider,
  isGenericCliProvider,
  isKiroCliProvider,
  type AiProvider,
  type ProviderSelfTest,
  type SelfTestFinding,
  type SelfTestTranscript,
} from "@locus/shared";
import { spawnCursorCli, type CursorCliSpawner } from "./cursorCli.js";
import { testProvider } from "./models.js";
import { completeOneShot, type OneShotCliStream } from "./oneShot.js";
import type { FetchFn } from "./types.js";

/**
 * Provider self-test: proves a provider can actually answer, through the same stream parser a
 * chat turn uses, and says what to fix when it cannot. A health check (version, login, models)
 * passing is not enough: a CLI can be installed and logged in and still hang, reject an argument
 * Locus passes, or print a stream format Locus no longer understands.
 */

export const SELF_TEST_TOKEN = "LOCUS_SELF_TEST_OK";
export const SELF_TEST_PROMPT = `Reply with exactly ${SELF_TEST_TOKEN} and nothing else.`;
/** Long enough for a cold CLI start and a slow first token; a healthy turn takes seconds. */
export const SELF_TEST_TIMEOUT_MS = 120_000;

const STDOUT_KEEP = 80;
const LINE_KEEP = 1_000;
const STDERR_KEEP = 4_000;

export function isCliAgentProvider(provider: Pick<AiProvider, "kind" | "baseUrl">): boolean {
  return (
    isClaudeCodeProvider(provider) ||
    isCodexCliProvider(provider) ||
    isCursorCliProvider(provider) ||
    isKiroCliProvider(provider) ||
    isGenericCliProvider(provider)
  );
}

type Recorder = SelfTestTranscript & { firstOutputMs?: number };

/** Wraps a spawner so the raw CLI argv, stdout lines, stderr and exit code are kept. */
function recordingSpawner(
  inner: CursorCliSpawner,
  rec: Recorder,
  started: number,
): CursorCliSpawner {
  return (req) => {
    rec.command = req.command;
    rec.args = [...req.args];
    const handle = inner(req);
    // The time limit must end the CLI whatever spawner runs it.
    if (req.signal) {
      if (req.signal.aborted) handle.kill?.();
      else req.signal.addEventListener("abort", () => handle.kill?.(), { once: true });
    }
    const lines = (async function* () {
      for await (const line of handle.lines) {
        rec.firstOutputMs ??= Date.now() - started;
        rec.stdoutLines += 1;
        rec.stdout.push(line.length > LINE_KEEP ? `${line.slice(0, LINE_KEEP)}…` : line);
        if (rec.stdout.length > STDOUT_KEEP) rec.stdout.shift();
        yield line;
      }
    })();
    return {
      ...handle,
      lines,
      wait: async () => {
        const done = await handle.wait();
        rec.exitCode = done.code;
        rec.stderr = done.stderr.slice(-STDERR_KEEP);
        return done;
      },
    };
  };
}

function transcriptOf(rec: Recorder): SelfTestTranscript {
  return {
    ...(rec.command ? { command: rec.command } : {}),
    ...(rec.args ? { args: rec.args } : {}),
    ...(rec.exitCode !== undefined ? { exitCode: rec.exitCode } : {}),
    stdout: rec.stdout,
    stdoutLines: rec.stdoutLines,
    stderr: rec.stderr,
  };
}

/**
 * A configured key never leaves the self-test, wherever it surfaces: a CLI echoing it, a
 * custom CLI taking it on argv, or a provider quoting it in an error.
 */
function redactKey(result: ProviderSelfTest, apiKey?: string): ProviderSelfTest {
  const key = apiKey?.trim();
  if (!key || key.length < 6 || key.includes("•")) return result;
  const escaped = JSON.stringify(key).slice(1, -1);
  return JSON.parse(JSON.stringify(result).split(escaped).join("[redacted]")) as ProviderSelfTest;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export type SelfTestOptions = {
  fetchFn?: FetchFn;
  /** The spawner CLI agents run under; defaults to a plain child process. */
  spawnFn?: CursorCliSpawner;
  /** Tests: replace the CLI stream. */
  cliStream?: OneShotCliStream;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Health step only; skips the model call. */
  healthOnly?: boolean;
};

/** Runs the health check, then one real turn, and diagnoses whatever failed. */
export async function selfTestProvider(
  provider: AiProvider,
  opts: SelfTestOptions = {},
): Promise<ProviderSelfTest> {
  const started = Date.now();
  const cli = isCliAgentProvider(provider);
  const model = provider.defaultModel?.trim() || provider.models.find((m) => m.trim());
  const result: ProviderSelfTest = {
    providerId: provider.id,
    providerName: provider.name,
    kind: provider.kind,
    cli,
    ...(model ? { model } : {}),
    ok: false,
    ms: 0,
    steps: [],
    findings: [],
  };

  const healthStart = Date.now();
  let healthError: string | undefined;
  try {
    const health = await testProvider(provider, opts.fetchFn, opts.spawnFn);
    if (health.version) result.version = health.version;
    if (health.authMode) result.authMode = health.authMode;
    const parts = [
      health.version ? `v${health.version}` : undefined,
      health.authMode ? `auth: ${health.authMode}` : undefined,
      `${health.models} model${health.models === 1 ? "" : "s"}`,
    ].filter(Boolean);
    result.steps.push({
      id: "health",
      label: cli ? "CLI installed and signed in" : "API reachable and key accepted",
      status: "pass",
      ms: Date.now() - healthStart,
      detail: parts.join(" · "),
    });
  } catch (err) {
    healthError = errorText(err);
    result.steps.push({
      id: "health",
      label: cli ? "CLI installed and signed in" : "API reachable and key accepted",
      status: "fail",
      ms: Date.now() - healthStart,
      detail: healthError,
    });
  }

  if (opts.healthOnly) {
    result.steps.push({ id: "turn", label: "Answers a prompt", status: "skip", ms: 0 });
  } else {
    await runTurn(provider, model, cli, result, opts);
  }

  result.findings = diagnoseSelfTest({ ...result, baseUrl: provider.baseUrl }, healthError);
  result.ok =
    result.steps.every((step) => step.status !== "fail") &&
    !result.findings.some((f) => f.severity === "error");
  result.ms = Date.now() - started;
  return redactKey(result, provider.apiKey);
}

async function runTurn(
  provider: AiProvider,
  model: string | undefined,
  cli: boolean,
  result: ProviderSelfTest,
  opts: SelfTestOptions,
): Promise<void> {
  const turnStart = Date.now();
  const rec: Recorder = { stdout: [], stdoutLines: 0, stderr: "" };
  const abort = new AbortController();
  const timeoutMs = opts.timeoutMs ?? SELF_TEST_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, timeoutMs);
  const onOuterAbort = () => abort.abort();
  opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
  let reply = "";
  let failure: string | undefined;
  try {
    for await (const ev of completeOneShot(
      {
        provider,
        model: model ?? "",
        system: "You are a connectivity check for Locus.",
        messages: [
          {
            id: "self-test",
            role: "user",
            content: SELF_TEST_PROMPT,
            createdAt: new Date().toISOString(),
          },
        ],
        signal: abort.signal,
      },
      {
        ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
        ...(opts.cliStream ? { cliStream: opts.cliStream } : {}),
        spawnFor: () => recordingSpawner(opts.spawnFn ?? spawnCursorCli, rec, turnStart),
      },
    )) {
      if (ev.type === "text" && "text" in ev && typeof ev.text === "string") reply += ev.text;
    }
  } catch (err) {
    failure = errorText(err);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
  if (timedOut) {
    failure = `No reply within ${Math.round(timeoutMs / 1000)} s${
      rec.firstOutputMs === undefined && cli ? "; the CLI wrote nothing to stdout" : ""
    }.`;
  }
  if (cli) result.transcript = transcriptOf(rec);
  const text = reply.trim();
  if (text) result.reply = text.length > 500 ? `${text.slice(0, 500)}…` : text;
  if (failure && !text) result.error = failure;
  const ms = Date.now() - turnStart;
  if (!text) {
    result.steps.push({
      id: "turn",
      label: "Answers a prompt",
      status: "fail",
      ms,
      detail: failure ?? "The provider finished without any reply text.",
    });
  } else if (!text.includes(SELF_TEST_TOKEN)) {
    result.steps.push({
      id: "turn",
      label: "Answers a prompt",
      status: "warn",
      ms,
      detail: `Replied, but not with ${SELF_TEST_TOKEN}: “${result.reply}”`,
    });
  } else {
    result.steps.push({
      id: "turn",
      label: "Answers a prompt",
      status: "pass",
      ms,
      detail: `Replied in ${(ms / 1000).toFixed(1)} s${model ? ` with ${model}` : ""}`,
    });
  }
}

function loginCommand(provider: Pick<AiProvider, "kind" | "baseUrl">): string {
  if (isCodexCliProvider(provider)) return "`codex login`";
  if (isClaudeCodeProvider(provider)) return "`claude` and then `/login`";
  if (isCursorCliProvider(provider)) return "`cursor-agent login`";
  if (isKiroCliProvider(provider)) return "`kiro-cli login`";
  return "the CLI's own login command";
}

const AUTH_RE =
  /not logged in|not (?:signed in|authenticated)|missing environment variable:?\s*`?\w*(?:API_KEY|TOKEN)|log ?in required|please (?:log|sign) ?in|unauthori[sz]ed|\b401\b|invalid (?:api[ _-]?)?key|incorrect api key|authentication (?:failed|required|error)|expired (?:token|session)|set (?:CODEX|OPENAI|ANTHROPIC)_API_KEY/i;
const MODEL_RE =
  /model\b(?! metadata)[^\n]{0,80}\b(?:not (?:found|supported|available)|does not exist|unavailable|unknown|invalid)|(?:unknown|invalid|unsupported) model|model_not_found/i;
const LIMIT_RE =
  /rate.?limit|\b429\b|usage limit|quota|too many requests|insufficient_quota|credit balance|out of credits/i;
const OUTAGE_RE = /\b50[234]\b|overloaded|service unavailable|internal server error/i;
const NETWORK_RE =
  /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|fetch failed|getaddrinfo|certificate|self.signed|unable to verify/i;
const MISSING_RE =
  /ENOENT|not found on PATH|is unavailable|command not found|is not recognized as an internal or external command|failed its version check/i;
const ARGV_RE =
  /unexpected argument|unrecognized (?:option|argument)|unknown (?:option|flag|argument|command|subcommand)|invalid value for|error: .*--\w|Usage:/i;
const INTERACTIVE_RE =
  /trust (?:this|the) (?:folder|directory|workspace)|press enter|\[y\/n\]|\(y\/n\)|update available|would you like|waiting for (?:input|confirmation)/i;

function tail(text: string, lines = 8): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-lines)
    .join("\n");
}

/**
 * Turns a self-test's steps, error and raw CLI output into findings, each with a fix and whether
 * the fix is on this machine (`setup`), at the provider (`provider`) or in Locus' code (`locus`).
 */
export function diagnoseSelfTest(
  result: Pick<ProviderSelfTest, "steps" | "cli" | "model" | "error" | "transcript" | "reply"> & {
    kind: AiProvider["kind"];
    providerName: string;
    baseUrl?: string;
  },
  healthError?: string,
): SelfTestFinding[] {
  const provider = { kind: result.kind, baseUrl: result.baseUrl ?? "" };
  const findings: SelfTestFinding[] = [];
  const add = (finding: SelfTestFinding) => {
    if (!findings.some((f) => f.problem === finding.problem)) findings.push(finding);
  };
  const health = result.steps.find((s) => s.id === "health");
  const turn = result.steps.find((s) => s.id === "turn");
  const t = result.transcript;
  // A CLI's own warnings ("model metadata not found, using fallback") are not failures.
  const stdoutEvidence = (t?.stdout.slice(-10) ?? []).filter(
    (line) => !/"severity"\s*:\s*"warn(?:ing)?"/i.test(line),
  );
  const answered = turn?.status === "pass" || turn?.status === "warn";
  // Pattern checks only explain a turn that did not answer; one that did needs no setup fix.
  const evidence = [healthError, result.error, t?.stderr, ...stdoutEvidence]
    .filter(Boolean)
    .join("\n");
  const name = result.providerName;

  if (
    !answered &&
    MISSING_RE.test(evidence) &&
    (health?.status === "fail" || turn?.status === "fail")
  ) {
    add({
      severity: "error",
      area: "setup",
      problem: `${name}: the CLI could not be started.`,
      fix: result.cli
        ? `Install it, or put its full path in this provider's command / base URL. Locus ran \`${t?.command ?? "the CLI"}\`.`
        : "Check the base URL.",
    });
  }
  if (!answered && AUTH_RE.test(evidence)) {
    add({
      severity: "error",
      area: "setup",
      problem: `${name} is not signed in, or its key was refused.`,
      fix: result.cli
        ? `Run ${loginCommand(provider)} in a terminal on this machine, or set an API key on the provider.`
        : "Check the API key in Settings → Providers.",
    });
  }
  if (!answered && MODEL_RE.test(evidence)) {
    add({
      severity: "error",
      area: "setup",
      problem: `${name} rejected the model${result.model ? ` \`${result.model}\`` : ""}.`,
      fix: "Use Refresh models, then choose a model this account can use as the provider's default.",
    });
  }
  if (!answered && LIMIT_RE.test(evidence)) {
    add({
      severity: "error",
      area: "provider",
      problem: `${name} is rate limited or out of quota.`,
      fix: "Wait for the limit to reset, or check the plan / billing for this account.",
    });
  }
  if (!answered && OUTAGE_RE.test(evidence) && !findings.length) {
    add({
      severity: "error",
      area: "provider",
      problem: `${name} reported a server error or overload.`,
      fix: "Usually temporary: run the self-test again in a few minutes.",
    });
  }
  if (!answered && NETWORK_RE.test(evidence)) {
    add({
      severity: "error",
      area: "setup",
      problem: `${name} could not reach its service.`,
      fix: "Check the network, proxy and base URL. A TLS error usually means a proxy that needs its CA trusted.",
    });
  }
  if (result.cli && t && t.exitCode !== undefined && t.exitCode !== 0 && ARGV_RE.test(t.stderr)) {
    add({
      severity: "error",
      area: "locus",
      problem: `${name} rejected the command line Locus builds; this CLI version likely renamed or removed a flag.`,
      fix: `Locus' argv builder for this CLI needs updating. CLI said:\n${tail(t.stderr, 4)}`,
    });
  }
  if (result.cli && t && INTERACTIVE_RE.test(t.stderr + t.stdout.join("\n"))) {
    add({
      severity: "error",
      area: "setup",
      problem: `${name} stopped to ask a question, which a background turn cannot answer.`,
      fix: "Run the CLI once in a terminal in your workspace and answer its prompt (folder trust, update, terms).",
    });
  }

  if (turn?.status === "fail" && !findings.some((f) => f.severity === "error")) {
    const sawOutput = (t?.stdoutLines ?? 0) > 0;
    const timedOut = /No reply within/.test(result.error ?? "");
    if (result.cli && sawOutput && timedOut) {
      add({
        severity: "error",
        area: "provider",
        problem: `${name} started a turn (${t?.stdoutLines} output lines) but did not finish it in time.`,
        fix: "The model or its service may be stalled or very slow: run the self-test again. If the same CLI and model answer quickly in a terminal, the report's output is what a Locus fix needs.",
      });
    } else if (result.cli && !sawOutput) {
      add({
        severity: "error",
        area: "locus",
        problem: `${name} started but wrote nothing Locus could read before it ${
          /No reply within/.test(result.error ?? "") ? "timed out" : "exited"
        }.`,
        fix: `If the CLI works in a terminal, it is probably waiting on something Locus does not give it (stdin, a TTY, an env var) or writes its stream elsewhere. Locus' spawn for this CLI needs checking.${
          t?.stderr.trim() ? `\nCLI stderr:\n${tail(t.stderr)}` : ""
        }`,
      });
    } else if (result.cli && sawOutput && t?.exitCode === 0) {
      add({
        severity: "error",
        area: "locus",
        problem: `${name} answered and exited cleanly, but Locus found no reply in its output; the CLI's stream format has probably changed.`,
        fix: "Locus' parser for this CLI needs updating to the new event shapes. The last stdout lines are in the report.",
      });
    } else {
      add({
        severity: "error",
        area: result.cli ? "locus" : "setup",
        problem: `${name} failed: ${result.error ?? "no reply"}`,
        fix: result.cli
          ? "Not a known failure. Compare the CLI's output in the report with a run in a terminal."
          : "Check the base URL, key and model.",
      });
    }
  }

  if (health?.status === "fail" && (turn?.status === "pass" || turn?.status === "warn")) {
    add({
      severity: "warning",
      area: "locus",
      problem: `${name} answered a real prompt, but Locus' health check failed: ${healthError ?? "unknown"}`,
      fix: "The version or login-status check is out of date for this CLI version (it reads output the CLI no longer prints). Update the health check.",
    });
  }
  if (turn?.status === "warn") {
    add({
      severity: "warning",
      area: "setup",
      problem: `${name} replied but did not follow the instruction exactly.`,
      fix: "Harmless for connectivity. If replies look wrong in chat too, check the model choice.",
    });
  }
  if (turn?.status === "pass" && t && t.stderr && /\b(?:error|panic|fatal)\b/i.test(t.stderr)) {
    add({
      severity: "warning",
      area: "setup",
      problem: `${name} worked but printed errors on stderr.`,
      fix: tail(t.stderr, 4),
    });
  }
  return findings;
}
