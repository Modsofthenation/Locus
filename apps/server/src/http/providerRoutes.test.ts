import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import type { AiProvider } from "@locus/shared";
import type { ProviderSelfTest } from "@locus/providers";
import { JsonStore } from "../core/store.js";
import { registerProviderRoutes } from "./providerRoutes.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "locus-provider-routes-"));
  dirs.push(dir);
  const store = new JsonStore(dir);
  await store.init();
  const config = await store.loadConfig();
  await store.saveConfig({
    ...config,
    providers: config.providers.map((p, i) => ({ ...p, enabled: i < 2 })),
  });
  const tested: string[] = [];
  const app = new Hono();
  registerProviderRoutes(app, {
    store,
    listModels: async () => [],
    selfTest: async (provider: AiProvider): Promise<ProviderSelfTest> => {
      tested.push(provider.id);
      const ok = tested.length === 1;
      return {
        providerId: provider.id,
        providerName: provider.name,
        kind: provider.kind,
        cli: false,
        ok,
        ms: 1,
        steps: [{ id: "turn", label: "Answers a prompt", status: ok ? "pass" : "fail", ms: 1 }],
        findings: ok
          ? []
          : [{ severity: "error", area: "setup", problem: "Key refused", fix: "Fix the key" }],
      };
    },
  });
  return { app, store, tested, providers: (await store.loadConfig()).providers };
}

describe("provider self-test route", () => {
  it("tests every enabled provider and returns a report", async () => {
    const { app, tested, providers } = await setup();
    const res = await app.request("/api/providers/self-test", { method: "POST", body: "{}" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: ProviderSelfTest[]; platform: string };
    expect(tested.sort()).toEqual(
      providers
        .filter((p) => p.enabled)
        .map((p) => p.id)
        .sort(),
    );
    expect(body.results).toHaveLength(2);
    expect(body.results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(body.platform).toContain(process.platform);
  });

  it("tests only the providers asked for, enabled or not", async () => {
    const { app, tested, providers } = await setup();
    const disabled = providers.find((p) => !p.enabled)!;
    const res = await app.request("/api/providers/self-test", {
      method: "POST",
      body: JSON.stringify({ ids: [disabled.id] }),
    });
    expect(res.status).toBe(200);
    expect(tested).toEqual([disabled.id]);
  });

  it("refuses when nothing matches", async () => {
    const { app } = await setup();
    const res = await app.request("/api/providers/self-test", {
      method: "POST",
      body: JSON.stringify({ ids: ["nope"] }),
    });
    expect(res.status).toBe(400);
  });
});
