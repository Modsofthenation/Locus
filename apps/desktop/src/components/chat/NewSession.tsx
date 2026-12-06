import type {
  AgentRuntime,
  AgentSession,
  AutonomyTier,
  CreateSessionInput,
  GoldenImage,
  GuestOs,
  HardwareOverride,
  NamedEnvironment,
  NetworkJail,
  CodexReasoningEffort,
  VisionMode,
  WorktreeAgentSpec,
  WorkerBackend,
} from "@locus/shared";
import { CloudSetup } from "@/components/settings/CloudSetup";
import { cloudSetupRuntime, type CloudSetupKind } from "@/components/settings/cloudSetupProviders";
import {
  DEFAULT_DOCKER_IMAGE,
  WORKER_COUNT_MAX,
  WORKER_GROUP_MAX,
  applyNamedEnvironment,
  defaultNetworkJail,
  isNetworkJail,
  latestGoldenImage,
  matchRepoHardware,
  parseAutonomyTier,
  parseDockerImage,
  parseRepoUrl,
  parseSpendUsd,
  pickConfiguredOs,
  policyAllowsAutonomous,
  policyAllowsHostAgents,
  policyAllowsLiveChrome,
  policyForcedJail,
  workerIsMetered,
  workerPlacementHint,
  workerRunsInTask,
  workerWhereLabel,
} from "@locus/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { FormTabs, Select } from "@/components/layout/Select";
import {
  AUTONOMY_SELECT_OPTIONS,
  JAIL_SELECT_OPTIONS,
  LIVE_CHROME_SELECT_OPTIONS,
  VISION_SELECT_OPTIONS,
  WEB_SEARCH_SELECT_OPTIONS,
} from "@/lib/formOptions";
import { Modal } from "@/components/layout/Modal";
import { suggestedHardware } from "@/lib/hardware";
import {
  loadLastAgent,
  preferredRuntime,
  rememberedWorkerId,
  resolveAgentDefaults,
  saveLastAgent,
} from "@/lib/lastAgent";
import { api } from "@/lib/api";
import { useStore } from "@/state/store";
import { HardwareFields } from "@/components/settings/HardwareFields";
import { CodexReasoningPicker, ModelPicker } from "@/components/settings/ModelPicker";
import { OsPicker, OsSoloHint } from "@/components/settings/OsPicker";
import { RepoField, ComposerBranchPicker } from "@/components/codebase/RepoField";
import {
  DockerImageField,
  PlacementToggle,
  RuntimeCards,
} from "@/components/settings/RuntimePicker";
import { HostFolderField } from "@/components/workspace/HostFolderField";
import { EnvironmentPicker } from "@/components/settings/EnvironmentPicker";
import { AgentRows } from "@/components/workers/AgentRows";

