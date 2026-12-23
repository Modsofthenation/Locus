/**
 * Headless game eval for CI (`.github/workflows/benchmark.yml`).
 *
 *   LOCUS_BENCH_API_KEY=… npx tsx apps/server/bench/gameEvalCi.ts \
 *     --provider anthropic --model <id> [--recipe arcade,platformer] [--timeout-min 20] \
 *     [--out game-eval-run.json] [--baseline apps/server/bench/game-eval-baseline.json]
 *
 * Add --write-baseline <file> to save this run's mean as a baseline.
 *
 * Boots a throwaway Locus server, builds each recipe as a real Host game session, plays the
 * result in Chrome, writes the scores, and exits 1 when the mean score falls below
 * `baseline.meanScore - maxDrop`. Without an API key it prints a notice and exits 0. Exit 2:
 * setup problem.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { MockHypervisor } from "@locus/hypervisor";
import {
  GAME_EVAL_WEEKLY_IDS,
  formatGameEvalReport,
  gameEvalBaselineFrom,
  gameEvalGate,
  runGameEval,
  summarizeGameEval,
  type GameEvalBaseline,
} from "@locus/shared";
import { gameEvalHttpPort } from "../../cli/src/maintenance.js";
import { createApp } from "../src/app.js";
import { Hub } from "../src/core/hub.js";
import { JsonStore } from "../src/core/store.js";
import { SessionService } from "../src/session/sessions.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

/** The three calls the eval makes, against the throwaway server. */
function httpClient(origin: string) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${origin}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };
  return {
    get: <T>(path: string) => call<T>("GET", path),
    post: <T>(path: string, body?: unknown) => call<T>("POST", path, body),
    delete: <T>(path: string) => call<T>("DELETE", path),
  };
}

// Same policy as the control plane: a stray rejection in a turn is logged, not fatal.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection:", err instanceof Error ? err.message : err);
});

async function main(): Promise<number> {
  const apiKey = process.env.LOCUS_BENCH_API_KEY?.trim();
  if (!apiKey) {
    const text = "LOCUS_BENCH_API_KEY is not set; skipping the game eval.";
    console.log(process.env.GITHUB_ACTIONS ? `::warning title=Game eval::${text}` : text);
    return 0;
  }
  const providerName = arg("provider") ?? process.env.LOCUS_BENCH_PROVIDER;
  const model = arg("model") ?? process.env.LOCUS_BENCH_MODEL;
  if (!providerName || !model) {
    console.error("Pass --provider <kind|name> and --model <id>.");
    return 2;
  }
  const out = resolve(arg("out") ?? "game-eval-run.json");
  const recipeIds = (arg("recipe") ?? GAME_EVAL_WEEKLY_IDS.join(",")).split(",");
  const dataDir = await mkdtemp(join(tmpdir(), "locus-game-eval-"));
  const hypervisor = new MockHypervisor(dataDir);
  let server: ReturnType<typeof serve> | undefined;
  try {
    const store = new JsonStore(dataDir);
    await store.init();
    const config = await store.loadConfig();
    const wanted = providerName.toLowerCase();
    const provider =
      config.providers.find((p) => p.name.toLowerCase() === wanted) ??
      config.providers.find((p) => p.kind.toLowerCase() === wanted);
    if (!provider) {
      console.error(
        `No built-in provider matches "${providerName}". Use one of: ${config.providers.map((p) => p.name).join(", ")}`,
      );
      return 2;
    }
    provider.apiKey = apiKey;
    provider.enabled = true;
    if (process.env.LOCUS_BENCH_BASE_URL?.trim())
      provider.baseUrl = process.env.LOCUS_BENCH_BASE_URL.trim();
    if (!provider.models.includes(model)) provider.models = [...provider.models, model];
    await store.saveConfig(config);

    const sessions = new SessionService(store, hypervisor, new Hub());
    const app = createApp({ store, sessions, hypervisor });
    const port = await new Promise<number>((ready) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) =>
        ready(info.port),
      );
    });
    // The playtest browser asks the session service for its own address.
    process.env.PORT = String(port);

    const client = httpClient(`http://127.0.0.1:${port}`) as Parameters<
      typeof gameEvalHttpPort
    >[0]["client"];
    const results = await runGameEval(gameEvalHttpPort({ client }, { config, runtime: "host" }), {
      targets: [{ providerId: provider.id, model }],
      recipeIds,
      timeoutMs: Number(arg("timeout-min") ?? 20) * 60_000,
      onResult: (row) =>
        console.log(`${row.status} ${row.recipeId} · ${row.score} · ${row.reason}`),
    });
    const report = formatGameEvalReport(results);
    writeFileSync(
      out,
      `${JSON.stringify({ results, summary: summarizeGameEval(results) }, null, 2)}\n`,
    );
    console.log(`${report}\nWrote ${out}`);

    let gateText = "no baseline";
    let exit = 0;
    const baselinePath = arg("baseline");
    if (baselinePath) {
      const gate = gameEvalGate(
        results,
        JSON.parse(readFileSync(resolve(baselinePath), "utf8")) as GameEvalBaseline,
      );
      gateText = gate.message;
      console.log(`Gate: ${gate.message}`);
      if (!gate.ok) {
        if (process.env.GITHUB_ACTIONS)
          console.log(`::error title=Game eval regression::${gate.message}`);
        exit = 1;
      }
    }
    const nextPath = arg("write-baseline");
    if (nextPath) {
      const current = baselinePath
        ? (JSON.parse(readFileSync(resolve(baselinePath), "utf8")) as GameEvalBaseline)
        : undefined;
      const next = gameEvalBaselineFrom(results, {
        model,
        maxDrop: current?.maxDrop ?? 20,
        at: new Date().toISOString(),
      });
      if (next) {
        writeFileSync(resolve(nextPath), `${JSON.stringify(next, null, 2)}\n`);
        console.log(`Wrote ${nextPath} (mean score ${next.meanScore})`);
      } else {
        console.log("Some games could not be built, so this run was not saved as a baseline.");
      }
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### Game eval\n\n${gateText}\n\n\`\`\`\n${report}\n\`\`\`\n`,
      );
    }
    return exit;
  } finally {
    server?.close();
    hypervisor.shutdown();
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    process.exit(2);
  },
);
