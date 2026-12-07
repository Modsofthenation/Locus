/**
 * Getting a guest ready for work: machine status changes, repo clone and image-build progress, the workspace environment, and guest git auth.
 */
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { VmInstance } from "@locus/shared";
import {
  isCanvasSession,
  isGuestReady,
  bootHistoryKey,
  isWindows,
  redactText,
  parseGitCloneProgress,
  gitCloneAuthFailureHint,
  sameCloneProgressDetail,
  cloneStartProgress,
  cloneDoneProgress,
  type CloneProgress,
  imageBuildStartNote,
  imageBuildDoneNote,
  sameImageBuildProgress,
  type ImageBuildProgress,
  wrapHostileToolOutput,
  sessionRuntime,
  DESIGN_REPO_CONTEXT_PATH,
  pickPreviewPort,
  environmentInstallCommand,
  gitCredentialInstallCommand,
  sessionRepoCheckouts,
  destRelativeToWorkspace,
} from "@locus/shared";
import { bootNote, cloneStartNote } from "./sessionBootNotes.js";
import { redactVm } from "../core/redact.js";
import { workspacePath } from "../core/guests.js";
import { syncHostShareToWindows } from "../media/winshare.js";
import { loadWorkspaceEnvironment } from "../workspace/workspaceMeta.js";
import { now, type SessionInternals } from "./sessionInternals.js";

export async function applyWorkspaceEnvironment(
  svc: SessionInternals,
  sessionId: string,
  vm: VmInstance,
): Promise<void> {
  if (svc.envApplied.has(sessionId)) return;
  svc.envApplied.add(sessionId);
  svc.boots.step(sessionId, "setup");
  try {
    const session = await svc.require(sessionId);
    const guestRoot = workspacePath(session.os, sessionRuntime(session)).replace(/\\/g, "/");
    const checkouts = sessionRepoCheckouts(session);
    const roots =
      checkouts.length > 1
        ? checkouts.map((row) => {
            const rel = destRelativeToWorkspace(row.dest, guestRoot);
            return rel ? join(vm.diskPath, ...rel.split("/")) : vm.diskPath;
          })
        : [vm.diskPath];
    for (const root of roots) {
      const env = await loadWorkspaceEnvironment(root);
      if (!env) continue;
      if (env.ports?.length) svc.docker.noteListeningPorts?.(vm.id, env.ports);
      const install = environmentInstallCommand(env);
      const rel =
        root === vm.diskPath ? "" : root.slice(vm.diskPath.length + 1).replace(/\\/g, "/");
      const cwd = rel ? `${guestRoot}/${rel}` : undefined;
      if (install) {
        await svc.guests
          .forVm(vm)
          .execute({
            name: "exec",
            args: { command: install, timeout_ms: 300_000, ...(cwd ? { cwd } : {}) },
          })
          .catch(() => undefined);
      }
      if (env.start) {
        await svc.guests
          .forVm(vm)
          .execute({
            name: "start_process",
            args: { command: env.start, ...(cwd ? { cwd } : {}) },
          })
          .catch(() => undefined);
      }
      if (env.ports?.length && !(await svc.require(sessionId)).preview) {
        const port = pickPreviewPort(env.ports) ?? env.ports[0]!;
        await svc.store.mutateSession(sessionId, (current) => {
          current.preview = { port };
        });
      }
    }
  } finally {
    svc.envApplied.delete(sessionId);
  }
  await svc.maybeFinishBootSteps(sessionId);
}

export async function installGuestGitAuth(svc: SessionInternals, vm: VmInstance): Promise<void> {
  if (isWindows(vm.os)) return;
  await svc.guests
    .forVm(vm)
    .execute({ name: "exec", args: { command: gitCredentialInstallCommand() } })
    .catch(() => undefined);
}

