/**
 * Per-session gate for `spawn_agent` helpers.
 *
 * Read-only helpers (explore, review) share up to `limit` slots, so several can run side by side
 * when the model asks for them in one round. An exclusive helper (implement) writes the
 * workspace: it waits until no other helper is running and holds the session to itself.
 *
 * `has(sessionId)` answers "is any helper running for this session", which is what the prompt
 * and tool-offer checks elsewhere need.
 */

type SessionSlots = {
  running: number;
  exclusive: boolean;
  waiters: Set<() => void>;
};

export type SubagentSlotRequest = {
  /** Most helpers that may run at once for this session (at least 1). */
  limit: number;
  /** Run alone: wait for every other helper to finish and keep new ones out. */
  exclusive?: boolean;
  signal?: AbortSignal;
};

export class SubagentSlots {
  private sessions = new Map<string, SessionSlots>();

  has(sessionId: string): boolean {
    return this.count(sessionId) > 0;
  }

  count(sessionId: string): number {
    return this.sessions.get(sessionId)?.running ?? 0;
  }

  /** Whether `acquire` with this request would have to wait right now. */
  wouldWait(sessionId: string, req: Pick<SubagentSlotRequest, "limit" | "exclusive">): boolean {
    return !this.fits(this.sessions.get(sessionId), req);
  }

  /**
   * Wait for a slot. Resolves to a release function, or `undefined` when `signal` aborts first.
   * Release is idempotent.
   */
  async acquire(sessionId: string, req: SubagentSlotRequest): Promise<(() => void) | undefined> {
    // Look the entry up again after every wait: a release that empties it prunes it from the map.
    let state = this.state(sessionId);
    while (!this.fits(state, req)) {
      if (req.signal?.aborted) {
        this.prune(sessionId, state);
        return undefined;
      }
      const waitingOn = state;
      await new Promise<void>((resolve) => {
        const wake = () => {
          waitingOn.waiters.delete(wake);
          req.signal?.removeEventListener("abort", wake);
          resolve();
        };
        waitingOn.waiters.add(wake);
        req.signal?.addEventListener("abort", wake, { once: true });
      });
      state = this.state(sessionId);
    }
    if (req.signal?.aborted) {
      this.prune(sessionId, state);
      return undefined;
    }
    const held = state;
    held.running += 1;
    if (req.exclusive) held.exclusive = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.running = Math.max(0, held.running - 1);
      if (req.exclusive) held.exclusive = false;
      // Wake everyone waiting: each re-checks whether it fits, so an exclusive waiter and
      // several shared ones sort themselves out without a fairness queue.
      for (const wake of [...held.waiters]) wake();
      this.prune(sessionId, held);
    };
  }

  private fits(
    state: SessionSlots | undefined,
    req: Pick<SubagentSlotRequest, "limit" | "exclusive">,
  ): boolean {
    if (!state || state.running === 0) return true;
    if (state.exclusive || req.exclusive) return false;
    return state.running < Math.max(1, req.limit);
  }

  private state(sessionId: string): SessionSlots {
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = { running: 0, exclusive: false, waiters: new Set() };
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  private prune(sessionId: string, state: SessionSlots): void {
    if (state.running === 0 && state.waiters.size === 0 && this.sessions.get(sessionId) === state) {
      this.sessions.delete(sessionId);
    }
  }
}
