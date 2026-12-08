/**
 * Guests placed on a worker: connecting, the display pipe, idle reaping, orphaned compute, and checkpoint resume.
 */
import type { AgentSession } from "@locus/shared";
import {
  isGuestReady,
  lastUserPrompt,
  canRewind,
  INTERRUPTED_TURN_NOTE,
  sessionRuntime,
  workerIdleTtlMs,
  sessionComputeMs,
  workerProvisionsCompute,
  sandboxWorkerKind,
  type WorkerBackend,
  rewindTargets,
} from "@locus/shared";
import { WorkerClient } from "@locus/worker";
import { redactVm } from "../core/redact.js";
import { type SessionInternals } from "./sessionInternals.js";

export async function requireWorker(
  svc: SessionInternals,
  session: AgentSession,
): Promise<WorkerClient> {
  if (!svc.isWorkerSession(session) || !session.backendId) {
    throw new Error("Pick a worker in Settings → Workers");
  }
  const config = await svc.store.loadConfig();
  const backend = (config.workers ?? []).find((row) => row.id === session.backendId);
  if (!backend) throw new Error("Worker was removed from Settings → Workers");
  if (workerProvisionsCompute(backend)) {
    const handle = session.remoteGuestId ? svc.compute.get(session.remoteGuestId) : undefined;
    if (!handle?.url) throw new Error("Compute worker is not provisioned");
    const row = {
      ...backend,
      url: handle.url,
      token: handle.token,
      fingerprint: handle.gateway ? undefined : handle.fingerprint,
    };
    const cacheKey = `${backend.id}:${handle.id}`;
    const existing = svc.workers.get(cacheKey);
    if (
      existing &&
      existing.backend.url === row.url &&
      existing.backend.token === row.token &&
      existing.backend.fingerprint === row.fingerprint
    ) {
      return svc.withPlane(existing, config.workerPlaneId);
    }
    const client = new WorkerClient(
      row,
      svc.fetchFn === fetch ? undefined : (input, init) => svc.fetchFn(input, init),
      undefined,
      handle.gateway,
    );
    svc.workers.set(cacheKey, client);
    return svc.withPlane(client, config.workerPlaneId);
  }
  if (!backend.token?.trim()) throw new Error("Add a worker token in Settings → Workers");
  if (backend.url.startsWith("https:") && !backend.fingerprint) {
    throw new Error("Test connection in Settings → Workers to pin this worker's TLS fingerprint");
  }
  const existing = svc.workers.get(backend.id);
  if (
    existing &&
    existing.backend.url === backend.url &&
    existing.backend.token === backend.token &&
    existing.backend.fingerprint === backend.fingerprint
  ) {
    return svc.withPlane(existing, config.workerPlaneId);
  }
  const client = new WorkerClient(
    backend,
    svc.fetchFn === fetch ? undefined : (input, init) => svc.fetchFn(input, init),
  );
  svc.workers.set(backend.id, client);
  return svc.withPlane(client, config.workerPlaneId);
}

export function pipeWorkerDisplay(
  svc: SessionInternals,
  vmId: string,
  ws: import("ws").WebSocket,
): boolean {
  const client = [...svc.workers.values()].find((row) => row.get(vmId));
  if (!client) return false;
  void svc.store
    .loadConfig()
    .then((config) => {
      svc.withPlane(client, config.workerPlaneId);
      return client.openDisplaySocket(vmId, (raw) => {
        if (ws.readyState === 1) ws.send(raw);
      });
    })
    .then((remote) => {
      ws.on("message", (data) => {
        if (remote.readyState === 1) remote.send(data);
      });
      const close = () => {
        try {
          remote.close();
        } catch {
          /* already closed */
        }
      };
      ws.on("close", close);
      ws.on("error", close);
      remote.on("close", () => {
        if (ws.readyState === 1) ws.close();
      });
      remote.on("error", () => {
        if (ws.readyState === 1) ws.close(1011, "display unreachable");
      });
    })
    .catch(() => {
      if (ws.readyState === 1) ws.close(1011, "no display");
    });
  return true;
}