export function NewSessionModal() {
  const { state, dispatch } = useStore();
  const templates = state.config?.templates ?? [];
  const providers = state.config?.providers ?? [];
  const workers = state.config?.workers ?? [];
  const prefs = loadLastAgent();
  const [os, setOs] = useState<GuestOs>(prefs.os);
  const [runtime, setRuntime] = useState<AgentRuntime>(
    preferredRuntime(prefs, state.setup?.dockerFound),
  );
  const [backendId, setBackendId] = useState("");
  const [cloudSetupKind, setCloudSetupKind] = useState<CloudSetupKind | null>(null);
  const cloudSetupOpen = cloudSetupKind !== null;
  const [dockerImage, setDockerImage] = useState(prefs.dockerImage ?? DEFAULT_DOCKER_IMAGE);
  const [hostDir, setHostDir] = useState(prefs.hostDir ?? "");
  const [templateId, setTemplateId] = useState("");
  const [providerId, setProviderId] = useState("");
  const [model, setModel] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState<CodexReasoningEffort | undefined>();
  const [prompt, setPrompt] = useState("");
  const [repo, setRepo] = useState("");
  const [repoId, setRepoId] = useState("");
  const [extraRepoIds, setExtraRepoIds] = useState<string[]>([]);
  const [ref, setRef] = useState("");
  const [startVm, setStartVm] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hwDirty, setHwDirty] = useState(false);
  const [cpuCores, setCpuCores] = useState(4);
  const [memoryMb, setMemoryMb] = useState(4096);
  const [diskSizeGb, setDiskSizeGb] = useState(40);
  const [imageId, setImageId] = useState("");
  const [instructions, setInstructions] = useState("");
  const [playbook, setPlaybook] = useState("");
  const [vision, setVision] = useState<VisionMode>("latest");
  const [webSearch, setWebSearch] = useState(false);
  const [liveChrome, setLiveChrome] = useState(false);
  const [allowedTools, setAllowedTools] = useState("");
  const [autonomy, setAutonomy] = useState<AutonomyTier>("guided");
  const [maxUsd, setMaxUsd] = useState("");
  const [network, setNetwork] = useState<NetworkJail>(defaultNetworkJail());
  const [netDirty, setNetDirty] = useState(false);
  const [namedEnvId, setNamedEnvId] = useState("");
  const [branchLock, setBranchLock] = useState(false);
  /** Extra agents beyond the primary model pick; non-empty means fan-out. */
  const [parallel, setParallel] = useState<WorktreeAgentSpec[]>([]);
  const [worktree, setWorktree] = useState(false);
  const [advancedTab, setAdvancedTab] = useState<CustomizeTab>("repo");
  /** Customize starts collapsed; it opens on Limits when a limit is already set. */
  const [moreOpen, setMoreOpen] = useState(false);
  const [images, setImages] = useState<GoldenImage[]>([]);
  const selectedWorker = workers.find((row) => row.id === backendId);
  /** Fargate: the agent gets its own task and runs as Host inside it; no runtime choice. */
  const cloudPlacement = Boolean(selectedWorker && workerRunsInTask(selectedWorker));

  const osTemplates = useMemo(() => templates.filter((t) => t.os === os), [templates, os]);
  const provider = providers.find((p) => p.id === providerId);
  const parsed = (() => {
    const linked = state.repos.find((row) => row.id === repoId);
    if (linked)
      return {
        forge: linked.checkout.forge,
        url: linked.checkout.url,
        accountId: linked.checkout.accountId,
      };
    const fromUrl = repo.trim() ? parseRepoUrl(repo) : null;
    return fromUrl ? { ...fromUrl, accountId: undefined as string | undefined } : null;
  })();
  const suggestion = suggestedHardware(
    state.config,
    os,
    templateId || osTemplates[0]?.id || "",
    parsed?.url,
  );
  const repoProfile = matchRepoHardware(state.config?.hardwareProfiles ?? [], parsed?.url, os);

  useEffect(() => {
    if (hwDirty) return;
    setCpuCores(suggestion.cpuCores);
    setMemoryMb(suggestion.memoryMb);
    setDiskSizeGb(suggestion.diskSizeGb);
  }, [suggestion.cpuCores, suggestion.memoryMb, suggestion.diskSizeGb, hwDirty]);

  useEffect(() => {
    if (!state.newOpen) return;
    const last = loadLastAgent();
    const nextWorker = rememberedWorkerId(last, state.config?.workers);
    let nextRuntime = state.newRuntime ?? preferredRuntime(last, state.setup?.dockerFound);
    if (nextRuntime === "host" && !policyAllowsHostAgents(state.config?.managedPolicy)) {
      nextRuntime = "docker";
    }
    const workerId = nextWorker;
    const nextOs =
      nextRuntime === "vm"
        ? pickConfiguredOs(state.config?.templates, state.newOs ?? last.os)
        : state.newOs && state.newOs !== "windows-11" && state.newOs !== "windows-10"
          ? state.newOs
          : last.os === "windows-11" || last.os === "windows-10"
            ? "ubuntu"
            : last.os;
    const defaults = resolveAgentDefaults(state.config, nextOs, last);
    setRuntime(nextRuntime);
    setBackendId(workerId);
    setDockerImage(state.newDockerImage || last.dockerImage || DEFAULT_DOCKER_IMAGE);
    setOs(nextOs);
    setTemplateId(defaults.templateId);
    setProviderId(defaults.providerId);
    setModel(defaults.model);
    setReasoningEffort(undefined);
    setPrompt(state.newPrompt);
    setHostDir(state.newHostDir || last.hostDir || "");
    setRepo(state.newRepoUrl || "");
    setRepoId(state.newRepoId || "");
    setExtraRepoIds(state.newExtraRepoIds || []);
    setRef(state.newRepoRef || "");
    setStartVm(nextRuntime !== "host");
    setError(null);
    setHwDirty(false);
    setImageId("");
    setInstructions(state.newInstructions);
    setPlaybook(state.newPlaybook);
    setVision(nextRuntime === "vm" ? "latest" : "off");
    setAllowedTools(state.newAllowedTools.join(", "));
    setAutonomy(parseAutonomyTier(state.config?.advanced.autonomy));
    setMaxUsd("");
    setNetDirty(false);
    setNetwork(policyForcedJail(state.config?.managedPolicy) ?? defaultNetworkJail());
    setNamedEnvId("");
    setBranchLock(false);
    setMoreOpen(false);
    setAdvancedTab("repo");
    void api
      .images()
      .then((rows) => {
        setImages(rows);
        setImageId(
          nextRuntime === "host" || workerId
            ? ""
            : (latestGoldenImage(rows, nextOs, nextRuntime === "docker" ? "docker" : "vm")?.id ??
                ""),
        );
      })
      .catch(() => setImages([]));
  }, [
    state.newOpen,
    state.newOs,
    state.newPrompt,
    state.newHostDir,
    state.newRepoId,
    state.newExtraRepoIds,
    state.newRepoUrl,
    state.newRepoRef,
  ]);

  useEffect(() => {
    if (!netDirty) {
      setNetwork(
        policyForcedJail(state.config?.managedPolicy) ?? defaultNetworkJail(imageId || undefined),
      );
    }
  }, [imageId, netDirty, state.config?.managedPolicy]);

  const dockerImages = images.filter((img) => img.runtime === "docker");
  const showWorkspaceImage = runtime === "docker" && dockerImages.length > 0 && !backendId;
  /** A value on the Limits tab differs from its default, so keep it on screen. */
  const advancedSet =
    Boolean(namedEnvId) ||
    maxUsd.trim() !== "" ||
    (runtime !== "host" && network !== defaultNetworkJail(imageId || undefined));
  useEffect(() => {
    if (!advancedSet) return;
    setMoreOpen(true);
    setAdvancedTab("limits");
  }, [advancedSet]);

  /** Focus the task when the dialog opens; leaving cloud setup returns focus to its button. */
  const taskRef = useRef<HTMLTextAreaElement>(null);
  const cloudButtonRef = useRef<HTMLButtonElement>(null);
  const wasSettingUpCloud = useRef(false);
  useEffect(() => {
    if (state.newOpen) taskRef.current?.focus();
  }, [state.newOpen]);
  useEffect(() => {
    if (!cloudSetupOpen && wasSettingUpCloud.current) cloudButtonRef.current?.focus();
    wasSettingUpCloud.current = cloudSetupOpen;
  }, [cloudSetupOpen]);

  if (!state.newOpen) return null;

  function applyEnv(env?: NamedEnvironment) {
    setNamedEnvId(env?.id ?? "");
    if (!env) return;
    const applied = applyNamedEnvironment(env);
    setRuntime(applied.runtime ?? env.runtime);
    setOs(applied.os ?? env.os);
    if (applied.dockerImage) setDockerImage(applied.dockerImage);
    if (applied.templateId) setTemplateId(applied.templateId);
    setBackendId(applied.backendId ?? "");
    setImageId(applied.imageId ?? "");
    if (applied.network) {
      setNetDirty(true);
      setNetwork(applied.network);
    }
    setMaxUsd(applied.maxUsd != null ? String(applied.maxUsd) : "");
    setInstructions(applied.instructions ?? instructions);
    setPlaybook(applied.playbook ?? playbook);
    if (applied.allowedTools?.length) setAllowedTools(applied.allowedTools.join(", "));
    if (applied.vision) setVision(applied.vision);
    setStartVm((applied.runtime ?? env.runtime) !== "host");
  }

  const canParallel =
    !cloudPlacement && ((runtime === "host" && !backendId) || runtime === "docker");

  async function submit(cloudWorker?: WorkerBackend) {
    setError(null);
    if (repo.trim() && !parsed) {
      setError("Enter a GitHub, GitLab, Bitbucket, Gitea, Forgejo, or Azure DevOps URL");
      return;
    }
    const override: HardwareOverride | undefined =
      cpuCores !== suggestion.cpuCores ||
      memoryMb !== suggestion.memoryMb ||
      diskSizeGb !== suggestion.diskSizeGb
        ? { cpuCores, memoryMb, diskSizeGb }
        : undefined;
    if (busy || (cloudSetupOpen && !cloudWorker)) return;
    const launchRuntime = cloudWorker ? cloudSetupRuntime(cloudWorker) : runtime;
    const launchBackendId = cloudWorker?.id ?? backendId;
    const launchHostDir = cloudWorker ? "" : hostDir;
    const hostChat = launchRuntime === "host";
    const fanout = !cloudWorker && canParallel && parallel.length > 0;
    if (fanout && !prompt.trim()) {
      setError("Write the task first — every agent gets the same prompt.");
      return;
    }
    const input: CreateSessionInput = {
      os:
        (launchRuntime === "docker" || hostChat) && (os === "windows-11" || os === "windows-10")
          ? "ubuntu"
          : os,
      templateId: templateId || osTemplates[0]?.id || (hostChat ? "host" : ""),
      runtime: launchRuntime,
      dockerImage:
        launchRuntime === "docker"
          ? (cloudWorker?.allowedImages?.[0] ?? parseDockerImage(dockerImage))
          : undefined,
      providerId,
      model: model || provider?.defaultModel || "",
      reasoningEffort: provider?.kind === "codex-cli" ? reasoningEffort : undefined,
      startVm: hostChat && !launchBackendId ? false : Boolean(cloudWorker) || startVm,
      hardware: launchRuntime === "vm" ? override : undefined,
      imageId: hostChat || cloudWorker ? undefined : imageId || undefined,
      network: hostChat ? undefined : network,
      instructions: instructions.trim() || undefined,
      playbook: playbook.trim() || undefined,
      vision: hostChat || cloudWorker ? "off" : vision,
      webSearch: webSearch || undefined,
      liveChrome: !cloudWorker && launchRuntime === "host" && liveChrome ? true : undefined,
      autonomy,
      maxUsd: maxUsd.trim() ? Number(maxUsd) : autonomy === "autonomous" ? 20 : undefined,
      allowedTools: (() => {
        const names = allowedTools
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean);
        return names.length ? names : undefined;
      })(),
      kind: state.newKind || undefined,
      repo: parsed
        ? {
            forge: parsed.forge,
            url: parsed.url,
            ref: ref.trim() || undefined,
            accountId: parsed.accountId,
          }
        : undefined,
      repoId: repoId || undefined,
      extraRepoIds: extraRepoIds.length ? extraRepoIds : undefined,
      ...(branchLock && (repoId || parsed) ? { branchLock: true } : {}),
      prompt: prompt.trim() || undefined,
      hostDir: hostChat ? launchHostDir.trim() || undefined : undefined,
      ...(hostChat && !launchBackendId && worktree && launchHostDir.trim() && !fanout
        ? { worktree: true }
        : {}),
      ...(launchBackendId ? { placement: "worker" as const, backendId: launchBackendId } : {}),
    };
    setBusy(true);
    try {
      let session: AgentSession;
      if (fanout) {
        const out = await api.fanout({
          create: { ...input, prompt: undefined },
          agents: [{ providerId: input.providerId, model: input.model }, ...parallel],
          prompt: prompt.trim(),
        });
        for (const worker of out.workers) dispatch({ type: "session", session: worker });
        session = out.parent;
      } else {
        session = await api.createSession(input);
      }
      saveLastAgent({
        os: input.os,
        runtime: launchRuntime,
        dockerImage: input.dockerImage,
        hostDir:
          hostChat && !launchBackendId
            ? launchHostDir.trim() || undefined
            : loadLastAgent().hostDir,
        providerId: input.providerId,
        model: input.model,
        placement: launchBackendId ? "worker" : "local",
        backendId: launchBackendId || undefined,
      });
      dispatch({ type: "session", session });
      dispatch({ type: "select", id: session.id });
      dispatch({ type: "new", open: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create session");
    } finally {
      setBusy(false);
    }
  }

  const defaultVision: VisionMode = runtime === "vm" ? "latest" : "off";
  /** Which Customize tabs hold a value that differs from its default. */
  const changed: Record<CustomizeTab, boolean> = {
    repo: Boolean(repoId || repo.trim() || ref.trim() || extraRepoIds.length || branchLock),
    behavior:
      autonomy !== parseAutonomyTier(state.config?.advanced.autonomy) ||
      Boolean(instructions.trim() || playbook.trim()),
    tools:
      (runtime !== "host" && vision !== defaultVision) ||
      webSearch ||
      liveChrome ||
      Boolean(allowedTools.trim()),
    machine:
      (runtime === "vm" && hwDirty) ||
      (runtime !== "host" && !startVm) ||
      (showWorkspaceImage && imageId !== (latestGoldenImage(images, os, "docker")?.id ?? "")),
    limits: advancedSet,
  };
  /** Host and in-task cloud agents have no machine of their own to configure. */
  const customizeTabs = CUSTOMIZE_TABS.filter(
    (tab) => tab.id !== "machine" || (runtime !== "host" && !cloudPlacement),
  );
  const activeTab = customizeTabs.some((tab) => tab.id === advancedTab) ? advancedTab : "repo";
  const changedCount = Object.values(changed).filter(Boolean).length;
  const fanoutCount = canParallel && parallel.length ? parallel.length + 1 : 0;
  const submitLabel = busy
    ? "Creating…"
    : fanoutCount
      ? `Start ${fanoutCount} agents`
      : runtime === "host"
        ? "Start chat"
        : "Create agent";
  const submitDisabled = busy || (runtime === "docker" && !parseDockerImage(dockerImage));
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const summary = [
    cloudPlacement
      ? selectedWorker
        ? workerWhereLabel(selectedWorker)
        : "Cloud"
      : RUNTIME_SUMMARY[runtime],
    cloudPlacement
      ? ""
      : runtime === "docker"
        ? parseDockerImage(dockerImage) || dockerImage.trim()
        : runtime === "vm"
          ? (osTemplates.find((t) => t.id === templateId)?.name ?? os)
          : hostDir.trim()
            ? folderName(hostDir)
            : "no folder",
    model || provider?.defaultModel || "",
  ].filter(Boolean);

  return (
    <Modal
      titleId="new-session-title"
      className={cloudSetupOpen ? "new-session-cloud" : "new-agent"}
      backdropClassName={cloudSetupOpen ? "new-session-cloud-backdrop" : undefined}
      onClose={() => dispatch({ type: "new", open: false })}
    >
      <h2 id="new-session-title">{cloudSetupOpen ? "Set up cloud" : "New agent"}</h2>
      {!cloudSetupOpen ? (
        <>
          <section className="new-agent-task">
            <label htmlFor="new-agent-task" className="new-agent-label">
              What should it do?
            </label>
            <textarea
              id="new-agent-task"
              value={prompt}
              rows={4}
              ref={taskRef}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !submitDisabled) {
                  e.preventDefault();
                  void submit();
                }
              }}
              placeholder={
                fanoutCount
                  ? "Describe the task. Every agent gets the same prompt."
                  : "Fix a failing test, add a feature, review a PR…"
              }
            />
            <p className="new-agent-task-foot">
              <span>
                {cloudPlacement || runtime === "host"
                  ? "Optional — sent as the first message."
                  : runtime === "docker"
                    ? "Optional — sent once the container is up."
                    : "Optional — sent once the VM has booted."}
              </span>
              <span>
                <kbd>{isMac ? "⌘" : "Ctrl"}</kbd>
                <kbd>↵</kbd> to start
              </span>
            </p>
          </section>

          <section className="new-agent-section" aria-labelledby="new-agent-where">
            <div className="new-agent-section-head">
              <h3 id="new-agent-where" className="new-agent-label">
                Where it runs
              </h3>
            </div>
            <PlacementToggle
              workers={workers}
              value={backendId}
              settingUpCloud={cloudSetupOpen}
              cloudButtonRef={cloudButtonRef}
              onSetUpCloud={() => setCloudSetupKind("e2b")}
              onChange={(id) => {
                setBackendId(id);
                if (id) {
                  setVision("off");
                  setStartVm(true);
                  setImageId("");
                  const picked = workers.find((row) => row.id === id);
                  if (picked && workerRunsInTask(picked)) {
                    setRuntime("host");
                    setHostDir("");
                    setWorktree(false);
                  }
                }
              }}
            />
            {cloudPlacement ? null : (
              <RuntimeCards
                value={runtime}
                disabledRuntimes={
                  policyAllowsHostAgents(state.config?.managedPolicy) ? [] : ["host"]
                }
                notes={state.setup?.dockerFound === false ? { docker: "Docker not detected" } : {}}
                onChange={(next) => {
                  setRuntime(next);
                  const nextOs =
                    next !== "vm" && (os === "windows-11" || os === "windows-10") ? "ubuntu" : os;
                  if (nextOs !== os) setOs(nextOs);
                  setVision(next === "vm" ? "latest" : "off");
                  setStartVm(next !== "host" || Boolean(backendId));
                  if (next === "host") setAllowedTools("");
                  setImageId(
                    next === "host" || backendId
                      ? ""
                      : (latestGoldenImage(images, nextOs, next === "docker" ? "docker" : "vm")
                          ?.id ?? ""),
                  );
                }}
              />
            )}
            {backendId ? (
              <p className="hint">{workerPlacementHint(selectedWorker, runtime)}</p>
            ) : null}
            {runtime === "host" && !cloudPlacement ? (
              <HostFolderField value={hostDir} onChange={setHostDir} remote={Boolean(backendId)} />
            ) : null}
            {cloudPlacement ? null : runtime === "docker" ? (
              <DockerImageField value={dockerImage} onChange={setDockerImage} />
            ) : runtime === "vm" ? (
              <>
                <OsPicker
                  templates={templates}
                  value={os}
                  onChange={(next) => {
                    setOs(next);
                    const defaults = resolveAgentDefaults(state.config, next, loadLastAgent());
                    setTemplateId(defaults.templateId);
                    setHwDirty(false);
                    setImageId(latestGoldenImage(images, next)?.id ?? "");
                  }}
                />
                <OsSoloHint templates={templates} os={os} />
              </>
            ) : null}
            {!cloudPlacement &&
            runtime === "host" &&
            !backendId &&
            hostDir.trim() &&
            parallel.length === 0 ? (
              <label className="check new-agent-check">
                <input
                  type="checkbox"
                  checked={worktree}
                  onChange={(e) => setWorktree(e.target.checked)}
                />
                <span>
                  Work in a new git worktree and branch
                  <small>This folder stays untouched.</small>
                </span>
              </label>
            ) : null}
          </section>

          <section className="new-agent-section" aria-labelledby="new-agent-model">
            <div className="new-agent-section-head">
              <h3 id="new-agent-model" className="new-agent-label">
                Model
              </h3>
            </div>
            <ModelPicker
              providers={providers}
              providerId={providerId}
              model={model}
              showCosts={false}
              onChange={(next) => {
                setProviderId(next.providerId);
                setModel(next.model);
                setReasoningEffort(undefined);
              }}
            />
            <CodexReasoningPicker
              provider={provider}
              model={model}
              value={reasoningEffort}
              onChange={setReasoningEffort}
            />
            {canParallel ? (
              <details className="new-agent-disclosure parallel-agents" open={parallel.length > 0}>
                <summary>
                  <span className="new-agent-disclosure-title">Run in parallel</span>
                  <span className="new-agent-disclosure-meta">
                    {parallel.length
                      ? `${parallel.length + 1} agents`
                      : "Compare several models on the same task"}
                  </span>
                </summary>
                <p className="hint">
                  {runtime === "host"
                    ? "Each agent gets its own git worktree and branch off the folder or repo above; compare and merge on the board."
                    : "Each agent gets its own container. Compare and keep one on the board."}
                </p>
                <AgentRows
                  providers={providers}
                  rows={parallel}
                  onChange={setParallel}
                  reserved={1}
                  taken={[providerId]}
                  max={runtime === "docker" ? WORKER_COUNT_MAX : WORKER_GROUP_MAX}
                />
              </details>
            ) : null}
          </section>

          <details
            className="new-agent-disclosure new-agent-customize"
            data-testid="new-session-more-options"
            open={moreOpen}
            onToggle={(event) => setMoreOpen(event.currentTarget.open)}
          >
            <summary>
              <span className="new-agent-disclosure-title">Customize</span>
              <span className="new-agent-disclosure-meta">
                {changedCount
                  ? `${changedCount} ${changedCount === 1 ? "section" : "sections"} changed`
                  : "Repository, behavior, tools, machine, limits"}
              </span>
            </summary>
            <FormTabs
              ariaLabel="Customize"
              value={activeTab}
              onChange={setAdvancedTab}
              tabs={customizeTabs.map((tab) => ({ ...tab, dot: changed[tab.id] }))}
            />
            <div className="new-agent-tab-panel" role="tabpanel">
              {activeTab === "repo" ? (
                <>
                  <RepoField
                    repos={state.repos}
                    repoId={repoId}
                    extraRepoIds={extraRepoIds}
                    url={repo}
                    onRepoId={(id) => {
                      setRepoId(id);
                      if (!id) setBranchLock(false);
                    }}
                    onExtraRepoIds={setExtraRepoIds}
                    onUrl={(next) => {
                      setRepo(next);
                      setHwDirty(false);
                    }}
                    onRef={setRef}
                  />
                  <div className="new-agent-row">
                    {repoId ? (
                      <div className="field">
                        <label>Branch</label>
                        <ComposerBranchPicker
                          repoId={repoId}
                          value={ref}
                          fallback={state.repos.find((row) => row.id === repoId)?.checkout.ref}
                          onChange={setRef}
                        />
                      </div>
                    ) : (
                      <div className="field">
                        <label htmlFor="new-agent-ref">Git ref</label>
                        <input
                          id="new-agent-ref"
                          value={ref}
                          onChange={(e) => setRef(e.target.value)}
                          placeholder="main"
                        />
                      </div>
                    )}
                    <label className="check new-agent-check">
                      <input
                        type="checkbox"
                        checked={branchLock}
                        disabled={!repoId && !parsed}
                        onChange={(e) => setBranchLock(e.target.checked)}
                      />
                      <span>
                        Lock branch after create
                        <small>The agent can't switch branches.</small>
                      </span>
                    </label>
                  </div>
                </>
              ) : null}
              {activeTab === "behavior" ? (
                <>
                  <div className="field">
                    <label>Autonomy</label>
                    <Select
                      ariaLabel="Autonomy"
                      value={autonomy}
                      disabled={!policyAllowsAutonomous(state.config?.managedPolicy)}
                      options={AUTONOMY_SELECT_OPTIONS}
                      onChange={(value) => setAutonomy(parseAutonomyTier(value))}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="new-agent-instructions">Instructions</label>
                    <textarea
                      id="new-agent-instructions"
                      value={instructions}
                      onChange={(e) => setInstructions(e.target.value)}
                      placeholder={
                        runtime === "host"
                          ? "Prefer short answers, cite sources, …"
                          : runtime === "docker"
                            ? "Always work in /workspace, commit on a feature branch, …"
                            : "Always use /mnt/host, commit on a feature branch, …"
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="new-agent-playbook">Playbook</label>
                    <textarea
                      id="new-agent-playbook"
                      value={playbook}
                      onChange={(e) => setPlaybook(e.target.value)}
                      placeholder="Project SOP injected every turn — how we test, branch, and ship."
                    />
                  </div>
                </>
              ) : null}
              {activeTab === "tools" ? (
                <>
                  <div className="new-agent-row">
                    {runtime === "host" ? null : (
                      <div className="field">
                        <label>Vision</label>
                        <Select
                          ariaLabel="Vision"
                          value={vision}
                          options={VISION_SELECT_OPTIONS}
                          onChange={(value) => setVision(value as VisionMode)}
                        />
                      </div>
                    )}
                    <div className="field">
                      <label>Web search</label>
                      <Select
                        ariaLabel="Web search"
                        value={webSearch ? "on" : "off"}
                        options={WEB_SEARCH_SELECT_OPTIONS}
                        onChange={(value) => setWebSearch(value === "on")}
                      />
                    </div>
                    {runtime === "host" ? (
                      <div className="field">
                        <label>Use my Chrome</label>
                        <Select
                          ariaLabel="Use my Chrome"
                          value={liveChrome ? "on" : "off"}
                          disabled={!policyAllowsLiveChrome(state.config?.managedPolicy)}
                          options={LIVE_CHROME_SELECT_OPTIONS}
                          onChange={(value) => setLiveChrome(value === "on")}
                        />
                      </div>
                    ) : null}
                  </div>
                  <div className="field">
                    <label htmlFor="new-agent-tools">Allowed tools</label>
                    <input
                      id="new-agent-tools"
                      value={allowedTools}
                      onChange={(e) => setAllowedTools(e.target.value)}
                      placeholder={
                        runtime === "host"
                          ? "git_pr, git_pr_list, websearch"
                          : runtime === "docker"
                            ? "exec, screenshot, file_read, git_commit, git_push, git_pr"
                            : "exec, screenshot, git_commit, git_push, git_pr"
                      }
                    />
                    <p className="hint">Comma-separated. Leave empty to allow every tool.</p>
                  </div>
                </>
              ) : null}
              {activeTab === "machine" ? (
                <>
                  {runtime === "vm" ? (
                    <div className="new-agent-row">
                      <div className="field">
                        <label>Template</label>
                        <Select
                          ariaLabel="Template"
                          value={templateId}
                          options={osTemplates.map((t) => ({ value: t.id, label: t.name }))}
                          onChange={(value) => {
                            setTemplateId(value);
                            setHwDirty(false);
                          }}
                        />
                      </div>
                      <div className="field">
                        <label>Golden image</label>
                        <Select
                          ariaLabel="Golden image"
                          value={imageId}
                          options={[
                            { value: "", label: "Fresh disk from ISO / cloud image" },
                            ...images
                              .filter((img) => img.os === os && img.runtime !== "docker")
                              .map((img) => ({
                                value: img.id,
                                label:
                                  img.id === latestGoldenImage(images, os)?.id
                                    ? `${img.name} (default)`
                                    : img.name,
                              })),
                          ]}
                          onChange={setImageId}
                        />
                      </div>
                    </div>
                  ) : null}
                  {runtime === "vm" ? (
                    <p className="hint">
                      {images.some((img) => img.os === os && img.runtime !== "docker")
                        ? "A golden image boots a copy of a saved disk so you skip the OS install."
                        : "After the first VM is ready, save a golden image so the next agent skips install."}
                    </p>
                  ) : null}
                  {runtime === "vm" ? (
                    <HardwareFields
                      cpuCores={cpuCores}
                      memoryMb={memoryMb}
                      diskSizeGb={diskSizeGb}
                      hint={
                        repoProfile
                          ? "Using a repo hardware profile. Edit to override for this agent."
                          : "Defaults from Settings → Machines. Override for this agent if you want."
                      }
                      onChange={(next) => {
                        setHwDirty(true);
                        setCpuCores(next.cpuCores);
                        setMemoryMb(next.memoryMb);
                        setDiskSizeGb(next.diskSizeGb);
                      }}
                    />
                  ) : null}
                  {showWorkspaceImage ? (
                    <div className="field">
                      <label>Workspace image</label>
                      <Select
                        ariaLabel="Workspace image"
                        value={imageId}
                        options={[
                          { value: "", label: "Empty /workspace" },
                          ...dockerImages.map((img) => ({ value: img.id, label: img.name })),
                        ]}
                        onChange={setImageId}
                      />
                    </div>
                  ) : null}
                  {
                    <label className="check new-agent-check">
                      <input
                        type="checkbox"
                        checked={startVm}
                        onChange={(e) => setStartVm(e.target.checked)}
                      />
                      <span>
                        {runtime === "docker"
                          ? "Start the container immediately"
                          : "Start the VM immediately"}
                        <small>Turn off to create it stopped and boot it later.</small>
                      </span>
                    </label>
                  }
                  <p className="hint">The runtime can't be changed after the agent is created.</p>
                </>
              ) : null}
              {activeTab === "limits" ? (
                <div data-testid="new-session-advanced">
                  <EnvironmentPicker
                    value={namedEnvId}
                    onChange={(_id, env) => applyEnv(env)}
                    snapshot={{
                      runtime,
                      os,
                      templateId: templateId || undefined,
                      dockerImage: runtime === "docker" ? dockerImage : undefined,
                      imageId: imageId || undefined,
                      network: runtime === "host" ? undefined : network,
                      maxUsd: parseSpendUsd(maxUsd),
                      placement: backendId ? "worker" : "local",
                      backendId: backendId || undefined,
                    }}
                  />
                  <div className="new-agent-row">
                    {runtime === "host" ? null : (
                      <div className="field">
                        <label>
                          {runtime === "docker" ? "Container network" : "Guest network"}
                        </label>
                        <Select
                          ariaLabel="Jail"
                          value={network}
                          disabled={Boolean(policyForcedJail(state.config?.managedPolicy))}
                          options={JAIL_SELECT_OPTIONS}
                          onChange={(value) => {
                            if (!isNetworkJail(value)) return;
                            setNetDirty(true);
                            setNetwork(value);
                          }}
                        />
                      </div>
                    )}
                    <div className="field">
                      <label htmlFor="new-agent-spend">
                        {selectedWorker && workerIsMetered(selectedWorker)
                          ? "Spend cap (USD, LLM + VM)"
                          : "Spend cap (USD)"}
                      </label>
                      <input
                        id="new-agent-spend"
                        aria-label="Spend cap (USD)"
                        type="number"
                        min={0}
                        step="0.01"
                        value={maxUsd}
                        placeholder={autonomy === "autonomous" ? "20" : "unlimited"}
                        onChange={(e) => setMaxUsd(e.target.value)}
                      />
                    </div>
                  </div>
                  {runtime === "docker" ? (
                    <p className="hint">
                      Restricted sets HTTP(S)_PROXY to an allowlist CONNECT proxy (on this machine,
                      or on the worker). None uses --network none.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </details>
        </>
      ) : null}
      {error && (
        <p className="scrim-note is-danger" role="alert">
          {error}
        </p>
      )}
      {cloudSetupKind ? (
        <CloudSetup
          kind={cloudSetupKind}
          onKindChange={setCloudSetupKind}
          stickyActions
          onClose={() => setCloudSetupKind(null)}
          onReady={async (worker) => {
            setBackendId(worker.id);
            const nextRuntime = cloudSetupRuntime(worker);
            setRuntime(nextRuntime);
            if (nextRuntime === "docker" && worker.allowedImages?.[0])
              setDockerImage(worker.allowedImages[0]);
            setHostDir("");
            setStartVm(true);
            setWorktree(false);
            setImageId("");
            setVision("off");
            setLiveChrome(false);
            await submit(worker);
          }}
        />
      ) : (
        <div className="modal-actions new-agent-actions">
          <p className="new-agent-summary" aria-live="polite">
            {summary.map((part, index) => (
              <span key={index}>{part}</span>
            ))}
          </p>
          <button className="btn ghost" onClick={() => dispatch({ type: "new", open: false })}>
            Cancel
          </button>
          <button className="btn primary" disabled={submitDisabled} onClick={() => void submit()}>
            {submitLabel}
          </button>
        </div>
      )}
    </Modal>
  );
}

type CustomizeTab = "repo" | "behavior" | "tools" | "machine" | "limits";

const CUSTOMIZE_TABS: ReadonlyArray<{ id: CustomizeTab; label: string }> = [
  { id: "repo", label: "Repository" },
  { id: "behavior", label: "Behavior" },
  { id: "tools", label: "Tools" },
  { id: "machine", label: "Machine" },
  { id: "limits", label: "Limits" },
];

const RUNTIME_SUMMARY: Record<AgentRuntime, string> = {
  docker: "Docker",
  vm: "VM",
  host: "This machine",
};

function folderName(path: string): string {
  const parts = path
    .trim()
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/);
  return parts[parts.length - 1] || path.trim();
}
