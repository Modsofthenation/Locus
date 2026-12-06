import {
  AGENT_RUNTIMES,
  DEFAULT_DOCKER_IMAGES,
  parseDockerImage,
  workerKind,
  workerWhereLabel,
  type AgentRuntime,
  type WorkerBackend,
} from "@locus/shared";
import { useEffect, useRef, useState, type Ref } from "react";
import { api } from "@/lib/api";
import { IconContainer, IconFolder, IconFrame } from "@/components/layout/Icons";
import type { ReactNode } from "react";

const RUNTIME_LABEL: Record<AgentRuntime, string> = {
  docker: "Docker",
  vm: "VM",
  host: "Host",
};

export function RuntimeToggle({
  value,
  onChange,
  runtimes = AGENT_RUNTIMES,
  disabledRuntimes = [],
  unavailable = {},
}: {
  value: AgentRuntime;
  onChange: (runtime: AgentRuntime) => void;
  runtimes?: AgentRuntime[];
  disabledRuntimes?: AgentRuntime[];
  /** Shown but not selectable, with the reason as its tooltip. */
  unavailable?: Partial<Record<AgentRuntime, string>>;
}) {
  const options = runtimes.length ? runtimes : AGENT_RUNTIMES;
  return (
    <div className="runtime-toggle" role="tablist" aria-label="Agent runtime">
      {options.map((runtime) => {
        const reason = unavailable[runtime];
        return (
          <button
            key={runtime}
            type="button"
            role="tab"
            aria-selected={value === runtime}
            className={value === runtime ? "active" : reason ? "is-unavailable" : ""}
            disabled={disabledRuntimes.includes(runtime)}
            aria-disabled={reason ? true : undefined}
            title={reason}
            onClick={() => {
              if (reason || disabledRuntimes.includes(runtime)) return;
              onChange(runtime);
            }}
          >
            {RUNTIME_LABEL[runtime]}
          </button>
        );
      })}
    </div>
  );
}

const RUNTIME_CARD: Record<AgentRuntime, { icon: ReactNode; blurb: string }> = {
  docker: { icon: <IconContainer />, blurb: "Isolated container. The everyday choice." },
  vm: { icon: <IconFrame />, blurb: "Full QEMU desktop for Windows and installer QA." },
  host: { icon: <IconFolder />, blurb: "A folder on this machine. No sandbox." },
};