export async function onVmStatus(
  svc: SessionInternals,
  id: string,
  status: string,
  error?: string,
): Promise<void> {
  const vm = svc.getMachine(id);
  if (vm) {
    try {
      await svc.persistVm(vm);
    } catch {
      /* store may already be torn down in tests */
    }
  }
  svc.hub.broadcast({ type: "vm.status", id, status: status as VmInstance["status"], error });
  if (vm) svc.hub.broadcast({ type: "vm.updated", vm: redactVm(vm) });
  try {
    const sessions = await svc.store.loadSessions();
    const session = sessions.find((s) => s.vmId === id);
    if (!session) return;
    if (status === "stopped" || status === "error")
      svc.computerCapabilitiesProbed.delete(session.id);
    if (
      vm &&
      isGuestReady(status) &&
      sessionRuntime(session) === "vm" &&
      !svc.computerCapabilitiesProbed.has(session.id)
    ) {
      const guest = svc.guests.forVm(vm);
      if (guest.liveGuest) {
        svc.computerCapabilitiesProbed.add(session.id);
        void (async () => {
          const abort = new AbortController();
          const timer = setTimeout(() => abort.abort(), 5000);
          try {
            const result = await guest.execute(
              { name: "computer_capabilities", args: {} },
              abort.signal,
            );
            if (!abort.signal.aborted)
              await svc.appendMessage(session.id, {
                id: randomUUID(),
                role: "system",
                content: `Computer capabilities at boot:\n${wrapHostileToolOutput("computer_capabilities", result.output.slice(0, 8000))}`,
                createdAt: now(),
              });
          } catch {
            /* A missing desktop must not prevent the guest booting. */
          } finally {
            clearTimeout(timer);
          }
        })();
      }
    }
    if (isGuestReady(status) || status === "error" || status === "stopped") {
      svc.guestBoot.dropExpected(session.id);
    }
    if (status === "error") svc.boots.fail(session.id, error || "Guest entered an error state.");
    if (status === "stopped" && svc.boots.isRunning(session.id)) svc.boots.clear(session.id);
    if (status === "error" || status === "stopped") {
      svc.imageBuildNoted.delete(session.id);
      svc.imageBuildFinished.delete(session.id);
      svc.clearImageProgress(session.id);
    }
    const chatting = svc.aborts.has(session.id);
    const mapped =
      status === "running"
        ? chatting
          ? "running"
          : "idle"
        : status === "error"
          ? "error"
          : status === "stopped"
            ? "stopped"
            : chatting
              ? "running"
              : "provisioning";
    const updated = await svc.store.mutateSession(session.id, (current) => {
      current.status = mapped;
      current.error = error;
    });
    if (updated) svc.hub.broadcast({ type: "session.updated", session: updated });
    const note = bootNote(status, error, sessionRuntime(session));
    const skipReadyNote = chatting && isGuestReady(status);
    if (
      note &&
      !skipReadyNote &&
      !session.messages.some((m) => m.role === "system" && m.content === note)
    ) {
      await svc.appendMessage(session.id, {
        id: randomUUID(),
        role: "system",
        content: note,
        createdAt: now(),
      });
    }
    if (status === "running") {
      await svc.cloneRepoIfNeeded(session.id);
      await svc.syncChatAttachments(session.id);
      await svc.syncWindowsShare(session.id);
      await svc.attachGuestMcp(session.id);
      await svc.maybeFinishBootSteps(session.id);
    }
    if (isGuestReady(status)) {
      await svc.syncGuestTree(session.id);
      await svc.resumeIgnoredStartPrompt(session.id);
    }
    if (status === "stopped" || status === "error") {
      svc.closeIdeTunnel(session.id);
      svc.mcp.detachGuest(session.id);
    }
  } catch {
    /* store may already be torn down in tests */
  }
}

export async function syncWindowsShare(svc: SessionInternals, sessionId: string): Promise<void> {
  const session = await svc.get(sessionId);
  if (!session || !isWindows(session.os) || !session.vmId) return;
  const vm = svc.hypervisor.get(session.vmId);
  if (!vm) return;
  const share = (await svc.store.loadConfig()).advanced.hostSharePath?.trim();
  if (!share) return;
  try {
    await syncHostShareToWindows(vm, share);
  } catch {
    /* guest SSH may not be ready yet */
  }
}

export async function cloneRepoIfNeeded(svc: SessionInternals, sessionId: string): Promise<void> {
  const inflight = svc.cloneInflight.get(sessionId);
  if (inflight) return inflight;
  if (svc.cloned.has(sessionId)) return;
  const work = svc
    .runCloneRepo(sessionId)
    .finally(() => {
      if (svc.cloneInflight.get(sessionId) === work) svc.cloneInflight.delete(sessionId);
    })
    .then(() => svc.maybeFinishBootSteps(sessionId));
  svc.cloneInflight.set(sessionId, work);
  return work;
}

