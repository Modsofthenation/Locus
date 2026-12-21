import type { Dispatch } from "react";
import {
  SAMPLE_PAGE,
  isSampleSession,
  parseProductMode,
  t,
  surfaceForProductMode,
  type AgentSession,
  type LocusConfig,
  type ProductMode,
  type SampleTaskResult,
  type SetupStatus,
} from "@locus/shared";
import { api } from "@/lib/api";
import { loadLastAgent, resolveAgentDefaults } from "@/lib/lastAgent";
import { showNotice } from "@/lib/notice";
import { latestTurnOutcome, turnTestsLabel } from "@/lib/turnOutcome";
import { openSettings, type Action } from "@/state/store";

/** A provider that can answer chat. The sample task needs nothing else (it runs on Host). */
export function sampleTaskReady(
  setup: SetupStatus | null | undefined,
  config: LocusConfig | null | undefined,
): boolean {
  return setup?.hasProvider ?? Boolean(config?.providers.some((row) => row.enabled));
}

/** Close the wizard if it is open and land on Settings → Providers. */
export function openProviderSettings(dispatch: Dispatch<Action>): void {
  dispatch({ type: "setupOpen", open: false });
  openSettings(dispatch, "providers");
}

/**
 * Start the bundled sample and select it: by default a race of SAMPLE_RACE_SIZE agents, opened
 * on the first attempt with the broken receipt in the Files pane's Browser view. `race: false`
 * (Try with another model, Run one agent instead) runs one agent on the picked model.
 */
export async function runSampleTask(opts: {
  config: LocusConfig | null | undefined;
  dispatch: Dispatch<Action>;
  productMode?: ProductMode;
  race?: boolean;
  providerId?: string;
  model?: string;
}): Promise<SampleTaskResult> {
  const { config, dispatch } = opts;
  const defaults = resolveAgentDefaults(config ?? null, "ubuntu", loadLastAgent());
  const mode = parseProductMode(opts.productMode ?? config?.productMode);
  const providerId = opts.providerId ?? defaults.providerId;
  const model = opts.providerId ? opts.model : defaults.model;
  const out = await api.startSampleTask({
    ...(providerId ? { providerId } : {}),
    ...(model ? { model } : {}),
    surface: surfaceForProductMode(mode),
    ...(opts.race === false ? {} : { race: true }),
  });
  for (const worker of out.workers ?? []) dispatch({ type: "session", session: worker });
  dispatch({ type: "session", session: out.session });
  dispatch({ type: "section", section: "agents" });
  // A race opens on its first attempt, where the work and the racing bar are; the parent
  // only holds the base checkout until a pick merges into it.
  const landing = out.workers?.[0] ?? out.session;
  dispatch({ type: "select", id: landing.id });
  // Show the broken page beside the chat: the fix lands on screen, not only in a test log.
  dispatch({ type: "showVmPane" });
  dispatch({
    type: "openWorkspace",
    open: { sessionId: landing.id, path: SAMPLE_PAGE, view: "browser", at: Date.now() },
  });
  if (out.raceError) showNotice(t("sample.raced", { reason: out.raceError }));
  if (config?.setupFirstTask === "pending") {
    void api
      .saveConfig({ ...config, setupFirstTask: "done" })
      .then((saved) => dispatch({ type: "config", config: saved }))
      .catch(() => undefined);
  }
  return out;
}

/**
 * A finished sample run that did not end on passing tests: it edited nothing, ran no tests,
 * or its last test run failed. The chat offers another model instead of a dead end.
 * A race parent with racers never counts; its racers speak for it.
 */
export function sampleRunMissed(session: AgentSession): boolean {
  if (!isSampleSession(session) || session.compare?.role === "parent") return false;
  if (session.status === "running" || session.status === "provisioning") return false;
  if (!session.messages.some((row) => row.role === "user")) return false;
  if (session.status === "error") return true;
  const outcome = latestTurnOutcome(session);
  if (!outcome) return session.messages.some((row) => row.role === "assistant");
  return !turnTestsLabel(outcome.tests)?.ok;
}

export type SampleRetryChoice = { providerId: string; model: string; label: string };

/**
 * Models to try the sample on next, best first: other enabled providers' default models, then
 * this provider's other models. Never the model that just missed. At most `limit`.
 */
export function sampleRetryChoices(
  config: LocusConfig | null | undefined,
  missed: Pick<AgentSession, "providerId" | "model">,
  limit = 3,
): SampleRetryChoice[] {
  const ready = (config?.providers ?? []).filter((row) => row.enabled && row.kind !== "cursor");
  const out: SampleRetryChoice[] = [];
  const seen = new Set([`${missed.providerId}\n${missed.model}`]);
  const add = (providerId: string, name: string, model: string) => {
    const key = `${providerId}\n${model}`;
    if (out.length >= limit || !model || seen.has(key)) return;
    seen.add(key);
    out.push({ providerId, model, label: `${name} · ${model}` });
  };
  for (const row of ready) {
    if (row.id !== missed.providerId)
      add(row.id, row.name, row.defaultModel || row.models?.[0] || "");
  }
  const same = ready.find((row) => row.id === missed.providerId);
  for (const model of [same?.defaultModel ?? "", ...(same?.models ?? [])]) {
    add(missed.providerId, same?.name ?? missed.providerId, model);
  }
  return out;
}