/** Runtime choice as described cards; same tablist contract as RuntimeToggle. */
export function RuntimeCards({
  value,
  onChange,
  disabledRuntimes = [],
  notes = {},
}: {
  value: AgentRuntime;
  onChange: (runtime: AgentRuntime) => void;
  disabledRuntimes?: AgentRuntime[];
  /** Short status under a card's blurb, e.g. "Not detected". */
  notes?: Partial<Record<AgentRuntime, string>>;
}) {
  return (
    <div className="runtime-cards" role="tablist" aria-label="Agent runtime">
      {AGENT_RUNTIMES.map((runtime) => {
        const disabled = disabledRuntimes.includes(runtime);
        const note = disabled ? "Blocked by policy" : notes[runtime];
        return (
          <button
            key={runtime}
            type="button"
            role="tab"
            aria-selected={value === runtime}
            className={`runtime-card${value === runtime ? " active" : ""}`}
            disabled={disabled}
            onClick={() => onChange(runtime)}
          >
            <span className="runtime-card-head">
              <span className="runtime-card-icon" aria-hidden="true">
                {RUNTIME_CARD[runtime].icon}
              </span>
              {RUNTIME_LABEL[runtime]}
            </span>
            <span className="runtime-card-blurb">{RUNTIME_CARD[runtime].blurb}</span>
            {note ? <span className="runtime-card-note">{note}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

type WhereLive = "checking" | "live" | "unreachable";

export function PlacementToggle({
  workers,
  value,
  onChange,
  settingUpCloud = false,
  cloudButtonRef,
  onSetUpCloud,
}: {
  workers: WorkerBackend[];
  value: string;
  onChange: (backendId: string) => void;
  settingUpCloud?: boolean;
  cloudButtonRef?: Ref<HTMLButtonElement>;
  onSetUpCloud?: () => void;
}) {
  const cloudButton = useRef<HTMLButtonElement>(null);
  const wasSettingUpCloud = useRef(false);
  useEffect(() => {
    if (!settingUpCloud && wasSettingUpCloud.current) cloudButton.current?.focus();
    wasSettingUpCloud.current = settingUpCloud;
  }, [settingUpCloud]);

  const [live, setLive] = useState<Record<string, WhereLive>>({});
  const probeKey = workers
    .filter((row) => workerKind(row) !== "fargate" && row.url)
    .map((row) => row.id)
    .join(",");

  useEffect(() => {
    const ids = probeKey ? probeKey.split(",") : [];
    if (!ids.length) {
      setLive({});
      return;
    }
    let cancelled = false;
    setLive(Object.fromEntries(ids.map((id) => [id, "checking" as const])));
    const probe = api.workersStatus;
    if (typeof probe !== "function") return;
    void probe()
      .then((rows) => {
        if (cancelled) return;
        const next: Record<string, WhereLive> = {};
        for (const row of rows) {
          if (row.skipped) continue;
          next[row.id] = row.live ? "live" : "unreachable";
        }
        setLive(next);
      })
      .catch(() => {
        if (!cancelled) setLive({});
      });
    return () => {
      cancelled = true;
    };
  }, [probeKey]);

  if (settingUpCloud) return null;
  if (!workers.length && !onSetUpCloud) return null;
  return (
    <div className="where-picker">
      <p className="where-label">Where</p>
      <div className={onSetUpCloud ? "where-actions has-cloud-setup" : "where-actions"}>
        <div className="runtime-toggle" role="tablist" aria-label="Where">
          <button
            type="button"
            role="tab"
            aria-selected={!value}
            className={!value ? "active" : ""}
            onClick={() => onChange("")}
          >
            This machine
          </button>
          {workers.map((worker) => {
            const status = live[worker.id];
            return (
              <button
                key={worker.id}
                type="button"
                role="tab"
                data-worker-id={worker.id}
                aria-selected={value === worker.id}
                className={value === worker.id ? "active" : ""}
                title={
                  status === "live"
                    ? "Reachable"
                    : status === "unreachable"
                      ? "Unreachable"
                      : status === "checking"
                        ? "Checking…"
                        : undefined
                }
                onClick={() => onChange(worker.id)}
              >
                {workerWhereLabel(worker)}
                {status === "live" ? (
                  <span className="where-live"> live</span>
                ) : status === "unreachable" ? (
                  <span className="where-unreachable"> unreachable</span>
                ) : null}
              </button>
            );
          })}
        </div>
        {onSetUpCloud ? (
          <button
            ref={cloudButtonRef ?? cloudButton}
            type="button"
            className="btn small ghost"
            onClick={onSetUpCloud}
          >
            Set up cloud
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function DockerImageField({
  value,
  onChange,
}: {
  value: string;
  onChange: (image: string) => void;
}) {
  const parsed = parseDockerImage(value);
  return (
    <div className="docker-image-field">
      <div className="image-chips">
        {DEFAULT_DOCKER_IMAGES.map((item) => (
          <button
            key={item.image}
            type="button"
            className={`btn chip ${parseDockerImage(value) === parseDockerImage(item.image) ? "on" : ""}`}
            title={item.summary}
            onClick={() => onChange(item.image)}
          >
            {item.name}
          </button>
        ))}
      </div>
      <div className="field">
        <label>Docker image</label>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="locus/agent or ghcr.io/org/image:tag"
          spellCheck={false}
        />
        {!parsed && value.trim() ? (
          <p className="hint">Use a plain image name — no spaces or shell characters.</p>
        ) : null}
      </div>
    </div>
  );
}
