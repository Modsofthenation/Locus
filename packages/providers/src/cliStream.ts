export type CliExit = { code: number; stderr: string };

export type CliProcessHandle = {
  lines: AsyncIterable<string>;
  wait(): Promise<CliExit>;
  kill?: () => void;
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export async function reapCliProcess(
  handle: Pick<CliProcessHandle, "wait" | "kill">,
  killAfterMs: number,
  hungMessage: string,
): Promise<CliExit> {
  const exited = handle.wait();
  const winner = await Promise.race([exited, delay(killAfterMs).then(() => "timeout" as const)]);
  if (winner !== "timeout") return winner;
  handle.kill?.();
  return Promise.race([exited, delay(2_000).then(() => ({ code: 1, stderr: hungMessage }))]);
}

/** Shared spawn → lines → reap → done harness. Per-CLI parse stays in the adapter. */
export async function* streamCliLines<TEvent>(opts: {
  command: string;
  handle: Pick<CliProcessHandle, "lines" | "kill">;
  signal?: AbortSignal;
  rewriteError: (err: unknown, command: string) => unknown;
  onLine: (line: string) => { events: TEvent[]; stop?: boolean };
  reap: () => Promise<CliExit>;
  failedExit?: (done: CliExit) => TEvent | undefined;
  /**
   * Extra events after reap. Runs unless the Turn was aborted. When set, it replaces
   * {@link failedExit} (stderr reparse, empty-reply, stray text, id-less continue).
   */
  afterReap?: (done: CliExit, info: { sawTerminal: boolean }) => TEvent[];
  doneEvent: TEvent;
  /**
   * Longest silence on stdout before the CLI is treated as wedged and stopped. Read again
   * after every line, so an adapter can allow more while one of its tools is running.
   * Without it a CLI that stops writing but never exits holds the Turn open forever.
   */
  idleTimeoutMs?: () => number | undefined;
  /** The event reported after an idle stop, given the silence and the CLI's exit. */
  idleEvent?: (idleMs: number, done: CliExit) => TEvent;
}): AsyncGenerator<TEvent> {
  let sawTerminal = false;
  let idledFor: number | undefined;
  const iterator = opts.handle.lines[Symbol.asyncIterator]();
  try {
    for (;;) {
      const idleMs = opts.idleTimeoutMs?.();
      const next = iterator.next();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const step =
        idleMs && idleMs > 0
          ? await Promise.race([
              next,
              new Promise<"idle">((resolve) => {
                timer = setTimeout(() => resolve("idle"), idleMs);
                timer.unref?.();
              }),
            ])
          : await next;
      if (timer) clearTimeout(timer);
      if (step === "idle") {
        idledFor = idleMs;
        // Killing the CLI closes stdout, which settles the pending read.
        opts.handle.kill?.();
        void next.catch(() => undefined);
        break;
      }
      if (step.done) break;
      if (opts.signal?.aborted) break;
      const { events, stop } = opts.onLine(step.value);
      for (const event of events) yield event;
      if (stop) {
        sawTerminal = true;
        break;
      }
    }
    if (idledFor === undefined) await iterator.return?.();
    const done = await opts.reap();
    if (idledFor !== undefined && !opts.signal?.aborted) {
      if (opts.idleEvent) yield opts.idleEvent(idledFor, done);
    } else if (!opts.signal?.aborted) {
      if (opts.afterReap) {
        for (const event of opts.afterReap(done, { sawTerminal })) yield event;
      } else if (!sawTerminal) {
        const fail = opts.failedExit?.(done);
        if (fail) yield fail;
      }
    }
    yield opts.doneEvent;
  } catch (err) {
    throw opts.rewriteError(err, opts.command);
  } finally {
    opts.handle.kill?.();
  }
}
