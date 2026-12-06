import { useEffect, useRef, useState } from "react";
import {
  E2B_TEMPLATE_SIZES,
  sandboxTemplateStale,
  type E2BTemplateBuildView,
  type E2BTemplateSize,
  type WorkerBackend,
} from "@locus/shared";
import { Select } from "@/components/layout/Select";
import { BusyButton, InlineError } from "@/components/layout/Skeleton";
import { api } from "@/lib/api";
import { APP_VERSION } from "@/lib/appInfo";

/** Builds the locus-worker template in the operator's E2B team and fills in its ID. */
export function E2BTemplateBuild({
  worker,
  onBuilt,
}: {
  worker: WorkerBackend;
  onBuilt: (templateId: string) => void;
}) {
  const [size, setSize] = useState<E2BTemplateSize>(E2B_TEMPLATE_SIZES[0].id);
  const [agentClis, setAgentClis] = useState(true);
  const [build, setBuild] = useState<E2BTemplateBuildView | null>(null);
  const [starting, setStarting] = useState(false);
  const active = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef(0);
  const onBuiltRef = useRef(onBuilt);
  onBuiltRef.current = onBuilt;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);
  // A build keeps running on the server while this card is closed: pick it back up.
  const workerId = worker.id;
  useEffect(() => {
    let live = true;
    void api
      .latestE2BTemplateBuild(workerId)
      .then(({ build: latest }) => {
        if (!live || !latest) return;
        setBuild(latest);
        if (latest.state === "running") {
          timer.current = window.setTimeout(() => void poll(latest.id), 2000);
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per worker
  }, [workerId]);

  const running = build?.state === "running";
  const hasKey = Boolean(worker.token?.trim());
  const stale = sandboxTemplateStale(worker.sandbox, APP_VERSION);
  const built = Boolean(worker.sandbox?.builtFor && worker.sandbox.template);
  // Finished while the card was closed, and not yet copied into this worker.
  const unapplied =
    build?.state === "succeeded" &&
    !!build.templateId &&
    (build.templateId !== worker.sandbox?.template || worker.sandbox?.builtFor !== APP_VERSION);

  async function poll(id: string) {
    try {
      const { build: next } = await api.e2bTemplateBuild(id);
      if (!active.current) return;
      setBuild(next);
      if (next.state === "running") {
        timer.current = window.setTimeout(() => void poll(id), 2000);
      } else if (next.state === "succeeded" && next.templateId) {
        onBuiltRef.current(next.templateId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lost track of the template build");
    }
  }

  async function start() {
    setStarting(true);
    setError(null);
    try {
      const { build: next } = await api.startE2BTemplateBuild({ worker, size, agentClis });
      if (!active.current) return;
      setBuild(next);
      timer.current = window.setTimeout(() => void poll(next.id), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Template build failed to start");
    } finally {
      setStarting(false);
    }
  }

  const status = running
    ? `Building in E2B… ${Math.max(1, Math.round((Date.now() - build.startedAt) / 60_000))} min. This usually takes 3–8 minutes.`
    : build?.state === "succeeded"
      ? unapplied
        ? `Template ready · ${build.templateId}.`
        : `Template ready · ${build.templateId}. Template ID is filled in below.`
      : build?.state === "failed"
        ? `Build failed: ${build.error ?? "unknown error"}`
        : stale
          ? `This template was built for Locus ${worker.sandbox?.builtFor}. Rebuild it so the worker matches ${APP_VERSION}.`
          : built
            ? `Template built by Locus ${worker.sandbox?.builtFor}.`
            : "Locus builds the worker template in your E2B team. No Docker or registry needed.";

  return (
    <div className="worker-template-build">
      <div className="grid-2">
        <div className="field">
          <label>Template size</label>
          <Select
            ariaLabel="E2B template size"
            disabled={starting || running}
            value={size}
            options={E2B_TEMPLATE_SIZES.map((row) => ({ value: row.id, label: row.label }))}
            onChange={(value) => setSize(value as E2BTemplateSize)}
          />
        </div>
        <div className="field">
          <label>&nbsp;</label>
          <BusyButton
            className="btn small"
            busy={starting || running}
            busyLabel="Building…"
            disabled={!hasKey}
            disabledReason="Enter the E2B API key first"
            onClick={() => void start()}
          >
            {built ? "Rebuild template" : "Build template"}
          </BusyButton>
        </div>
      </div>
      <label className="hint check">
        <input
          type="checkbox"
          checked={agentClis}
          disabled={starting || running}
          onChange={(e) => setAgentClis(e.target.checked)}
        />
        Include Claude Code and Codex CLIs
      </label>
      <p className={`hint${stale || build?.state === "failed" ? " warn" : ""}`}>{status}</p>
      {unapplied ? (
        <button
          type="button"
          className="btn small"
          onClick={() => onBuiltRef.current(build.templateId!)}
        >
          Use this template
        </button>
      ) : null}
      {build?.logs.length ? (
        <pre className="worker-template-log">{build.logs.slice(-12).join("\n")}</pre>
      ) : null}
      {error ? <InlineError message={error} /> : null}
    </div>
  );
}
