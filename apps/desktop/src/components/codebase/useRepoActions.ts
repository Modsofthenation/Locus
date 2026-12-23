import { useEffect, useRef, useState } from "react";
import {
  policyAllowsHostAgents,
  sessionRuntime,
  shortRepoName,
  type AgentSession,
  type LinkedRepo,
  type PatchFile,
  type PullRequestDetail,
} from "@locus/shared";
import { dockerIsDown } from "@/components/layout/DockerDownCallout";
import { api } from "@/lib/api";
import { forgetRepo } from "@/lib/codebaseNav";
import { ideSessionCreateInput, ideSessionFor, prIdeOpenDetail } from "@/lib/codebaseLaunch";
import { askConfirm } from "@/lib/dialog";
import { startHostRepoAgent } from "@/lib/hostAgent";
import { saveLastAgent } from "@/lib/lastAgent";
import { requestWorkspaceOpenPr } from "@/lib/workspaceOpenPr";
import { useStore } from "@/state/store";
import type { IdeOpen } from "./codebaseShared";

export type DockerBlock = { detail: string; retry: () => void; host?: () => void };
export type RepoActions = ReturnType<typeof useRepoActions>;

const IDE_CLONE_WAIT = "The IDE opens when this clone finishes.";
const PR_CLONE_WAIT = "This pull request opens in the IDE when the clone finishes.";