export async function runCloneRepo(svc: SessionInternals, sessionId: string): Promise<void> {
  if (svc.cloned.has(sessionId)) return;
  const session = await svc.get(sessionId);
  if (!session?.repo?.url) return;
  const runtime = sessionRuntime(session);
  if (runtime !== "host" && !session.vmId) return;
  svc.cloned.add(sessionId);
  const config = await svc.store.loadConfig();
  const checkouts = isCanvasSession(session) ? [session.repo] : sessionRepoCheckouts(session);
  if (
    runtime === "host" &&
    !svc.isWorkerSession(session) &&
    checkouts.some((checkout) => !svc.liveCheckoutReady(session, checkout))
  ) {
    await svc.boots.begin(sessionId, { kind: "host", key: bootHistoryKey("host"), repo: true });
  }
  svc.boots.step(sessionId, "clone");
  const workspace = workspacePath(session.os, runtime).replace(/\\/g, "/");
  let anyOk = false;
  try {
    for (const [index, checkout] of checkouts.entries()) {
      const dest =
        isCanvasSession(session) && session.repo?.url
          ? DESIGN_REPO_CONTEXT_PATH
          : checkout.dest?.trim() || workspace;
      if (svc.liveCheckoutReady(session, checkout)) {
        anyOk = true;
        continue;
      }
      const forge = await svc.sessionForgeFresh(config, session, checkout);
      await svc.appendMessage(sessionId, {
        id: randomUUID(),
        role: "system",
        content: cloneStartNote({
          url: checkout.url,
          dest,
          runtime,
          design: isCanvasSession(session),
        }),
        createdAt: now(),
      });
      svc.broadcastCloneProgress(sessionId, cloneStartProgress(), true);
      const result = await svc.executeTool(
        sessionId,
        {
          name: "git_clone",
          args: {
            url: checkout.url,
            dest,
            ref: checkout.ref ?? "",
            pull: index === 0 ? session.pull?.number : undefined,
            token: forge?.token ?? "",
            forge: checkout.forge ?? forge?.kind,
          },
        },
        {
          ignoreAllowlist: true,
          onOutput: (chunk) => {
            const acc = `${svc.cloneOutputBuf.get(sessionId) ?? ""}${chunk}`;
            svc.cloneOutputBuf.set(sessionId, acc.length > 8000 ? acc.slice(-4000) : acc);
            const parsed = parseGitCloneProgress(acc);
            if (parsed) svc.broadcastCloneProgress(sessionId, parsed);
          },
        },
      );
      const output = redactText(result.output, forge?.token ? [forge.token] : []);
      const hint = result.ok ? undefined : gitCloneAuthFailureHint(output);
      svc.broadcastCloneProgress(sessionId, cloneDoneProgress(), true);
      await svc.appendMessage(sessionId, {
        id: randomUUID(),
        role: "system",
        content: result.ok
          ? isCanvasSession(session)
            ? `Cloned ${checkout.url} into ${dest} for canvas context (read-only reference)`
            : `Cloned ${checkout.url} into the ${runtime === "host" ? "host workspace" : "guest"} at ${dest}`
          : `Clone failed: ${output}${hint ? `\n${hint}` : ""}`,
        createdAt: now(),
      });
      if (result.ok) anyOk = true;
    }
    svc.clearCloneProgress(sessionId);
    if (!anyOk) svc.boots.fail(sessionId, "Clone failed");
    if (anyOk && !isCanvasSession(session) && session.vmId) {
      const live = svc.getMachine(session.vmId);
      if (live) await svc.applyWorkspaceEnvironment(sessionId, live).catch(() => undefined);
    }
    await svc.landStudioWorkspace(session.id);
  } catch (err) {
    svc.cloned.delete(sessionId);
    const message = err instanceof Error ? err.message : "clone failed";
    svc.boots.fail(sessionId, message);
    await svc.appendMessage(sessionId, {
      id: randomUUID(),
      role: "system",
      content: `Clone skipped: ${message}`,
      createdAt: now(),
    });
    svc.clearCloneProgress(sessionId);
  }
}

