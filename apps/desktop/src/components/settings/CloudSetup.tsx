import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  sandboxMaxEstimatedUsd,
  sandboxWorkerConfigError,
  sandboxWorkerKind,
  workerBackendError,
  DEFAULT_DOCKER_IMAGE,
  type E2BReleaseTemplate,
  type WorkerBackend,
} from "@locus/shared";
import { api } from "@/lib/api";
import { APP_VERSION } from "@/lib/appInfo";
import { useStore } from "@/state/store";
import { E2BTemplateBuild } from "./E2BTemplateBuild";
import { Select } from "@/components/layout/Select";
import {
  cloudSetupFields,
  cloudSetupNames,
  cloudSetupWorker,
  cloudProfileLabel,
  type CloudSetupKind,
  type CloudSetupValues,
} from "./cloudSetupProviders";

const RUNTIME_MINUTES = 15;

interface CloudSetupProps {
  kind: CloudSetupKind;
  onKindChange: (kind: CloudSetupKind) => void;
  onReady: (worker: WorkerBackend) => void | Promise<void>;
  onClose: () => void;
  stickyActions?: boolean;
}

export function CloudSetup(props: CloudSetupProps) {
  return <CloudProviderSetup key={props.kind} {...props} />;
}

function CloudProviderSetup({
  kind,
  onKindChange,
  onReady,
  onClose,
  stickyActions = false,
}: CloudSetupProps) {
  const { dispatch } = useStore();
  const active = useRef(false);
  const callbacks = useRef({ onReady, onClose });
  useEffect(() => {
    callbacks.current = { onReady, onClose };
  }, [onReady, onClose]);
  const [id] = useState(() => crypto.randomUUID());
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const [release, setRelease] = useState<E2BReleaseTemplate | null>();
  const [custom, setCustom] = useState(false);
  const [template, setTemplate] = useState("");
  const [builtFor, setBuiltFor] = useState<string>();
  const [values, setValues] = useState<CloudSetupValues>(() =>
    kind === "azure"
      ? { image: `ghcr.io/modsofthenation/local-agents/worker:v${APP_VERSION}` }
      : kind === "cloud" || kind === "gcp"
        ? { image: DEFAULT_DOCKER_IMAGE }
        : {},
  );
  const sandboxKind = sandboxWorkerKind(kind);
  const e2b = kind === "e2b";
  const [manualRate, setManualRate] = useState(false);
  const [rate, setRate] = useState("");
  const [limit, setLimit] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    active.current = true;
    if (e2b)
      void api.e2bReleaseTemplate(APP_VERSION).then(
        (result) => {
          if (active.current) setRelease(result.release);
        },
        () => {
          if (active.current) setRelease(null);
        },
      );
    return () => {
      active.current = false;
    };
  }, [e2b]);

  const useCustom = e2b && (custom || release === null);
  const referenceRate = useCustom ? undefined : release?.rate;
  const suggested = !manualRate ? referenceRate : undefined;
  const hourlyUsd = suggested?.hourlyUsd ?? Number(rate);
  const estimate =
    Number.isFinite(hourlyUsd) && hourlyUsd > 0
      ? sandboxMaxEstimatedUsd(RUNTIME_MINUTES, hourlyUsd)
      : 0;
  const maxUsd = limit === undefined ? estimate : Number(limit);
  const hasLimit = Number.isFinite(maxUsd) && maxUsd > 0;
  const worker = cloudSetupWorker(kind, id, values);
  if (sandboxKind) {
    worker.hourlyUsd = hourlyUsd;
    worker.sandbox = {
      template: e2b && !useCustom ? (release?.template ?? "") : template.trim(),
      app: values.app,
      builtFor: useCustom ? builtFor : undefined,
      maxMinutes: RUNTIME_MINUTES,
      maxUsd,
      rateDate: suggested?.verifiedOn ?? today,
    };
  }
  const invalid = sandboxKind
    ? sandboxWorkerConfigError(worker, Date.now())
    : workerBackendError(worker);
  const missingField = cloudSetupFields[kind].some(
    (field) => !field.optional && !values[field.name]?.trim(),
  );
  const missingFingerprint = (kind === "cloud" || kind === "gcp") && !worker.fingerprint;
  const canLaunch =
    !busy && !invalid && !missingField && !missingFingerprint && !!worker.token?.trim();
  const limitBelowEstimate = limit !== undefined && Number(limit) < estimate;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canLaunch) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.setupCloudWorker(worker);
      dispatch({ type: "config", config: result.config });
      if (!active.current) return;
      await callbacks.current.onReady(result.worker);
      if (active.current) callbacks.current.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not verify the cloud worker");
    } finally {
      setBusy(false);
    }
  }

  const fields = cloudSetupFields[kind].filter(
    (field) =>
      kind !== "cloud" ||
      field.name !== "token" ||
      Boolean(worker.url && (!worker.token || values.token)),
  );
  const optionalField = (field: (typeof fields)[number]) =>
    (field.name === "region" && field.optional) || field.name === "image";
  const requiredFields = fields.filter((field) => !optionalField(field));
  const advancedFields = fields.filter(optionalField);
  const showBudget = Boolean(sandboxKind && (!e2b || release !== undefined));
  const renderField = (field: (typeof fields)[number], focus = false) => {
    const fieldId = `${id}-${field.name}`;
    const value = values[field.name] ?? "";
    const change = (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setValues({ ...values, [field.name]: event.target.value });
    return (
      <div
        className={
          field.name === "stack" || field.name === "pairing" ? "field cloud-field-wide" : "field"
        }
        key={field.name}
      >
        <label htmlFor={fieldId}>
          {field.label}
          {field.optional ? " (optional)" : ""}
        </label>
        {field.name === "stack" ? (
          <textarea
            id={fieldId}
            autoFocus={focus}
            rows={3}
            value={value}
            disabled={busy}
            spellCheck={false}
            onChange={change}
          />
        ) : (
          <input
            id={fieldId}
            autoFocus={focus}
            value={value}
            placeholder={field.placeholder}
            type={
              field.name === "token" || field.name === "pairing"
                ? "password"
                : field.name === "hourly"
                  ? "number"
                  : "text"
            }
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={change}
          />
        )}
      </div>
    );
  };

  return (
    <>
      <form
        id={id}
        className="cloud-setup"
        aria-label="Cloud setup"
        onSubmit={submit}
        aria-busy={busy}
      >
        <div className="field">
          <label>Cloud provider</label>
          <Select
            ariaLabel="Cloud provider"
            value={kind}
            disabled={busy}
            options={Object.entries(cloudSetupNames).map(([value, label]) => ({ value, label }))}
            onChange={(value) => onKindChange(value as CloudSetupKind)}
          />
        </div>
        {kind === "fargate" ? (
          <p className="hint">
            Paste the WorkerConfig output from the{" "}
            <a
              href="https://github.com/Modsofthenation/Locus/blob/main/images/worker/README.md#deploy-the-fargate-stack"
              target="_blank"
              rel="noreferrer"
            >
              Locus Fargate stack
            </a>
            .
          </p>
        ) : null}
        {kind === "azure" || kind === "gcp" || kind === "cloud" ? (
          <p className="hint">
            {kind === "azure"
              ? "Use an existing Azure resource group."
              : kind === "gcp"
                ? "Use a Compute Engine template with locus-worker, Docker, and its TLS certificate."
                : "Start Docker and locus-worker on the VM, then paste the pairing line."}
          </p>
        ) : null}
        <div
          className={
            requiredFields.length === 1
              ? "cloud-provider-fields is-single"
              : "cloud-provider-fields"
          }
        >
          {requiredFields.map((field, index) => renderField(field, index === 0))}
        </div>
        {e2b && release === undefined ? (
          <p className="hint" role="status">
            Checking for a prebuilt template…
          </p>
        ) : null}
        {e2b && release === null ? (
          <p className="hint">Build a template or enter its ID to continue.</p>
        ) : null}
        {useCustom ? (
          <E2BTemplateBuild
            worker={worker}
            onBuilt={(value) => {
              setTemplate(value);
              setBuiltFor(APP_VERSION);
            }}
          />
        ) : null}
        {sandboxKind && (!e2b || useCustom) ? (
          <div className="field">
            <label htmlFor={`${id}-template`}>{cloudProfileLabel[sandboxKind]}</label>
            <input
              id={`${id}-template`}
              value={template}
              disabled={busy}
              spellCheck={false}
              onChange={(event) => {
                setTemplate(event.target.value);
                setBuiltFor(undefined);
              }}
            />
            {!e2b ? (
              <p className="hint">Use the profile you prepared with the Locus worker image.</p>
            ) : null}
          </div>
        ) : null}
        {showBudget && !suggested ? (
          <div className="field">
            <label htmlFor={`${id}-rate`}>All-in hourly rate (USD)</label>
            <input
              id={`${id}-rate`}
              type="number"
              min="0"
              step="any"
              value={rate}
              disabled={busy}
              onChange={(event) => setRate(event.target.value)}
            />
          </div>
        ) : null}
        {showBudget ? (
          <div className="cloud-setup-budget-summary" id={`${id}-estimate`}>
            <p className="hint">
              {hasLimit ? <strong>Session compute limit: USD {maxUsd}.</strong> : null}
              {hasLimit ? " " : null}
              {RUNTIME_MINUTES}-minute sandbox. Its workspace is deleted when it stops.
            </p>
            {estimate > 0 && estimate !== maxUsd ? (
              <p className="hint">Estimated compute cost per start: up to USD {estimate}.</p>
            ) : null}
          </div>
        ) : !sandboxKind ? (
          <p className="hint">Launching uses your provider account’s compute billing.</p>
        ) : null}
        {showBudget || release || advancedFields.length ? (
          <details className="cloud-setup-advanced">
            <summary>Advanced options</summary>
            <div className="cloud-setup-advanced-fields">
              {advancedFields.length ? (
                <div
                  className={
                    advancedFields.length === 1
                      ? "cloud-provider-fields is-single"
                      : "cloud-provider-fields"
                  }
                >
                  {advancedFields.map((field) => renderField(field))}
                </div>
              ) : null}
              {showBudget ? (
                <div className="field">
                  <label htmlFor={`${id}-limit`}>Session compute limit (USD)</label>
                  <input
                    id={`${id}-limit`}
                    type="number"
                    min={estimate}
                    step="any"
                    value={limit ?? (estimate ? String(estimate) : "")}
                    disabled={busy}
                    aria-invalid={limitBelowEstimate || undefined}
                    aria-describedby={`${id}-estimate`}
                    onChange={(event) => setLimit(event.target.value)}
                  />
                </div>
              ) : null}
              {referenceRate ? (
                <div className="cloud-setup-rate">
                  <p className="hint">
                    Reference rate: USD {referenceRate.hourlyUsd}/hour · checked{" "}
                    {referenceRate.verifiedOn}
                  </p>
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={busy}
                    onClick={() => setManualRate(!manualRate)}
                  >
                    {manualRate ? "Use reference rate" : "Enter my account rate"}
                  </button>
                </div>
              ) : null}
              {release ? (
                <button
                  type="button"
                  className="btn small ghost"
                  disabled={busy}
                  onClick={() => {
                    setCustom(!custom);
                    setError("");
                  }}
                >
                  {custom ? "Use prebuilt template" : "Use a custom template"}
                </button>
              ) : null}
            </div>
          </details>
        ) : null}
        {limitBelowEstimate ? (
          <p className="hint warn" role="alert">
            {invalid}
          </p>
        ) : null}
        {!sandboxKind && !missingField && invalid ? <p className="hint warn">{invalid}</p> : null}
        {missingFingerprint && (values.fingerprint || values.pairing) ? (
          <p className="hint warn">Enter a valid SHA-256 worker TLS fingerprint.</p>
        ) : null}
        {error ? (
          <p className="hint warn" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      <div className={stickyActions ? "modal-actions cloud-setup-actions" : "cloud-setup-actions"}>
        <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
          Back to task
        </button>
        <div className="cloud-setup-launch">
          {stickyActions && sandboxKind && hasLimit ? (
            <span className="hint cloud-setup-launch-summary">Limit: USD {maxUsd}</span>
          ) : null}
          <button type="submit" form={id} className="btn primary" disabled={!canLaunch}>
            {busy ? `Verifying ${cloudSetupNames[kind]}…` : "Verify and launch"}
          </button>
        </div>
      </div>
    </>
  );
}
