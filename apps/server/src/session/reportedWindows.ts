/**
 * Context windows that providers told us about: a CLI's usage report (Claude Code `modelUsage`,
 * Codex rollout `model_context_window`, Cursor CLI `contextWindow`) or a server lookup (Ollama,
 * LM Studio, OpenRouter). Keyed by provider id and model. In memory only: lookups are cheap and a
 * CLI reports again on its next turn.
 */
import type { AiProvider } from "@locus/shared";
import { fetchReportedContextWindow } from "@locus/providers";

/** Local servers can be restarted with a different context at any time; re-ask often. */
const LOCAL_TTL_MS = 60_000;
const REMOTE_TTL_MS = 6 * 60 * 60_000;

type Row = { window: number; at: number; ttl: number };

export class ReportedWindows {
  private rows = new Map<string, Row>();
  private inflight = new Map<string, Promise<void>>();

  private key(providerId: string | undefined, model: string): string {
    return `${providerId ?? ""}\u0000${model.toLowerCase()}`;
  }

  get(providerId: string | undefined, model: string): number | undefined {
    const row = this.rows.get(this.key(providerId, model));
    if (!row) return undefined;
    if (row.ttl > 0 && Date.now() - row.at > row.ttl) return undefined;
    return row.window > 0 ? row.window : undefined;
  }

  /** From a CLI usage report: kept until the CLI reports a different size. */
  set(providerId: string | undefined, model: string, window: number | undefined): void {
    if (typeof window !== "number" || !Number.isFinite(window) || window <= 0) return;
    this.rows.set(this.key(providerId, model), {
      window: Math.round(window),
      at: Date.now(),
      ttl: 0,
    });
  }

  /**
   * Ask the provider's server, at most once per TTL. Resolves quickly (the lookup times out at
   * 1.5s) and never throws; callers await it before sizing the prompt.
   */
  async refresh(
    provider: Pick<AiProvider, "id" | "kind" | "baseUrl" | "name" | "apiKey" | "extraHeaders">,
    model: string,
    fetchFn?: typeof fetch,
    local = false,
  ): Promise<void> {
    const key = this.key(provider.id, model);
    const row = this.rows.get(key);
    const ttl = local ? LOCAL_TTL_MS : REMOTE_TTL_MS;
    if (row && (row.ttl === 0 || Date.now() - row.at <= row.ttl)) return;
    const running = this.inflight.get(key);
    if (running) return running;
    const task = fetchReportedContextWindow(provider, model, fetchFn)
      .then((window) => {
        // Remember "no answer" too (window 0), so a server that reports nothing is not asked
        // again every round.
        this.rows.set(key, { window: window ?? 0, at: Date.now(), ttl });
      })
      .catch(() => undefined)
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }
}

/** One cache per control-plane process. */
export const reportedWindows = new ReportedWindows();