/** Everything the pane can start on a repo, with one busy flag and one error between them. */
export function useRepoActions(repo: LinkedRepo | undefined, bound: AgentSession | undefined) {
  const { state, dispatch } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dockerBlock, setDockerBlock] = useState<DockerBlock | null>(null);
  const [ideOpen, setIdeOpen] = useState<IdeOpen | null>(null);
  const ideOpenLock = useRef(false);
  const hostAllowed = policyAllowsHostAgents(state.config?.managedPolicy);

  useEffect(() => {
    setDockerBlock(null);
    setError(null);
  }, [repo?.id]);

  /** Run one action. Resolves to false when it failed, with the reason in `error`. */
  async function run(fallback: string, action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function openSession(session: AgentSession) {
    setDockerBlock(null);
    dispatch({ type: "session", session });
    dispatch({ type: "select", id: session.id });
  }

  /**
   * Repo agents, setup, review and fix all boot a Docker container. When the
   * daemon is down, say so before creating a session that can only fail.
   */
  function blockedOnDocker(block: DockerBlock): boolean {
    if (!dockerIsDown(state)) return false;
    setError(null);
    setDockerBlock(block);
    return true;
  }

  async function startHostAgent() {
    const config = state.config;
    if (!repo || !config) return;
    await run("Could not start a Host agent", async () =>
      openSession(
        await startHostRepoAgent({
          config,
          repo,
          title: shortRepoName(repo.checkout.url, repo.name),
        }),
      ),
    );
  }

  async function startAgent(reuse = false) {
    if (!repo) return;
    const reusesNonDocker = reuse && bound && sessionRuntime(bound) !== "docker";
    if (
      !reusesNonDocker &&
      blockedOnDocker({
        detail: "Start agent runs this repo in a Docker container.",
        retry: () => void startAgent(reuse),
        host: hostAllowed ? () => void startHostAgent() : undefined,
      })
    ) {
      return;
    }
    setDockerBlock(null);
    await run("Could not start agent", async () =>
      openSession(await api.startRepoAgent(repo.id, { startVm: true, reuse })),
    );
  }

  async function startSetup() {
    if (!repo) return;
    if (
      blockedOnDocker({
        detail: "Setup environment installs and starts the app in a Docker container.",
        retry: () => void startSetup(),
      })
    ) {
      return;
    }
    setDockerBlock(null);
    await run("Could not start environment setup", async () =>
      openSession(await api.startSetupSession(repo.id)),
    );
  }

  async function startGarden(number?: number, runtime: "docker" | "host" = "docker") {
    if (!repo) return;
    if (
      runtime === "docker" &&
      blockedOnDocker({
        detail: "Garden pulls weeds and writes rules in a Docker container.",
        retry: () => void startGarden(number),
        host: hostAllowed ? () => void startGarden(number, "host") : undefined,
      })
    ) {
      return;
    }
    setDockerBlock(null);
    await run("Could not start the gardener", async () =>
      openSession(
        await api.startGardenSession(repo.id, {
          ...(number ? { number } : {}),
          ...(runtime === "host" ? { runtime } : {}),
        }),
      ),
    );
  }

  /** `before` saves what the agent should read, such as notes typed but not saved. */
  async function startFix(number: number, before?: () => Promise<void>) {
    if (!repo) return;
    if (
      blockedOnDocker({
        detail: "Fix with agent checks out the pull request in a Docker container.",
        retry: () => void startFix(number, before),
      })
    ) {
      return;
    }
    setDockerBlock(null);
    await run("Could not start fix", async () => {
      await before?.();
      openSession(await api.startFixSession(repo.id, number));
    });
  }

  async function startReview(number: number, before?: () => Promise<void>) {
    if (!repo) return;
    if (
      blockedOnDocker({
        detail: "Review with agent fetches the pull request into a Docker container.",
        retry: () => void startReview(number, before),
      })
    ) {
      return;
    }
    setDockerBlock(null);
    await run("Could not start review", async () => {
      await before?.();
      openSession(await api.startReviewSession(repo.id, number));
    });
  }

  async function startIssueFix(number: number, runtime: "docker" | "host" = "docker") {
    if (!repo) return;
    if (
      runtime === "docker" &&
      blockedOnDocker({
        detail: "Fix with agent works on this issue in a Docker container.",
        retry: () => void startIssueFix(number),
        host: hostAllowed ? () => void startIssueFix(number, "host") : undefined,
      })
    ) {
      return;
    }
    setDockerBlock(null);
    await run("Could not start fix", async () =>
      openSession(await api.startIssueSession(repo.id, number, { runtime })),
    );
  }

  async function withIde(label: string, waitHint: string, open: () => Promise<void>) {
    if (!repo || ideOpenLock.current) return;
    ideOpenLock.current = true;
    const existing = ideSessionFor(state.sessions, repo.id);
    setIdeOpen(
      existing
        ? { label: "Opening in IDE…", cloning: false, waitHint }
        : { label: `Cloning ${repo.name}…`, cloning: true, waitHint },
    );
    await run(label, open);
    ideOpenLock.current = false;
    setIdeOpen(null);
  }

  async function ensureIdeSession(): Promise<AgentSession> {
    const existing = repo ? ideSessionFor(state.sessions, repo.id) : undefined;
    if (existing) {
      dispatch({ type: "select", id: existing.id });
      return existing;
    }
    if (!repo || !state.config) throw new Error("Control plane is still loading");
    const created = ideSessionCreateInput(repo, state.config);
    const session = await api.createSession(created);
    saveLastAgent({
      os: "ubuntu",
      runtime: "host",
      providerId: created.providerId,
      model: created.model,
    });
    dispatch({ type: "session", session });
    dispatch({ type: "select", id: session.id });
    return session;
  }

  async function openInIde(focus?: { path: string; line?: number }) {
    await withIde("Could not open in IDE", IDE_CLONE_WAIT, async () => {
      const session = await ensureIdeSession();
      if (!focus) return;
      requestWorkspaceOpenPr({ sessionId: session.id, files: [focus.path], comments: [], focus });
    });
  }

  async function openPrInIde(
    pull: PullRequestDetail,
    pullFiles: PatchFile[],
    focus?: { path?: string; line?: number },
  ) {
    await withIde("Could not open PR in IDE", PR_CLONE_WAIT, async () => {
      const refLabel = pull.headRef || "branch";
      const session = await ensureIdeSession();
      if (typeof api.workspaceGitFetch === "function") {
        setIdeOpen({ label: `Fetching ${refLabel}…`, cloning: false, waitHint: PR_CLONE_WAIT });
        // A failed fetch may still leave the branch to check out.
        await api.workspaceGitFetch(session.id).catch(() => undefined);
      }
      if (pull.headRef && typeof api.workspaceGitCheckout === "function") {
        setIdeOpen({
          label: `Checking out ${refLabel}…`,
          cloning: false,
          waitHint: PR_CLONE_WAIT,
        });
        await api.workspaceGitCheckout(session.id, pull.headRef);
      }
      requestWorkspaceOpenPr(
        prIdeOpenDetail({
          sessionId: session.id,
          pull,
          pullFiles,
          comments: pull.comments,
          focus,
        }),
      );
    });
  }

  async function unlink() {
    if (!repo) return;
    const sure = await askConfirm({
      title: `Unlink ${repo.name}?`,
      body: "Agents keep their checkout.",
      confirmLabel: "Unlink",
      danger: true,
    });
    if (!sure) return;
    await run("Could not unlink", async () => {
      await api.deleteRepo(repo.id);
      forgetRepo(repo.id);
      dispatch({ type: "repoDeleted", id: repo.id });
    });
  }

  const ideSession = repo ? ideSessionFor(state.sessions, repo.id) : undefined;
  return {
    busy,
    error,
    setError,
    run,
    dockerBlock,
    setDockerBlock,
    hostAllowed,
    ideOpen,
    openingLabel: ideOpen ? (ideOpen.cloning ? "Cloning…" : "Opening…") : undefined,
    cloneProgress: ideSession ? state.cloneProgress[ideSession.id] : undefined,
    startAgent,
    startSetup,
    startGarden,
    startFix,
    startReview,
    startIssueFix,
    openInIde,
    openPrInIde,
    unlink,
  };
}
