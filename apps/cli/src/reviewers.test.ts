import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSlackReviewer } from "@locus/shared";
import { runCli } from "./index.js";

type Handler = (body: unknown) => unknown;

async function listen(handlers: Record<string, Handler>) {
  const hits: Array<{ key: string; body: unknown }> = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const key = `${req.method ?? "GET"} ${url.pathname}`;
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
      hits.push({ key, body });
      const handler = handlers[key];
      res.writeHead(handler ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(handler ? handler(body) : { error: `no mock for ${key}` }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  cleanup.push(() => new Promise((resolve) => server.close(() => resolve(undefined))));
  return { url: `http://127.0.0.1:${addr.port}`, hits };
}

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn().catch(() => undefined)));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "locus-cli-reviewers-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function config(reviewers: unknown[]) {
  return {
    providers: [
      {
        id: "p1",
        name: "Key",
        kind: "anthropic",
        baseUrl: "https://a",
        apiKey: "••••••••",
        enabled: true,
      },
    ],
    forges: [{ id: "gh", kind: "github", name: "GitHub", apiBaseUrl: "", token: "••••••••" }],
    integrations: [{ id: "s", kind: "slack", name: "Slack", enabled: true, userToken: "••••••••" }],
    advanced: {},
    slackReviewers: reviewers,
  };
}

const api = parseSlackReviewer({ id: "r1", name: "API", channelId: "C1", providerId: "p1" })!;
const web = parseSlackReviewer({ id: "r2", name: "Web", channelId: "C2" })!;

describe("locus reviewers", () => {
  it("export asks the control plane to export and mark, and writes the file", async () => {
    const dir = await tempDir();
    const out = join(dir, "reviewers.json");
    const file = {
      kind: "locus.slack-reviewers",
      version: 1,
      exportedAt: "",
      reviewers: [api],
      providers: [],
      secrets: ["LOCUS_SLACK_USER_TOKEN", "LOCUS_API_KEY_ANTHROPIC"],
    };
    const mock = await listen({
      "GET /api/config": () => config([api, web]),
      "POST /api/slack/reviewers/export": () => file,
    });
    const result = await runCli([
      "reviewers",
      "export",
      "API",
      "--out",
      out,
      "--to",
      "review-vm",
      "--api",
      mock.url,
    ]);
    expect(result.code).toBe(0);
    expect(JSON.parse(await readFile(out, "utf8"))).toEqual(file);
    expect(mock.hits.find((hit) => hit.key === "POST /api/slack/reviewers/export")?.body).toEqual({
      ids: ["r1"],
      host: "review-vm",
      keepRunning: false,
    });
    expect(result.stdout).toContain("Wrote 1 reviewer to");
    expect(result.stdout).toContain("Stopped them here (marked as running on review-vm)");
    expect(result.stdout).toContain("  LOCUS_API_KEY_ANTHROPIC");
  });

  it("export --keep-running prints the file on stdout and notes on stderr", async () => {
    const mock = await listen({
      "GET /api/config": () => config([api]),
      "POST /api/slack/reviewers/export": (body) => ({
        kind: "locus.slack-reviewers",
        version: 1,
        exportedAt: "",
        reviewers: [api],
        providers: [],
        secrets: [],
        echo: body,
      }),
    });
    const result = await runCli(["reviewers", "export", "--keep-running", "--api", mock.url]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).echo).toMatchObject({ ids: ["r1"], keepRunning: true });
    expect(result.stderr).toContain("They still run here");
  });

  it("export rejects an unknown reviewer before calling export", async () => {
    const mock = await listen({ "GET /api/config": () => config([api]) });
    const result = await runCli(["reviewers", "export", "nope", "--api", mock.url]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("No reviewer named nope");
    expect(mock.hits.map((hit) => hit.key)).toEqual(["GET /api/config"]);
  });

  it("import posts the file and prints what changed", async () => {
    const dir = await tempDir();
    const path = join(dir, "in.json");
    const file = {
      kind: "locus.slack-reviewers",
      version: 1,
      exportedAt: "",
      reviewers: [api],
      providers: [],
      secrets: [],
    };
    await writeFile(path, JSON.stringify(file));
    const mock = await listen({
      "POST /api/slack/reviewers/import": () => ({
        added: ["Docs"],
        replaced: ["API"],
        notes: ["Provider X isn't set up here."],
      }),
    });
    const result = await runCli(["reviewers", "import", path, "--api", mock.url]);
    expect(result.code).toBe(0);
    expect(mock.hits[0]?.body).toEqual(file);
    expect(result.stdout).toContain("Added: Docs");
    expect(result.stdout).toContain("Replaced: API");
    expect(result.stdout).toContain("Provider X isn't set up here.");
  });

  it("import refuses a file that isn't an export", async () => {
    const dir = await tempDir();
    const path = join(dir, "bad.json");
    await writeFile(path, JSON.stringify({ hello: 1 }));
    const result = await runCli(["reviewers", "import", path, "--api", "http://127.0.0.1:9"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Not a reviewers export file");
  });

  it("list shows where each reviewer runs", async () => {
    const moved = { ...api, enabled: false, hostedElsewhere: { host: "review-vm", at: "" } };
    const mock = await listen({ "GET /api/config": () => config([moved, web]) });
    const result = await runCli(["reviewers", "list", "--api", mock.url]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("no (on review-vm)");
    expect(result.stdout).toMatch(/r2\s+Web\s+C2\s+yes/);
  });

  it("health prints problems and exits 1 on a failing check", async () => {
    const mock = await listen({
      "GET /api/config": () => config([api]),
      "GET /api/slack/reviewers/r1/health": () => ({
        reviewerId: "r1",
        at: "",
        status: "fail",
        checks: [
          { id: "slack-signed-in", status: "ok", title: "Slack signed in", detail: "ok" },
          {
            id: "forge-account",
            status: "fail",
            title: "Git account",
            detail: "No token.",
            fix: "Set LOCUS_FORGE_TOKEN_GITHUB.",
          },
        ],
      }),
    });
    const result = await runCli(["reviewers", "health", "--api", mock.url]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("API: fail");
    expect(result.stdout).toContain("fail Git account: No token.");
    expect(result.stdout).not.toContain("Slack signed in");
  });
});
