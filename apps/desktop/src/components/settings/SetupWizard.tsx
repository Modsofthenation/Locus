import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/layout/Modal";
import type { AiProvider, LocusConfig } from "@locus/shared";
import { DEFAULT_DOCKER_IMAGE, hasUsableKey, isLocalOpenAiBase, t } from "@locus/shared";
import { api } from "@/lib/api";
import { loadLastAgent, pickProvider, saveLastAgent } from "@/lib/lastAgent";
import { useStore } from "@/state/store";
import { Mascot } from "@/components/layout/Mascot";
import { Select } from "@/components/layout/Select";
import { QemuInstallStatus } from "./SettingsCards";
import { SampleTaskButton } from "./SampleTaskButton";
import { sampleTaskReady } from "@/lib/sampleTask";

export function SetupWizard() {
  const { state, dispatch } = useStore();
  const setup = state.setup;
  const config = state.config;
  const [providerId, setProviderId] = useState(pickProvider(config?.providers ?? [])?.id ?? "");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<"image" | "save" | "qemu" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restartNote, setRestartNote] = useState<string | null>(null);
  /** Result of the test call after saving: what answered, or why it didn't. */
  const [verified, setVerified] = useState<{ ok: boolean; text: string } | null>(null);
  /** No-key providers found on this machine (running local model server, signed-in CLI). */
  const [detected, setDetected] = useState<DetectedProvider[]>([]);
  /** Keyless providers hide the key field; this reveals it (e.g. a proxied local server). */
  const [showKey, setShowKey] = useState(false);
  /** Once the person picks a provider, detection no longer changes the selection. */
  const userPicked = useRef(false);
  /** The config just saved in this click; render-time `config` is stale until the next render. */
  const savedConfig = useRef<LocusConfig | null>(null);
  const needsDetect = Boolean(state.setupOpen && setup && config && !setup.hasProvider);

  useEffect(() => {
    if (!needsDetect) return;
    let cancelled = false;
    // Wrapped so an api without the route (older server, test mocks) is just "nothing found".
    Promise.resolve()
      .then(() => api.detectSetupProviders())
      .then((res) => {
        if (cancelled) return;
        const found = Array.isArray(res?.detected) ? res.detected : [];
        setDetected(found);
        const best =
          found.find((row) => row.source !== "local-server" || row.models?.length) ?? found[0];
        if (best && !userPicked.current) {
          setProviderId(best.id);
          setApiKey("");
          setShowKey(false);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [needsDetect]);

  if (!state.setupOpen || !setup || !config) return null;
  const current = config;
  const dockerFound = setup.dockerFound;
  // Swarm is a Labs workspace (docs/product-focus.md); first run keeps the saved mode or
  // Developer, and Settings is where to switch.
  const productMode = current.productMode ?? "developer";
  const provider =
    current.providers.find((p) => p.id === providerId) ??
    pickProvider(current.providers) ??
    current.providers[0];

  async function refresh() {
    const next = await api.setup();
    dispatch({ type: "setup", setup: next });
    return next;
  }

  async function persist(next: LocusConfig) {
    const saved = await api.saveConfig(next);
    savedConfig.current = saved;
    dispatch({ type: "config", config: saved });
    return refresh();
  }

  async function fetchUbuntu() {
    setBusy("image");
    setError(null);
    try {
      const downloaded = await api.fetchCloudImage("ubuntu");
      const templates = current.templates.map((t) =>
        t.os === "ubuntu" ? { ...t, isoPath: downloaded.path } : t,
      );
      await persist({ ...current, templates });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed");
    } finally {
      setBusy(null);
    }
  }

  async function installQemu() {
    setBusy("qemu");
    setError(null);
    setRestartNote(null);
    try {
      const result = await api.installHypervisor();
      dispatch({ type: "setup", setup: result.setup });
      if (result.restartRequired && result.qemuFound) {
        setRestartNote("QEMU is installed. Restart Locus to switch off the mock hypervisor.");
      } else if (result.qemuFound) {
        setRestartNote(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not install QEMU");
    } finally {
      setBusy(null);
    }
  }

  /** Save and enable the chosen provider, then check it answers. True when it is ready to use. */
  async function saveProvider(): Promise<boolean> {
    if (!provider) return false;
    setBusy("save");
    setError(null);
    setVerified(null);
    try {
      const key = apiKey.trim();
      const local = isLocalOpenAiBase(provider.baseUrl);
      // A local server (Ollama, LM Studio) only has the models someone pulled.
      // Ask it, so the default isn't a model that isn't there.
      let models: string[] | null = null;
      if (local) {
        models = await api
          .providerModels(provider.id, key ? { apiKey: key } : {})
          .then((res) => res.models)
          .catch(() => null);
      }
      const defaultModel =
        models?.length && !models.includes(provider.defaultModel)
          ? models[0]!
          : provider.defaultModel;
      const providers = current.providers.map((p) =>
        p.id === provider.id
          ? {
              ...p,
              apiKey: key || p.apiKey,
              enabled: true,
              defaultModel,
              ...(models?.length ? { models } : {}),
            }
          : p,
      );
      await persist({ ...current, providers });
      setApiKey("");
      if (local && models && models.length === 0) {
        setVerified({
          ok: false,
          text: `${provider.name} is running but has no models yet. Pull one (for example \`ollama pull llama3.2\`), then pick it in the composer.`,
        });
        return false;
      }
      const started = performance.now();
      try {
        const result = await api.testProvider(provider.id);
        const ms = Math.round(performance.now() - started);
        setVerified(
          result.ok
            ? { ok: true, text: `${provider.name} · ${defaultModel} · responded in ${ms} ms` }
            : { ok: false, text: `${provider.name} saved, but the test call failed.` },
        );
        return Boolean(result.ok);
      } catch (err) {
        setVerified({
          ok: false,
          text: `${provider.name} saved, but the test call failed: ${
            err instanceof Error ? err.message : "no response"
          }`,
        });
        return false;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save provider");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function checkAgain() {
    setBusy("check");
    setError(null);
    try {
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh setup");
    } finally {
      setBusy(null);
    }
  }

  async function finish(complete: boolean, runtime?: "docker" | "host") {
    const chosen = runtime ?? (dockerFound ? "docker" : "host");
    setBusy("save");
    setError(null);
    try {
      const base = savedConfig.current ?? current;
      await persist({
        ...base,
        setupCompleted: true,
        productMode,
        setupFirstTask: base.setupFirstTask ?? "pending",
      });
      dispatch({ type: "setupOpen", open: false });
      if (complete) {
        const last = loadLastAgent();
        saveLastAgent({
          ...last,
          runtime: chosen,
          ...(chosen === "docker" ? { dockerImage: DEFAULT_DOCKER_IMAGE } : {}),
        });
        dispatch({ type: "section", section: "agents" });
        dispatch({ type: "select", id: null });
        // Messenger shell wants the computer column open after setup.
        if (productMode === "swarm" && state.vmCollapsed) {
          dispatch({ type: "toggleVmPane" });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
      if (!complete) dispatch({ type: "setupOpen", open: false });
    } finally {
      setBusy(null);
    }
  }

  /**
   * The one primary action. With no provider ready yet it saves and checks the chosen one
   * first (keyless providers need nothing else); a failed check keeps the wizard open with
   * the reason, and pressing it again goes on with the saved provider.
   */
  async function onContinue(runtime?: "docker" | "host") {
    if (!setup?.hasProvider) {
      const ok = await saveProvider();
      if (!ok) return;
    }
    await finish(true, runtime);
  }

  /** Try a sample task: save setup like Continue, then hand the saved config to the sample run. */
  async function finishForSample(): Promise<LocusConfig | null> {
    // Same as Continue: a chosen provider that isn't saved yet is saved and enabled first.
    if (!setup?.hasProvider && canSaveProvider) {
      const ok = await saveProvider();
      if (!ok) return null;
    }
    setBusy("save");
    setError(null);
    try {
      const saved = await api.saveConfig({
        ...(savedConfig.current ?? current),
        setupCompleted: true,
        productMode,
        setupFirstTask: "done",
      });
      dispatch({ type: "config", config: saved });
      await refresh();
      dispatch({ type: "setupOpen", open: false });
      if (productMode === "swarm" && state.vmCollapsed) dispatch({ type: "toggleVmPane" });
      return saved;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
      return null;
    } finally {
      setBusy(null);
    }
  }

  const hostLabel = setup.hostOs?.label;
  const keyOptional = hasUsableKey("", provider?.baseUrl, provider?.kind);
  const enabledProvider = current.providers.find((p) => p.enabled);
  // Ready, or a provider Continue can save: keyless, or with a key typed in.
  const canSaveProvider = Boolean(provider && (keyOptional || apiKey.trim()));
  const canContinue = setup.ready || canSaveProvider;
  const found = provider ? detected.find((row) => row.id === provider.id) : undefined;
  const detectedNote = !found
    ? null
    : found.source === "cli"
      ? `${found.name} is installed and signed in on this machine. No key needed.`
      : found.models?.length
        ? `Found ${found.name} running on this machine with ${found.models.length} ${
            found.models.length === 1 ? "model" : "models"
          }. No key needed.`
        : `${found.name} is running but has no models yet. Pull one (for example \`ollama pull llama3.2\`).`;
  // Order: free tier, then no-key local servers and CLIs, then cloud keys; the
  // hint says what each needs instead of one flat list of 18 names.
  const providerOptions = [...current.providers]
    .map((p, index) => ({ p, index, group: providerGroup(p) }))
    .sort((a, b) => a.group.rank - b.group.rank || a.index - b.index)
    .map(({ p, group }) => ({ value: p.id, label: p.name, hint: group.hint }));

  return (
    <Modal
      titleId="setup-wizard-title"
      className="setup-wizard-modal"
      closeOnBackdrop={false}
      onClose={() => dispatch({ type: "setupOpen", open: false })}
    >
      <div className="setup-hero">
        <Mascot pose="idle" size={48} />
        <div>
          <h2 id="setup-wizard-title">Set up Locus</h2>
          <p className="scrim-note setup-hero-lead">
            {hostLabel ? `Detected ${hostLabel}. ` : null}
            {setup.hasProvider
              ? "A provider is ready, so you can start chatting on this machine."
              : "Pick a model provider, then start chatting on this machine."}{" "}
            Docker and QEMU are optional if you want a container or a full guest desktop later.
          </p>
          <p className="hint">{t("setup.firstTask.hint")}</p>
        </div>
      </div>
      <ol className="setup-list">
        <li className={setup.hasProvider ? "ok" : "todo"}>
          <strong>Model provider</strong>
          <span className={verified && !verified.ok ? "hint warn-text" : undefined}>
            {setup.hasProvider
              ? (verified?.text ??
                (enabledProvider
                  ? `${enabledProvider.name} · ${enabledProvider.defaultModel} is enabled.`
                  : "An enabled provider can answer chat."))
              : "Choose a cloud provider with an API key, a local model server, or a coding CLI you’re signed in to."}
          </span>
          {!setup.hasProvider && (
            <div className="setup-provider">
              <Select
                ariaLabel="Provider"
                value={provider?.id ?? ""}
                options={providerOptions}
                onChange={(id) => {
                  userPicked.current = true;
                  setProviderId(id);
                  setApiKey("");
                  setShowKey(false);
                  setVerified(null);
                }}
              />
              {keyOptional && !showKey ? (
                <button
                  type="button"
                  className="linkish setup-key-toggle"
                  onClick={() => setShowKey(true)}
                >
                  Use an API key
                </button>
              ) : (
                <input
                  type="password"
                  aria-label={keyOptional ? "Optional API key" : "API key"}
                  placeholder={keyPlaceholder(provider)}
                  value={apiKey}
                  onChange={(e) => {
                    userPicked.current = true;
                    setApiKey(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && canContinue && busy === null) {
                      e.preventDefault();
                      void onContinue(dockerFound ? undefined : "host");
                    }
                  }}
                />
              )}
              {detectedNote ? (
                <span className="hint setup-detected" data-testid="setup-detected">
                  {detectedNote}
                </span>
              ) : null}
            </div>
          )}
        </li>
      </ol>
      <details className="setup-later">
        <summary>Optional runtime setup</summary>
        <ol className="setup-list">
          <li className={setup.dockerFound ? "ok" : "todo"}>
            <strong>Docker (recommended)</strong>
            <span>
              {setup.dockerFound
                ? "Docker CLI found. New agents start in a container. Host remains available on the composer for trusted local folders."
                : "Docker CLI is not on PATH. Install Docker Desktop or the Docker CLI, then check again. Host agents still work without Docker."}
            </span>
            {!setup.dockerFound && (
              <button
                className="btn small"
                disabled={busy !== null}
                onClick={() => void checkAgain()}
              >
                {busy === "check" ? "Checking…" : "Check again"}
              </button>
            )}
          </li>
          <li className={setup.qemuFound && setup.linuxImageReady ? "ok" : "todo"}>
            <strong>VM desktop (optional)</strong>
            <span>
              {setup.qemuFound
                ? `QEMU found on ${hostLabel} · ${setup.kvmLabel}`
                : `QEMU missing on ${hostLabel}. VM agents need QEMU — install it or use Docker / Host.`}
            </span>
            {!setup.qemuFound && setup.qemuHint ? (
              <code className="setup-cmd">{setup.qemuHint}</code>
            ) : null}
            <span>
              {setup.linuxImageReady
                ? "Ubuntu or Debian image is ready. After the first VM boots, save a golden image so the next agent skips install."
                : "Fetch the Ubuntu 24.04 cloud image (recommended — much faster than an ISO install), then save a golden image after first boot."}
            </span>
            <QemuInstallStatus progress={state.qemuInstall} />
            {!setup.qemuFound &&
              !setup.qemuInstall?.canInstall &&
              setup.qemuInstall?.manualHint && <span>{setup.qemuInstall.manualHint}</span>}
            {(!setup.qemuFound && setup.qemuInstall?.canInstall) || !setup.linuxImageReady ? (
              <div className="setup-step-actions">
                {!setup.qemuFound && setup.qemuInstall?.canInstall && (
                  <button
                    className="btn small"
                    disabled={busy !== null}
                    onClick={() => void installQemu()}
                  >
                    {busy === "qemu" ||
                    (state.qemuInstall && !state.qemuInstall.done && !state.qemuInstall.error)
                      ? "Installing QEMU…"
                      : "Install QEMU"}
                  </button>
                )}
                {!setup.linuxImageReady && (
                  <button
                    className="btn small"
                    disabled={busy !== null}
                    onClick={() => void fetchUbuntu()}
                  >
                    {busy === "image" ? "Downloading…" : "Fetch Ubuntu 24.04"}
                  </button>
                )}
              </div>
            ) : null}
          </li>
        </ol>
      </details>
      {restartNote && <p className="scrim-note">{restartNote}</p>}
      {error && (
        <p className="scrim-note" style={{ color: "var(--danger)" }}>
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button className="btn ghost" disabled={busy !== null} onClick={() => void finish(false)}>
          Skip for now
        </button>
        {sampleTaskReady(setup, current) ? (
          <SampleTaskButton
            className="btn"
            disabled={busy !== null}
            productMode={productMode}
            beforeStart={finishForSample}
          />
        ) : null}
        {setup.dockerFound ? (
          <button
            className="btn primary"
            disabled={busy !== null || !canContinue}
            onClick={() => void onContinue()}
          >
            {busy === "save" && !setup.hasProvider ? "Checking…" : "Continue"}
          </button>
        ) : (
          <button
            className="btn primary"
            disabled={busy !== null || !canContinue}
            onClick={() => void onContinue("host")}
          >
            {busy === "save" && !setup.hasProvider ? "Checking…" : "Use Host instead"}
          </button>
        )}
      </div>
    </Modal>
  );
}

function providerGroup(p: AiProvider): { rank: number; hint: string } {
  if (p.kind === "opencode") return { rank: 0, hint: "Free tier · key" };
  if (p.kind.endsWith("-cli")) return { rank: 2, hint: "CLI login · no key" };
  if (p.kind === "claude-code") return { rank: 2, hint: "CLI login · no key" };
  if (isLocalOpenAiBase(p.baseUrl)) return { rank: 1, hint: "Local · no key" };
  return { rank: 3, hint: "API key" };
}

type DetectedProvider = {
  id: string;
  name: string;
  source: "local-server" | "cli";
  models?: string[];
};

function keyPlaceholder(provider?: AiProvider): string {
  switch (provider?.kind) {
    case "cursor-cli":
      return "optional — uses agent login";
    case "claude-code":
      return "optional — uses claude login";
    case "codex-cli":
      return "optional — uses codex login";
    case "kiro-cli":
      return "optional — uses kiro-cli login";
    case "cli-agent":
      return "optional — uses the CLI's own login";
    default:
      return isLocalOpenAiBase(provider?.baseUrl) ? "Optional for localhost" : "API key";
  }
}
