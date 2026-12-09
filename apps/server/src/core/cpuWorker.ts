import { parentPort } from "node:worker_threads";
import { isCpuTaskName, runCpuTaskHere, transferablesOf } from "./cpuTasks.js";

/**
 * Worker-thread entry for `cpuPool.ts`. Bundled beside the control plane as `cpuWorker.mjs`
 * (`apps/desktop/scripts/bundle-server.mjs`); from source it runs through tsx.
 */
type Request = { id: number; kind: unknown; input: unknown };

const port = parentPort;
if (!port) throw new Error("cpuWorker must run as a worker thread");

port.on("message", (msg: Request) => {
  void (async () => {
    try {
      if (!isCpuTaskName(msg.kind)) throw new Error(`unknown CPU task: ${String(msg.kind)}`);
      const value = await runCpuTaskHere(msg.kind, msg.input as never, { inline: false });
      port.postMessage({ id: msg.id, ok: true, value }, transferablesOf(value));
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      port.postMessage({
        id: msg.id,
        ok: false,
        error: {
          name: e.name,
          message: e.message,
          stack: e.stack,
          code: (e as { code?: unknown }).code,
        },
      });
    }
  })();
});