export function startWorkerReaper(svc: SessionInternals, intervalMs = 30_000): void {
  if (svc.workerReaper) return;
  svc.workerReaper = setInterval(() => {
    if (svc.workerReapInProgress) return;
    svc.workerReapInProgress = true;
    void (async () => {
      try {
        await svc.reapOrphanCompute();
      } catch {
        console.warn("Compute reconciliation failed and will retry");
      }
      try {
        await svc.reapIdleWorkerGuests();
      } catch {
        console.warn("Idle worker cleanup failed and will retry");
      } finally {
        svc.workerReapInProgress = false;
      }
    })();
  }, intervalMs);
  svc.workerReaper.unref?.();
}

export async function reapIdleWorkerGuests(
  svc: SessionInternals,
  now = Date.now(),
): Promise<number> {
  const config = await svc.store.loadConfig();
  const sessions = await svc.list();
  let reaped = 0;
  for (const session of sessions) {
    if (!svc.isWorkerSession(session) || !session.vmId) continue;
    if (session.status === "running") continue;
    const backend = (config.workers ?? []).find((row) => row.id === session.backendId);
    if (!backend) continue;
    const ttl = workerIdleTtlMs(backend);
    if (!ttl) continue;
    const last = Date.parse(session.updatedAt);
    if (!Number.isFinite(last) || now - last < ttl) continue;
    try {
      await svc.destroyWorkerGuest(session);
      reaped += 1;
    } catch {
      /* retry on the next tick */
    }
  }
  return reaped;
}

export async function assertSandboxWorkersRetained(
  svc: SessionInternals,
  current: WorkerBackend[],
  next: WorkerBackend[],
): Promise<void> {
  const retiring = new Set(
    current
      .filter(
        (worker) =>
          sandboxWorkerKind(worker.kind) &&
          !next.some(
            (candidate) =>
              candidate.id === worker.id &&
              candidate.kind === worker.kind &&
              candidate.token?.trim(),
          ),
      )
      .map((worker) => worker.id),
  );
  if (!retiring.size) return;
  const [sessions, tracked] = await Promise.all([svc.list(), svc.compute.listOrphans(new Set())]);
  if (
    tracked.some((row) => retiring.has(row.backendId)) ||
    sessions.some(
      (session) =>
        session.backendId &&
        retiring.has(session.backendId) &&
        svc.machineLifecycle.isStartingCompute(session.id),
    )
  ) {
    throw new Error("Finish sandbox cleanup before removing or changing the worker provider");
  }
}

export async function reapOrphanCompute(svc: SessionInternals): Promise<number> {
  const orphans = await svc.pendingComputeCleanup();
  if (!orphans.length) return 0;
  const config = await svc.store.loadConfig();
  let destroyed = 0;
  for (const orphan of orphans) {
    const session = orphan.sessionId ? await svc.get(orphan.sessionId) : undefined;
    // Recheck after reading the session: a boot could have started while the store was read.
    if (orphan.sessionId && svc.machineLifecycle.isStartingCompute(orphan.sessionId)) {
      continue;
    }
    try {
      if (session?.remoteGuestId === orphan.id) {
        if (!orphan.cleanupPending) continue;
        await svc.destroyWorkerGuest(session);
      } else {
        const backend = (config.workers ?? []).find((row) => row.id === orphan.backendId);
        await svc.compute.destroy(orphan.id, backend);
      }
      destroyed += 1;
    } catch {
      console.warn(`Compute cleanup pending for worker ${orphan.backendId}, resource ${orphan.id}`);
    }
  }
  return destroyed;
}