export function broadcastCloneProgress(
  svc: SessionInternals,
  sessionId: string,
  progress: CloneProgress,
  force = false,
): void {
  const prev = svc.cloneProgressAt.get(sessionId);
  const t = Date.now();
  const percent = !force && prev ? Math.max(prev.percent, progress.percent) : progress.percent;
  const sameBar = Boolean(prev && percent === prev.percent && progress.phase === prev.phase);
  const sameDetail = Boolean(prev && sameCloneProgressDetail(prev, progress));
  if (!force && prev && sameBar && sameDetail && t - prev.t < 200) return;
  if (!force && prev && sameBar && !sameDetail && t - prev.t < 80) return;
  svc.cloneProgressAt.set(sessionId, {
    t,
    percent,
    phase: progress.phase,
    received: progress.received,
    rate: progress.rate,
    phasePercent: progress.phasePercent,
    size: progress.size,
    total: progress.total,
  });
  svc.hub.broadcast({
    type: "clone.progress",
    sessionId,
    percent,
    phase: progress.phase,
    done: progress.done,
    phasePercent: progress.phasePercent,
    received: progress.received,
    total: progress.total,
    size: progress.size,
    rate: progress.rate,
  });
}

export function clearCloneProgress(svc: SessionInternals, sessionId: string): void {
  svc.cloneProgressAt.delete(sessionId);
  svc.cloneOutputBuf.delete(sessionId);
  svc.hub.broadcast({
    type: "clone.progress",
    sessionId,
    percent: 100,
    phase: "Done",
    done: true,
    clear: true,
  });
}

export function queueImageBuild(
  svc: SessionInternals,
  vmId: string,
  progress: ImageBuildProgress,
): void {
  const vm = svc.docker.get(vmId) ?? svc.getMachine(vmId);
  const sessionId = vm?.sessionId;
  if (!sessionId) return;
  const next = (svc.imageBuildChain.get(sessionId) ?? Promise.resolve()).then(
    () => svc.applyImageBuild(sessionId, vm, progress),
    () => svc.applyImageBuild(sessionId, vm, progress),
  );
  svc.imageBuildChain.set(sessionId, next);
}

export async function applyImageBuild(
  svc: SessionInternals,
  sessionId: string,
  vm: VmInstance,
  progress: ImageBuildProgress,
): Promise<void> {
  const image = vm.dockerImage ?? "locus/agent:0.1";
  if (!progress.done && !svc.imageBuildNoted.has(sessionId)) {
    svc.imageBuildNoted.add(sessionId);
    await svc.appendMessage(sessionId, {
      id: randomUUID(),
      role: "system",
      content: imageBuildStartNote(image),
      createdAt: now(),
    });
    svc.broadcastImageProgress(sessionId, progress, true);
    return;
  }
  svc.broadcastImageProgress(sessionId, progress);
  if (!progress.done) return;
  if (svc.imageBuildNoted.has(sessionId) && !svc.imageBuildFinished.has(sessionId)) {
    svc.imageBuildFinished.add(sessionId);
    await svc.appendMessage(sessionId, {
      id: randomUUID(),
      role: "system",
      content: imageBuildDoneNote(image),
      createdAt: now(),
    });
  }
  svc.clearImageProgress(sessionId);
}

export function broadcastImageProgress(
  svc: SessionInternals,
  sessionId: string,
  progress: ImageBuildProgress,
  force = false,
): void {
  const prev = svc.imageBuildAt.get(sessionId);
  const t = Date.now();
  const percent = !force && prev ? Math.max(prev.percent, progress.percent) : progress.percent;
  const next: ImageBuildProgress = { ...progress, percent };
  if (!force && prev && sameImageBuildProgress(prev, next) && t - prev.t < 200) return;
  svc.imageBuildAt.set(sessionId, { t, ...next });
  svc.hub.broadcast({
    type: "image.progress",
    sessionId,
    percent,
    phase: progress.phase,
    done: progress.done,
    step: progress.step,
    total: progress.total,
    cached: progress.cached,
    detail: progress.detail,
  });
}

export function clearImageProgress(svc: SessionInternals, sessionId: string): void {
  svc.imageBuildAt.delete(sessionId);
  svc.hub.broadcast({
    type: "image.progress",
    sessionId,
    percent: 100,
    phase: "Done",
    done: true,
    clear: true,
  });
}
