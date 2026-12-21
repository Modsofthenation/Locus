import {
  DEFAULT_DOCKER_IMAGE,
  DEFAULT_HUB_AVATAR,
  DEFAULT_HUB_AVATAR_ACCESSORY,
  DEFAULT_HUB_AVATAR_POSE,
  HUB_ROLE_PRESETS,
  applyNamedEnvironment,
  configuredGuestOsOptions,
  FIRST_TASKS,
  firstOversizeAttachment,
  forgesWithTokens,
  latestGoldenImage,
  parseDockerImage,
  parseProductMode,
  pickConfiguredOs,
  policyAllowsHostAgents,
  sessionVision,
  setupHasRemainingTodos,
  showFirstTaskPills,
  t,
  visibleRecipes,
  workerPlacementHint,
  workerRunsInTask,
  type AgentRecipe,
  type FirstTask,
  type AgentRuntime,
  type WorkerBackend,
  type ComputerUseToolName,
  type GuestOs,
  type HubAvatarAccessory,
  type HubAvatarId,
  type HubAvatarPose,
  type CodexReasoningEffort,
  policyAllowedGateBypasses,
  type HarnessGate,
  type NamedEnvironment,
  type NetworkJail,
  type VisionMode,
} from "@locus/shared";
import { CloudSetup } from "@/components/settings/CloudSetup";
import { cloudSetupRuntime, type CloudSetupKind } from "@/components/settings/cloudSetupProviders";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import { api } from "@/lib/api";
import {
  filesToAttachments,
  filesFromDataTransfer,
  composerFilesFromClipboard,
} from "@/lib/attachments";
import { applyComposerChipKey, applyComposerPaste, splitComposerFiles } from "@/lib/composerPaste";
import {
  loadLastAgent,
  rememberedWorkerId,
  resolveAgentDefaults,
  saveLastAgent,
} from "@/lib/lastAgent";
import { applyHubRoleToDraft, personaFromDraft } from "@/lib/personaDraft";
import { openSettings, useStore } from "@/state/store";
import {
  ComposerAddButton,
  ComposerFileThumbs,
  ComposerTextarea,
  mergeComposerFiles,
} from "@/components/chat/ComposerFiles";
import { ComposerMoreOptions } from "@/components/chat/ComposerMoreOptions";
import { PlacementToggle, RuntimeCards } from "@/components/settings/RuntimePicker";
import { ModelPicker } from "@/components/settings/ModelPicker";
import { OsPicker } from "@/components/settings/OsPicker";
import { ComposerRepoPicker } from "@/components/codebase/RepoField";
import { FirstTaskPills, RecipeCards } from "@/components/settings/RecipeCards";
import { SampleTaskButton } from "@/components/settings/SampleTaskButton";
import {
  recentHostFolders,
  suggestFirstTasks,
  type SuggestedFirstTask,
} from "@/lib/firstTaskSuggest";
import {
  FinishSetupChecklist,
  loadFinishSetupDismissed,
  saveFinishSetupDismissed,
} from "@/components/settings/FinishSetupChecklist";
import { LaunchWorkspace, type LaunchWorkspaceSelection } from "./LaunchWorkspace";
import { EmptyHero } from "./EmptyHero";
import { ProviderSetupBanner, SetupBanner } from "./SetupBanner";
import { IconReturn } from "./Icons";
import { NEW_AGENT_COPY, newAgentSendLabel } from "@/lib/launchCopy";
import { Select } from "./Select";
import { PersonaAvatarPicker } from "./PersonaAvatar";

