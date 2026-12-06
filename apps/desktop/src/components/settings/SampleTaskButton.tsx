import { useState } from "react";
import { t, type LocusConfig, type ProductMode } from "@locus/shared";
import { showErrorNotice } from "@/lib/notice";
import { openProviderSettings, runSampleTask, sampleTaskReady } from "@/lib/sampleTask";
import { useStore } from "@/state/store";

/**
 * Race three agents on the bundled sample repo (or, with `race={false}`, run one). Without a
 * provider the button reads Add a provider first and opens Settings → Providers instead.
 */
export function SampleTaskButton(props: {
  className?: string;
  disabled?: boolean;
  productMode?: ProductMode;
  /** Runs first (the wizard saves setup here). Return the config to start with, or null to stop. */
  beforeStart?: () => Promise<LocusConfig | null>;
  /** False runs one agent instead of the race. */
  race?: boolean;
}) {
  const race = props.race !== false;
  const { state, dispatch } = useStore();
  const [busy, setBusy] = useState(false);
  const className = props.className ?? "btn small";

  if (!sampleTaskReady(state.setup, state.config)) {
    if (!race) return null;
    return (
      <button
        type="button"
        className={className}
        data-testid="sample-task-provider"
        disabled={props.disabled}
        onClick={() => openProviderSettings(dispatch)}
      >
        {t("sample.needsProvider")}
      </button>
    );
  }

  async function start() {
    setBusy(true);
    try {
      const config = props.beforeStart ? await props.beforeStart() : state.config;
      if (props.beforeStart && !config) return;
      await runSampleTask({ config, dispatch, productMode: props.productMode, race });
    } catch (err) {
      showErrorNotice(err, "Could not start the sample task");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className={className}
      data-testid={race ? "sample-task" : "sample-task-single"}
      disabled={busy || props.disabled}
      onClick={() => void start()}
    >
      {busy ? t("sample.starting") : t(race ? "sample.cta" : "sample.single")}
    </button>
  );
}
