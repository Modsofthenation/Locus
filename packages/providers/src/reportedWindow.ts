/**
 * Ask an OpenAI-compatible server how large a model's context window is, for servers that say:
 * Ollama (`/api/ps` for the loaded context, `/api/show` for a `num_ctx` parameter), LM Studio
 * (`/api/v0/models/<id>`), and OpenRouter (`/models`). Anything else answers undefined and the
 * caller falls back to the built-in table.
 */
import { isOllamaProvider, isOpenRouterProvider, type AiProvider } from "@locus/shared";

type FetchFn = typeof fetch;

const LOOKUP_TIMEOUT_MS = 1_500;

export async function fetchReportedContextWindow(
  provider: Pick<AiProvider, "kind" | "baseUrl" | "name" | "apiKey" | "extraHeaders">,
  model: string,
  fetchFn: FetchFn = fetch,
): Promise<number | undefined> {
  if (!model.trim()) return undefined;
  try {
    if (isOllamaProvider(provider)) return await ollamaWindow(provider.baseUrl, model, fetchFn);
    if (isOpenRouterProvider(provider)) {
      return await openRouterWindow(provider.baseUrl, model, fetchFn);
    }
    if (isLmStudioBase(provider.baseUrl))
      return await lmStudioWindow(provider.baseUrl, model, fetchFn);
  } catch {
    /* unreachable server or unexpected body: no reported window */
  }
  return undefined;
}

function serverRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}

async function getJson(url: string, fetchFn: FetchFn, init?: RequestInit): Promise<unknown> {
  const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
  if (!res.ok) return undefined;
  return (await res.json()) as unknown;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function sameModel(a: unknown, model: string): boolean {
  if (typeof a !== "string") return false;
  const x = a.toLowerCase();
  const y = model.toLowerCase();
  return x === y || x === `${y}:latest` || `${x}:latest` === y;
}

/**
 * Ollama serves `/v1` with the model's configured `num_ctx` (or the server default), not the
 * model's maximum. A loaded model's `/api/ps` row names the real context; otherwise take
 * `num_ctx` from the Modelfile parameters. The model's maximum (`model_info.*.context_length`)
 * is not used: Ollama will not run that much unless told to.
 */
async function ollamaWindow(baseUrl: string, model: string, fetchFn: FetchFn) {
  const root = serverRoot(baseUrl);
  const ps = record(await getJson(`${root}/api/ps`, fetchFn));
  const rows = Array.isArray(ps?.models) ? ps.models : [];
  for (const row of rows) {
    const entry = record(row);
    if (entry && (sameModel(entry.name, model) || sameModel(entry.model, model))) {
      const loaded = positive(entry.context_length);
      if (loaded) return loaded;
    }
  }
  const show = record(
    await getJson(`${root}/api/show`, fetchFn, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
    }),
  );
  const params = typeof show?.parameters === "string" ? show.parameters : "";
  const m = /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(params);
  return m ? positive(Number(m[1])) : undefined;
}

async function openRouterWindow(baseUrl: string, model: string, fetchFn: FetchFn) {
  const body = record(await getJson(`${baseUrl.replace(/\/+$/, "")}/models`, fetchFn));
  const rows = Array.isArray(body?.data) ? body.data : [];
  for (const row of rows) {
    const entry = record(row);
    if (entry && entry.id === model) {
      return positive(record(entry.top_provider)?.context_length) ?? positive(entry.context_length);
    }
  }
  return undefined;
}

const LM_STUDIO_PORT = "1234";

function isLmStudioBase(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const url = new URL(baseUrl);
    return (
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1") &&
      url.port === LM_STUDIO_PORT
    );
  } catch {
    return false;
  }
}

async function lmStudioWindow(baseUrl: string, model: string, fetchFn: FetchFn) {
  const body = record(
    await getJson(`${serverRoot(baseUrl)}/api/v0/models/${encodeURIComponent(model)}`, fetchFn),
  );
  return positive(body?.loaded_context_length) ?? positive(body?.max_context_length);
}