export function EmptyState() {
  const { state, dispatch } = useStore();
  const setup = state.setup;
  const prefs = loadLastAgent();
  const templates = state.config?.templates;
  const workers = state.config?.workers ?? [];
  const available = useMemo(() => configuredGuestOsOptions(templates), [templates]);
  const recipes = useMemo(() => visibleRecipes(available.map((opt) => opt.os)), [available]);
  const [runtime, setRuntime] = useState<AgentRuntime>(() =>
    setup?.dockerFound ? "docker" : "host",
  );
  const hostAgentsLocked = !policyAllowsHostAgents(state.config?.managedPolicy);
  const [backendId, setBackendId] = useState("");
  const [cloudSetupKind, setCloudSetupKind] = useState<CloudSetupKind | null>(null);
  const cloudButton = useRef<HTMLButtonElement>(null);
  const cloudSetupOpen = cloudSetupKind !== null;
  const restoredPlacement = useRef(false);
  const [dockerImage, setDockerImage] = useState(prefs.dockerImage ?? DEFAULT_DOCKER_IMAGE);
  const [hostDir, setHostDir] = useState(prefs.hostDir ?? "");
  const [workspace, setWorkspace] = useState<LaunchWorkspaceSelection>(() =>
    prefs.hostDir?.trim() ? { kind: "host", path: prefs.hostDir.trim() } : { kind: "private" },
  );
  const [osChoice, setOsChoice] = useState<GuestOs>(prefs.os);
  const [prompt, setPrompt] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const [providerId, setProviderId] = useState("");
  const [model, setModel] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState<CodexReasoningEffort | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recipeId, setRecipeId] = useState<string | null>(null);
  const [instructions, setInstructions] = useState("");
  const [playbook, setPlaybook] = useState("");
  const [allowedTools, setAllowedTools] = useState<ComputerUseToolName[]>([]);
  const [vision, setVision] = useState<VisionMode | undefined>();
  const [repoIds, setRepoIds] = useState<string[]>([]);
  const [repoRefs, setRepoRefs] = useState<Record<string, string>>({});
  const [setupHintDismissed, setSetupHintDismissed] = useState(loadFinishSetupDismissed);
  const [displayName, setDisplayName] = useState("");
  const [avatarId, setAvatarId] = useState<HubAvatarId>(DEFAULT_HUB_AVATAR);
  const [avatarPose, setAvatarPose] = useState<HubAvatarPose>(DEFAULT_HUB_AVATAR_POSE);
  const [avatarAccessory, setAvatarAccessory] = useState<HubAvatarAccessory>(
    DEFAULT_HUB_AVATAR_ACCESSORY,
  );
  const [avatarAccent, setAvatarAccent] = useState<string | undefined>();
  const [hubRole, setHubRole] = useState<string>("");
  const [personality, setPersonality] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [maxUsd, setMaxUsd] = useState("");
  const [network, setNetwork] = useState<NetworkJail>("restricted");
  const [netDirty, setNetDirty] = useState(false);
  const [namedEnvId, setNamedEnvId] = useState("");
  const [branchLock, setBranchLock] = useState(false);
  const [bypassGates, setBypassGates] = useState<HarnessGate[]>([]);
  const hubMode = parseProductMode(state.config?.productMode) === "swarm";
  const activeTeamId = hubMode
    ? state.projects.find((row) => row.id === state.selectedProjectId && row.surface === "swarm")
        ?.id
    : undefined;
  const pickedWorker = workers.find((row) => row.id === backendId);
  /** Fargate: the agent gets its own task and runs as Host inside it; no runtime choice. */
  const cloudTask = Boolean(pickedWorker && workerRunsInTask(pickedWorker));
  const effectiveRuntime = cloudTask || (hubMode && !showAdvanced) ? "host" : runtime;
  const os =
    effectiveRuntime === "vm"
      ? pickConfiguredOs(templates, osChoice)
      : osChoice === "windows-11" || osChoice === "windows-10"
        ? "ubuntu"
        : osChoice;
  const manyOs = available.length > 1;
  const soloOsBadge = !manyOs
    ? available[0]
      ? `Using ${available[0].name}`
      : "Add a guest ISO in Settings → Machines."
    : undefined;
  const hostChat = effectiveRuntime === "host";
  const namedEnvironments = state.config?.namedEnvironments ?? [];
  const appliedEnv =
    workspace.kind === "environment" && workspace.env.runtime === effectiveRuntime
      ? applyNamedEnvironment(workspace.env)
      : {};
  const launchDockerImage =
    effectiveRuntime === "docker"
      ? parseDockerImage(appliedEnv.dockerImage ?? dockerImage)
      : undefined;
  const launchHostDir =
    hostChat && !cloudTask && workspace.kind === "host" ? workspace.path : undefined;
  const mockDocker = effectiveRuntime === "docker" && state.dockerKind === "mock" && !backendId;
  const dockerDown =
    effectiveRuntime === "docker" &&
    state.dockerKind === "docker" &&
    !state.dockerReady &&
    !backendId;
  const mockHypervisor = effectiveRuntime === "vm" && !backendId && state.hypervisorKind === "mock";
  const engineBlocked = mockDocker || dockerDown || mockHypervisor;
  const canCreate =
    Boolean(state.config) &&
    !engineBlocked &&
    (hostChat ||
      (effectiveRuntime === "docker" ? Boolean(launchDockerImage) : available.length > 0));
  const lite = !hubMode && state.interfaceMode === "lite";
  const showRuntimeChrome = hubMode ? showAdvanced : !lite || showOptions;
  const launchLocation = [
    pickedWorker?.name,
    effectiveRuntime === "vm" ? "Virtual machine" : hostChat ? "Host" : "Docker",
    workspace.kind === "environment" && workspace.env.runtime === effectiveRuntime
      ? workspace.env.name
      : launchHostDir,
  ]
    .filter(Boolean)
    .join(" · ");
  const workerHint = backendId ? workerPlacementHint(pickedWorker, effectiveRuntime) : "";
  const hasProvider =
    setup?.hasProvider ?? Boolean(state.config?.providers.some((row) => row.enabled));
  const showSample = showFirstTaskPills({ sessions: state.sessions, hasProvider });
  const firstTasks = useMemo(
    () =>
      suggestFirstTasks({
        repos: state.repos,
        hostFolders: hostAgentsLocked
          ? []
          : recentHostFolders(state.sessions, loadLastAgent().hostDir),
      }),
    [state.repos, state.sessions, hostAgentsLocked],
  );
  const firstTaskTarget = firstTasks[0]?.target;
  const firstTaskPending = state.config?.setupFirstTask === "pending" && hasProvider;
  // Nothing linked yet: the card offers the bundled sample repo instead of a private-folder task.
  const offerSampleTask =
    !hostAgentsLocked && !(firstTaskTarget && firstTaskTarget.kind !== "private");
  const primaryRepo = state.repos.find((row) => row.id === repoIds[0]);

  useEffect(() => {
    if (!state.config || restoredPlacement.current) return;
    restoredPlacement.current = true;
    const last = loadLastAgent();
    const nextWorker = rememberedWorkerId(last, state.config?.workers);
    // Host is the empty-state default. A worker remembered from Docker/VM must
    // not ride along — that used to boot a guest (and sometimes a container)
    // when Start chat still said Host.
    setBackendId(last.runtime === "host" ? nextWorker : "");
  }, [state.config]);

  useEffect(() => {
    if (hostAgentsLocked && runtime === "host") setRuntime("docker");
  }, [hostAgentsLocked, runtime]);

  // Docker CLI installed but the daemon is down: start on Host instead of a launch that fails.
  useEffect(() => {
    if (state.dockerKind === "docker" && !state.dockerReady && !hostAgentsLocked) {
      setRuntime((current) => (current === "docker" ? "host" : current));
    }
  }, [state.dockerKind, state.dockerReady, hostAgentsLocked]);

  useEffect(() => {
    const defaults = resolveAgentDefaults(state.config, os, loadLastAgent());
    setProviderId(defaults.providerId);
    setModel(defaults.model);
  }, [state.config, os]);

  function clearRecipeExtras() {
    setRecipeId(null);
    setInstructions("");
    setPlaybook("");
    setAllowedTools([]);
    setVision(undefined);
  }

  function applyFirstTask(task: FirstTask | SuggestedFirstTask) {
    clearRecipeExtras();
    const target = "target" in task ? task.target : undefined;
    if (target?.kind === "repo") {
      setSelectedRepos([target.repoId]);
    } else if (target?.kind === "host") {
      if (effectiveRuntime !== "host") changeRuntime("host");
      selectWorkspace({ kind: "host", path: target.path });
    }
    setPrompt(task.prompt);
    setError(null);
    if (state.config?.setupFirstTask === "pending") {
      void api.saveConfig({ ...state.config, setupFirstTask: "done" }).then((saved) => {
        dispatch({ type: "config", config: saved });
      });
    }
  }

  async function skipFirstTask() {
    if (!state.config) return;
    const saved = await api.saveConfig({ ...state.config, setupFirstTask: "dismissed" });
    dispatch({ type: "config", config: saved });
  }

  function applyRecipe(recipe: AgentRecipe) {
    setRecipeId(recipe.id);
    setRuntime(recipe.runtime);
    setWorkspace({ kind: "private" });
    if (recipe.runtime !== "host") setHostDir("");
    if (recipe.dockerImage) setDockerImage(recipe.dockerImage);
    setOsChoice(recipe.runtime === "vm" ? pickConfiguredOs(templates, recipe.os) : recipe.os);
    setPrompt(recipe.prompt);
    setInstructions(recipe.instructions ?? "");
    setPlaybook(recipe.playbook);
    setAllowedTools(recipe.allowedTools ?? []);
    setVision(recipe.vision);
    setError(null);
  }

  function changeRuntime(next: AgentRuntime) {
    setRuntime(next);
    setNamedEnvId("");
    setWorkspace({ kind: "private" });
    if (next === "docker" || next === "vm") {
      const last = loadLastAgent();
      setBackendId((id) => id || rememberedWorkerId(last, workers));
    }
    if (recipeId && recipes.find((r) => r.id === recipeId)?.runtime !== next) clearRecipeExtras();
  }

  function selectWorkspace(next: LaunchWorkspaceSelection) {
    setWorkspace(next);
    if (next.kind === "host") {
      setNamedEnvId("");
      setHostDir(next.path);
      return;
    }
    if (next.kind === "private") {
      setNamedEnvId("");
      if (effectiveRuntime === "host") setHostDir("");
      return;
    }
    setNamedEnvId(next.env.id);
    const applied = applyNamedEnvironment(next.env);
    if (applied.dockerImage) setDockerImage(applied.dockerImage);
    if (applied.os) setOsChoice(applied.os);
    if (applied.network) {
      setNetDirty(true);
      setNetwork(applied.network);
    }
    if (applied.maxUsd != null) setMaxUsd(String(applied.maxUsd));
    if (next.env.recipeId) {
      const recipe = recipes.find((row) => row.id === next.env.recipeId);
      if (recipe) {
        setRecipeId(recipe.id);
        setInstructions(recipe.instructions ?? "");
        setPlaybook(recipe.playbook);
        setAllowedTools(recipe.allowedTools ?? []);
        setVision(recipe.vision);
      }
    }
    if (applied.placement === "worker" && applied.backendId) {
      setBackendId(applied.backendId);
    }
  }

  function selectNamedEnv(id: string, env?: NamedEnvironment) {
    setNamedEnvId(id);
    if (!env) {
      if (workspace.kind === "environment") setWorkspace({ kind: "private" });
      return;
    }
    selectWorkspace({ kind: "environment", env });
  }

  // One linked repo: preselect it once, so "No repo" isn't the default next to
  // first-task chips that already name the repo. Clearing it sticks.
  const repoPickTouched = useRef(false);
  const onlyRepoId = state.repos.length === 1 ? state.repos[0]!.id : "";
  useEffect(() => {
    if (!onlyRepoId || repoPickTouched.current) return;
    repoPickTouched.current = true;
    setSelectedRepos([onlyRepoId]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlyRepoId]);

  function setSelectedRepos(ids: string[], refs?: Record<string, string>) {
    repoPickTouched.current = true;
    const next = [...new Set(ids.filter(Boolean))];
    setRepoIds(next);
    if (next.length === 0) setBranchLock(false);
    const source = refs ?? repoRefs;
    const kept: Record<string, string> = {};
    for (const id of next) {
      const value = (source[id] ?? state.repos.find((row) => row.id === id)?.checkout.ref)?.trim();
      if (value) kept[id] = value;
    }
    setRepoRefs(kept);
  }

  function checkoutFor(id: string) {
    const row = state.repos.find((item) => item.id === id);
    if (!row) return undefined;
    const ref = repoRefs[id]?.trim() || row.checkout.ref?.trim();
    return { ...row.checkout, ...(ref ? { ref } : {}) };
  }

  async function createQuick(cloudWorker?: WorkerBackend) {
    if (!state.config || busy || (cloudSetupOpen && !cloudWorker) || (!cloudWorker && !canCreate))
      return;
    const launchRuntime = cloudWorker ? cloudSetupRuntime(cloudWorker) : effectiveRuntime;
    const launchHost = launchRuntime === "host";
    const env = cloudWorker ? {} : appliedEnv;
    const launchOs = launchHost && (os === "windows-11" || os === "windows-10") ? "ubuntu" : os;
    const launchImage =
      cloudWorker && launchRuntime === "docker"
        ? cloudWorker.allowedImages?.[0]
        : launchDockerImage;
    const launchFolder = cloudWorker ? undefined : launchHostDir;
    setBusy(true);
    setError(null);
    try {
      const defaults = resolveAgentDefaults(state.config, launchOs, loadLastAgent());
      const chosenProvider = providerId || defaults.providerId;
      const chosenModel = model || defaults.model;
      const attachments = files.length ? await filesToAttachments(files) : undefined;
      const resolvedImageId =
        launchHost || cloudWorker
          ? undefined
          : backendId
            ? undefined
            : latestGoldenImage(
                await api.images().catch(() => []),
                os,
                launchRuntime === "docker" ? "docker" : "vm",
              )?.id;
      const primaryCheckout = repoIds[0] ? checkoutFor(repoIds[0]) : undefined;
      const extraCheckouts = repoIds
        .slice(1)
        .map((id) => checkoutFor(id))
        .filter((row): row is NonNullable<typeof row> => Boolean(row));
      const sessionOs = env.os ?? launchOs;
      const sessionBackendId = cloudWorker?.id ?? env.backendId ?? backendId;
      const session = await api.createSession({
        os: sessionOs,
        templateId:
          env.templateId ||
          defaults.templateId ||
          state.config.templates.find((t) => t.os === "ubuntu")?.id ||
          (launchHost ? "host" : ""),
        runtime: launchRuntime,
        kind: recipes.find((row) => row.id === recipeId)?.kind ?? env.kind,
        dockerImage: launchImage,
        providerId: chosenProvider,
        model: chosenModel,
        reasoningEffort:
          state.config.providers.find((row) => row.id === chosenProvider)?.kind === "codex-cli"
            ? reasoningEffort
            : undefined,
        startVm: !launchHost || Boolean(sessionBackendId),
        imageId: env.imageId ?? resolvedImageId,
        instructions: instructions.trim() || env.instructions || undefined,
        playbook: playbook.trim() || env.playbook || undefined,
        allowedTools: allowedTools.length
          ? allowedTools
          : env.allowedTools?.length
            ? env.allowedTools
            : undefined,
        vision: launchHost || cloudWorker ? "off" : (vision ?? env.vision),
        autonomy: hubMode ? "guided" : undefined,
        surface: hubMode ? "swarm" : "developer",
        ...(activeTeamId ? { projectId: activeTeamId } : {}),
        persona: hubMode
          ? personaFromDraft({
              displayName,
              avatarId,
              avatarPose,
              avatarAccessory,
              avatarAccent,
              hubRole,
              personality,
            })
          : undefined,
        prompt: prompt.trim() || undefined,
        ...(attachments ? { attachments } : {}),
        hostDir: launchFolder,
        network: launchHost ? undefined : netDirty ? network : env.network,
        maxUsd: maxUsd.trim() ? Number(maxUsd) : env.maxUsd,
        allowHosts: env.allowHosts,
        ...(repoIds[0] ? { repoId: repoIds[0] } : {}),
        ...(repoIds.slice(1).length ? { extraRepoIds: repoIds.slice(1) } : {}),
        ...(primaryCheckout ? { repo: primaryCheckout } : {}),
        ...(extraCheckouts.length ? { extraRepos: extraCheckouts } : {}),
        ...(repoIds[0] && branchLock ? { branchLock: true } : {}),
        ...(bypassGates.length ? { bypassGates } : {}),
        ...(sessionBackendId ? { placement: "worker" as const, backendId: sessionBackendId } : {}),
      });
      setFiles([]);
      saveLastAgent({
        os: sessionOs,
        runtime: launchRuntime,
        dockerImage: launchRuntime === "docker" ? (launchImage ?? dockerImage) : undefined,
        hostDir: launchHost ? launchFolder : loadLastAgent().hostDir,
        providerId: chosenProvider,
        model: chosenModel,
        placement: sessionBackendId ? "worker" : "local",
        backendId: sessionBackendId || undefined,
      });
      dispatch({ type: "session", session });
      dispatch({ type: "select", id: session.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create agent");
    } finally {
      setBusy(false);
    }
  }

  const hasForge = Boolean(state.config && forgesWithTokens(state.config.forges).length);
  const remainingSetup = Boolean(setup?.setupCompleted && setupHasRemainingTodos(setup));
  const checklistOpen = remainingSetup && !setupHintDismissed;
  const showProviderCallout = Boolean(
    setup && !setup.hasProvider && !checklistOpen && !setupHintDismissed,
  );
  const showEngineCallout = engineBlocked && !checklistOpen;
  const showImageCallout = Boolean(
    setup &&
    runtime === "vm" &&
    !backendId &&
    !engineBlocked &&
    !setup.linuxImageReady &&
    !checklistOpen,
  );
  // A linked public repo already clones without a token, so the nudge only
  // shows before the first repo is linked.
  const showGitCallout = Boolean(
    state.config &&
    !hasForge &&
    state.repos.length === 0 &&
    (!lite || showOptions) &&
    !checklistOpen &&
    !showEngineCallout &&
    !setupHintDismissed,
  );

  function useHostInstead() {
    changeRuntime("host");
    setBackendId("");
    if (recipeId) clearRecipeExtras();
  }

  if (cloudSetupKind) {
    return (
      <div className="empty agent-start">
        <section className="launch cloud-setup-step" aria-labelledby="quick-cloud-title">
          <h2 id="quick-cloud-title">Set up cloud</h2>
          <CloudSetup
            kind={cloudSetupKind}
            onKindChange={setCloudSetupKind}
            onClose={() => {
              setCloudSetupKind(null);
              requestAnimationFrame(() => cloudButton.current?.focus());
            }}
            onReady={async (worker) => {
              setBackendId(worker.id);
              const nextRuntime = cloudSetupRuntime(worker);
              setRuntime(nextRuntime);
              if (nextRuntime === "docker" && worker.allowedImages?.[0])
                setDockerImage(worker.allowedImages[0]);
              setWorkspace({ kind: "private" });
              setNamedEnvId("");
              await createQuick(worker);
            }}
          />
        </section>
      </div>
    );
  }

  return (
    <div className={`empty agent-start${hubMode ? " hub-start" : ""}`}>
      <div className="empty-card">
        <EmptyHero
          hideMascot={hubMode}
          followCursor
          title={hubMode ? "Create a teammate" : NEW_AGENT_COPY.heading}
          lead={hubMode ? "Name them, pick a look, and give them a role." : NEW_AGENT_COPY.lead}
        />

        {hubMode ? (
          <div className="hub-persona-fields">
            <div className="hub-persona-identity">
              <div className="field">
                <label htmlFor="hub-teammate-name">Name</label>
                <input
                  id="hub-teammate-name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Nova"
                  data-testid="hub-teammate-name"
                />
              </div>
              <div className="field">
                <label htmlFor="hub-role">Role (optional)</label>
                <Select
                  id="hub-role"
                  ariaLabel="Role (optional)"
                  value={hubRole}
                  options={[
                    { value: "", label: "Ask when we start" },
                    ...HUB_ROLE_PRESETS.map((role) => ({ value: role, label: role })),
                  ]}
                  onChange={(value) => {
                    const next = applyHubRoleToDraft(
                      {
                        displayName,
                        avatarId,
                        avatarPose,
                        avatarAccessory,
                        avatarAccent,
                        hubRole,
                        personality,
                      },
                      value,
                    );
                    setHubRole(next.hubRole);
                    setPersonality(next.personality);
                    setAvatarId(next.avatarId);
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="hub-personality">Personality (optional)</label>
                <input
                  id="hub-personality"
                  value={personality}
                  onChange={(e) => setPersonality(e.target.value)}
                  placeholder="Calm, concise, cites sources"
                />
              </div>
              <div className="field">
                <label htmlFor="hub-brief">Brief (optional)</label>
                <textarea
                  id="hub-brief"
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="Master prompt for this teammate — goals, tone, what they own"
                  rows={3}
                  data-testid="hub-brief"
                />
              </div>
            </div>
            <div className="field hub-persona-avatar">
              <span id="hub-avatar-label">Avatar</span>
              <PersonaAvatarPicker
                layout="panel"
                value={{ avatarId, avatarPose, avatarAccessory, avatarAccent }}
                onChange={(next) => {
                  setAvatarId(next.avatarId);
                  setAvatarPose(next.avatarPose);
                  setAvatarAccessory(next.avatarAccessory);
                  setAvatarAccent(next.avatarAccent);
                }}
              />
            </div>
          </div>
        ) : null}

        <section className="launch" aria-label={hubMode ? "New teammate" : "New chat"}>
          {firstTaskPending ? (
            <div
              className="first-task-card"
              data-testid="first-task-card"
              style={{
                position: "relative",
                paddingRight: "calc(var(--space-8) + var(--space-4))",
              }}
            >
              <button
                type="button"
                className="btn small ghost icon first-task-dismiss"
                style={{ position: "absolute", top: "var(--space-2)", right: "var(--space-2)" }}
                aria-label={t("onboarding.skip")}
                title={t("onboarding.skip")}
                onClick={() => void skipFirstTask()}
              >
                ×
              </button>
              {firstTaskTarget && firstTaskTarget.kind !== "private" ? (
                <>
                  <h3>Try a first task on {firstTaskTarget.name}</h3>
                  <p>
                    {firstTaskTarget.kind === "repo"
                      ? "Real work on a repo you linked. Nothing is pushed."
                      : `Real work in ${firstTaskTarget.path} on this machine. Nothing is pushed.`}
                  </p>
                </>
              ) : offerSampleTask ? (
                <>
                  <h3>{t("sample.title")}</h3>
                  <p>{t("sample.body")}</p>
                </>
              ) : (
                <>
                  <h3>{t("empty.firstTask.title")}</h3>
                  <p>{t("empty.firstTask.body")}</p>
                </>
              )}
              <div className="first-task-card-actions">
                {firstTaskTarget && firstTaskTarget.kind !== "private" ? (
                  firstTasks.map((task, i) => (
                    <button
                      key={task.id}
                      type="button"
                      className={`btn small ${i === 0 ? "primary" : ""}`}
                      title={task.blurb}
                      data-testid={`first-task-${i}`}
                      onClick={() => applyFirstTask(task)}
                    >
                      {task.title}
                    </button>
                  ))
                ) : offerSampleTask ? (
                  // Two choices only: the race, or one agent on the same sample.
                  <>
                    <SampleTaskButton className="btn small primary" />
                    <SampleTaskButton className="btn small" race={false} />
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn small primary"
                    onClick={() => applyFirstTask(firstTasks[0] ?? FIRST_TASKS[0]!)}
                  >
                    Use this task
                  </button>
                )}
              </div>
            </div>
          ) : null}
          {setup && !firstTaskPending ? (
            <FinishSetupChecklist
              setup={setup}
              dismissed={setupHintDismissed}
              onFinish={() => dispatch({ type: "setupOpen", open: true })}
              onDismiss={() => {
                saveFinishSetupDismissed(true);
                setSetupHintDismissed(true);
              }}
              extras={
                checklistOpen && !hasForge
                  ? [{ id: "git", label: "GitHub token", done: false, optional: true }]
                  : undefined
              }
              extraActions={
                checklistOpen && engineBlocked ? (
                  <button type="button" className="btn small" onClick={useHostInstead}>
                    Use Host instead
                  </button>
                ) : undefined
              }
            />
          ) : null}
          {showProviderCallout && (
            <ProviderSetupBanner onFinish={() => dispatch({ type: "setupOpen", open: true })} />
          )}
          {showEngineCallout && (
            <SetupBanner
              title={
                dockerDown
                  ? "Docker isn't running"
                  : mockDocker
                    ? "Docker isn't installed"
                    : "QEMU isn't installed"
              }
              detail={
                dockerDown
                  ? "Start the Docker daemon, or run this agent on Host"
                  : mockDocker
                    ? "Agents cannot run on a mock engine"
                    : "VM agents cannot run on a mock hypervisor"
              }
              testId="engine-setup-banner"
            >
              {dockerDown ? null : (
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() => dispatch({ type: "setupOpen", open: true })}
                >
                  {mockDocker ? "Install Docker" : "Install QEMU"}
                </button>
              )}
              <button type="button" className="btn small" onClick={useHostInstead}>
                Use Host instead
              </button>
            </SetupBanner>
          )}
          {showImageCallout && (
            <SetupBanner title="Finish setup" detail="Linux cloud image">
              <button
                type="button"
                className="btn small primary"
                onClick={() => dispatch({ type: "setupOpen", open: true })}
              >
                Continue
              </button>
            </SetupBanner>
          )}
          {showGitCallout ? (
            <SetupBanner title="Connect GitHub" detail="to clone and review pull requests">
              <button
                type="button"
                className="btn small"
                onClick={() => openSettings(dispatch, "git")}
              >
                Add a GitHub token
              </button>
            </SetupBanner>
          ) : null}

          {hubMode ? (
            <button
              type="button"
              className="btn small ghost"
              data-testid="hub-advanced-toggle"
              onClick={() => setShowAdvanced((open) => !open)}
            >
              {showAdvanced ? "Hide advanced" : "Advanced"}
            </button>
          ) : null}

          <div className="launch-card">
            <div
              className="empty-composer"
              onDragOver={(event) => {
                if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
              }}
              onDrop={(event) => {
                const incoming = filesFromDataTransfer(event.dataTransfer);
                if (!incoming.length) return;
                event.preventDefault();
                const oversize = firstOversizeAttachment(incoming);
                if (oversize) {
                  setError(oversize);
                  return;
                }
                setError(null);
                setFiles((rows) => mergeComposerFiles(rows, incoming));
              }}
              onPaste={(event: ClipboardEvent<HTMLDivElement>) => {
                const incoming = composerFilesFromClipboard(
                  event.clipboardData,
                  files.map((file) => file.name),
                );
                if (!incoming.length) return;
                event.preventDefault();
                const oversize = firstOversizeAttachment(incoming);
                if (oversize) {
                  setError(oversize);
                  return;
                }
                setError(null);
                const el = box.current;
                const current = el?.value ?? prompt;
                const caret = el?.selectionStart ?? current.length;
                const next = applyComposerPaste(
                  current,
                  caret,
                  files,
                  incoming,
                  el?.selectionEnd ?? caret,
                );
                setPrompt(next.text);
                setFiles(next.files);
                queueMicrotask(() => {
                  const el = box.current;
                  if (!el) return;
                  el.focus();
                  el.selectionStart = el.selectionEnd = next.cursor;
                });
              }}
            >
              <ComposerTextarea
                textareaRef={box}
                value={prompt}
                files={files}
                placeholder={
                  hubMode
                    ? "First message to your teammate…"
                    : !hostChat && runtime === "vm" && manyOs
                      ? NEW_AGENT_COPY.placeholderPickOs
                      : NEW_AGENT_COPY.placeholder
                }
                onChange={setPrompt}
                onKeyDown={(e) => {
                  const chip = applyComposerChipKey(
                    e.key,
                    prompt,
                    e.currentTarget.selectionStart ?? prompt.length,
                    files,
                  );
                  if (chip) {
                    e.preventDefault();
                    setPrompt(chip.text);
                    setFiles(chip.files);
                    queueMicrotask(() => {
                      const el = box.current;
                      if (!el) return;
                      el.selectionStart = el.selectionEnd = chip.cursor;
                    });
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void createQuick();
                  }
                }}
              />
              <div className="empty-composer-bar">
                <ComposerAddButton
                  title={
                    hostChat || sessionVision({ vision, runtime }) !== "off"
                      ? "Attach a file (images, text, PDF). Copied into /workspace/.locus-attachments."
                      : "Attach a file. Images copy into /workspace/.locus-attachments but are not sent to the model while Vision is off."
                  }
                  onError={setError}
                  onPick={(picked) => setFiles((rows) => mergeComposerFiles(rows, picked))}
                />
                <ComposerFileThumbs
                  files={splitComposerFiles(prompt, files).bar}
                  onRemove={(index) => {
                    const target = splitComposerFiles(prompt, files).bar[index];
                    if (!target) return;
                    setFiles((rows) => rows.filter((file) => file !== target));
                  }}
                />
                <ComposerRepoPicker
                  repos={state.repos}
                  repoIds={repoIds}
                  repoRefs={repoRefs}
                  onChange={setSelectedRepos}
                  multiple
                />
                <div className="composer-toolbar-end">
                  <ModelPicker
                    compact
                    providers={state.config?.providers ?? []}
                    providerId={providerId}
                    model={model}
                    reasoningEffort={reasoningEffort}
                    onReasoningEffortChange={setReasoningEffort}
                    onChange={(next) => {
                      setProviderId(next.providerId);
                      setModel(next.model);
                      setReasoningEffort(undefined);
                    }}
                  />
                  <button
                    type="button"
                    className="btn primary small composer-send"
                    disabled={busy || !canCreate}
                    title={newAgentSendLabel({ hubMode, hostChat })}
                    aria-label={busy ? "Creating…" : newAgentSendLabel({ hubMode, hostChat })}
                    onClick={() => void createQuick()}
                  >
                    {busy ? (
                      "Creating…"
                    ) : (
                      <span className="composer-send-label">{NEW_AGENT_COPY.send}</span>
                    )}
                    <IconReturn />
                  </button>
                </div>
              </div>
            </div>
            {showRuntimeChrome ? (
              <div className="launch-where" role="group" aria-labelledby="launch-where-title">
                <div className="launch-where-head">
                  <p id="launch-where-title" className="launch-where-title">
                    Where it runs
                  </p>
                  <PlacementToggle
                    workers={workers}
                    value={backendId}
                    cloudButtonRef={cloudButton}
                    onSetUpCloud={() => setCloudSetupKind("e2b")}
                    onChange={(id) => {
                      setBackendId(id);
                    }}
                  />
                </div>
                {workerHint ? <p className="hint launch-runtime-hint">{workerHint}</p> : null}
                {cloudTask ? null : (
                  <>
                    <RuntimeCards
                      value={effectiveRuntime}
                      disabledRuntimes={hostAgentsLocked ? ["host"] : []}
                      notes={
                        dockerDown
                          ? { docker: "Not running" }
                          : mockDocker
                            ? { docker: "Not installed" }
                            : state.hypervisorKind === "mock" && !backendId
                              ? { vm: "QEMU not installed" }
                              : {}
                      }
                      onChange={(next) => {
                        if (hostAgentsLocked && next === "host") return;
                        changeRuntime(next);
                      }}
                    />
                    <LaunchWorkspace
                      runtime={effectiveRuntime}
                      remote={Boolean(backendId)}
                      hostDir={hostDir}
                      environments={namedEnvironments}
                      selection={
                        workspace.kind === "environment" &&
                        workspace.env.runtime !== effectiveRuntime
                          ? { kind: "private" }
                          : workspace
                      }
                      onSelect={selectWorkspace}
                      onHostDir={setHostDir}
                      kickerBadge={effectiveRuntime === "vm" ? soloOsBadge : undefined}
                    />
                    {effectiveRuntime === "vm" && manyOs ? (
                      <div className="launch-os-slot is-active">
                        <OsPicker
                          templates={templates}
                          value={os}
                          onChange={(next) => {
                            setOsChoice(next);
                            if (recipeId && recipes.find((r) => r.id === recipeId)?.os !== next)
                              clearRecipeExtras();
                          }}
                        />
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
          </div>

          {error && <p className="scrim-note is-danger">{error}</p>}

          {showOptions ? (
            <ComposerMoreOptions
              hostChat={hostChat}
              hasRepo={repoIds.length > 0}
              network={network}
              maxUsd={maxUsd}
              namedEnvId={namedEnvId}
              environments={namedEnvironments}
              branchLock={branchLock}
              jailLocked={Boolean(
                state.config?.managedPolicy?.active &&
                state.config.managedPolicy.locked.includes("jail"),
              )}
              onNetworkChange={(next) => {
                setNetDirty(true);
                setNetwork(next);
              }}
              onMaxUsdChange={setMaxUsd}
              onNamedEnvChange={selectNamedEnv}
              onBranchLockChange={setBranchLock}
              bypassGates={bypassGates}
              allowedGateBypasses={
                state.config?.managedPolicy?.active
                  ? policyAllowedGateBypasses(state.config.managedPolicy)
                  : undefined
              }
              onBypassGatesChange={setBypassGates}
            />
          ) : null}

          <div className="empty-actions launch-footer">
            {lite && !showOptions ? (
              <span className="hint launch-location">{launchLocation}</span>
            ) : null}
            <button
              className="btn ghost"
              type="button"
              disabled={!lite && engineBlocked}
              aria-expanded={showOptions}
              onClick={() => setShowOptions((open) => !open)}
            >
              {showOptions ? "Hide options" : NEW_AGENT_COPY.moreOptions}
            </button>
            {showOptions ? (
              <button
                className="btn ghost"
                type="button"
                disabled={engineBlocked}
                onClick={() =>
                  dispatch({
                    type: "new",
                    open: true,
                    os,
                    prompt: prompt.trim() || undefined,
                    runtime,
                    dockerImage: runtime === "docker" ? dockerImage : undefined,
                    hostDir: hostChat ? launchHostDir : undefined,
                    instructions: instructions.trim() || undefined,
                    playbook: playbook.trim() || undefined,
                    allowedTools: allowedTools.length ? allowedTools : undefined,
                    kind: recipes.find((row) => row.id === recipeId)?.kind,
                    repoId: repoIds[0] || undefined,
                    extraRepoIds: repoIds.slice(1).length ? repoIds.slice(1) : undefined,
                    repoUrl: primaryRepo?.checkout.url,
                    repoRef: (repoIds[0] && repoRefs[repoIds[0]]) || primaryRepo?.checkout.ref,
                  })
                }
              >
                Full form
              </button>
            ) : null}
          </div>

          {showRuntimeChrome ? (
            <div className="launch-below">
              <div className="launch-starters-slot">
                {!hostChat ? (
                  <div className="design-start-from">
                    <p className="design-start-from-label">Or start from</p>
                    <RecipeCards
                      pills
                      recipes={recipes}
                      selectedId={recipeId}
                      onSelect={applyRecipe}
                    />
                  </div>
                ) : !hubMode && showSample ? (
                  <FirstTaskPills
                    tasks={firstTasks}
                    selectedId={firstTasks.find((task) => task.prompt === prompt)?.id ?? null}
                    onSelect={applyFirstTask}
                  />
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