export async function destroyWorkerGuest(
  svc: SessionInternals,
  session: AgentSession,
): Promise<void> {
  svc.closeProxy(session.id);
  svc.closeIdeTunnel(session.id);
  const remoteId = session.remoteGuestId;
  if (remoteId) {
    if (sandboxWorkerKind(remoteId.split(":", 1)[0])) svc.haltTurn(session.id);
    // Terminate the billable resource through the provider even if the guest is unreachable.
    const config = await svc.store.loadConfig();
    const backend = (config.workers ?? []).find((row) => row.id === session.backendId);
    try {
      await svc.compute.destroy(remoteId, backend);
    } catch {
      const message = "Cloud compute cleanup pending. The provider has not confirmed termination.";
      await svc.patch(session.id, { status: "error", error: message });
      throw new Error(message);
    }
    svc.workers.delete(`${session.backendId}:${remoteId}`);
  }
  if (session.vmId) {
    const vmId = session.vmId;
    svc.guests.drop(vmId);
    if (!remoteId) {
      const client = await svc.requireWorker(session).catch(() => undefined);
      try {
        await client?.destroy(vmId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/not found/i.test(msg) && !/404/.test(msg)) throw err;
      }
    }
    await svc.store.deleteVm(vmId).catch(() => undefined);
  }
  // The workspace went with the guest (or the whole task): clone again on the next start.
  if (remoteId || sessionRuntime(session) !== "host") svc.cloned.delete(session.id);
  await svc.patch(session.id, {
    vmId: undefined,
    status: "stopped",
    error: undefined,
    computeMs: sessionComputeMs(session),
    computeStartedAt: undefined,
    remoteGuestId: undefined,
  });
}

export async function workerConnection(
  svc: SessionInternals,
  sessionId: string,
): Promise<import("@locus/shared").WorkerConnectionStatus> {
  const session = await svc.require(sessionId);
  if (!svc.isWorkerSession(session)) throw new Error("This agent runs on this machine");
  const vmId = session.vmId;
  if (!vmId) return { connection: "missing", task: "unknown", canResume: false };
  const reconnecting = svc.reconnectingWorkerTurns.has(sessionId);
  try {
    const client = await svc.requireWorker(session);
    const before = client.get(vmId);
    const vm = await client.guestConnection(vmId);
    if (!vm) return { connection: "missing", task: "unknown", canResume: false };
    svc.attachWorkerGuest(session, client, vm);
    if (before?.status !== vm.status || before?.updatedAt !== vm.updatedAt) {
      svc.hub.broadcast({ type: "vm.updated", vm: redactVm(vm) });
    }
    const cli = await client.cliRunStatus(vmId).catch(() => "unknown" as const);
    const interrupted =
      session.workerInterrupted || session.messages.at(-1)?.content === INTERRUPTED_TURN_NOTE;
    const hasPrompt = Boolean(lastUserPrompt(session.messages));
    const ready = isGuestReady(vm.status);
    return {
      connection: ready ? "connected" : "stopped",
      task:
        cli === "running"
          ? "running"
          : session.status === "running" && !reconnecting
            ? "running"
            : cli === "finished" ||
                (hasPrompt && ["idle", "error", "stopped"].includes(session.status))
              ? "finished"
              : "unknown",
      reconnecting,
      canResume:
        ready &&
        !reconnecting &&
        cli !== "running" &&
        session.status !== "running" &&
        (session.status === "error" || interrupted) &&
        canRewind(session) &&
        hasPrompt,
    };
  } catch {
    return { connection: "unreachable", task: "unknown", reconnecting, canResume: false };
  }
}

export async function resumeWorkerCheckpoint(
  svc: SessionInternals,
  sessionId: string,
): Promise<AgentSession> {
  if (svc.recoveringWorkerTurns.has(sessionId))
    throw new Error("Worker recovery is already running");
  svc.recoveringWorkerTurns.add(sessionId);
  try {
    if (!(await svc.workerConnection(sessionId)).canResume)
      throw new Error("No interrupted worker turn can be resumed");
    const session = await svc.require(sessionId);
    if (session.status === "running") throw new Error("The agent is already running");
    const checkpoint = rewindTargets(session).at(-1);
    const prompt =
      checkpoint &&
      session.messages
        .slice(checkpoint.messageCount)
        .find((message) => message.role === "user" && !message.hidden && message.content.trim());
    if (!checkpoint || !prompt) throw new Error("The saved checkpoint has no interrupted prompt");
    await svc.rewind(sessionId, checkpoint.id);
    if (session.queue?.length) {
      await svc.patch(sessionId, { queue: session.queue, queuePaused: session.queuePaused });
    }
    await svc.sendChat(sessionId, prompt.content, {
      attachments: prompt.attachments,
      workerRecovery: true,
    });
    return svc.require(sessionId);
  } finally {
    svc.recoveringWorkerTurns.delete(sessionId);
  }
}
