import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockHypervisor } from "@locus/hypervisor";
import { executeBlenderMcp } from "../blender/blenderMcp.js";
import { Hub } from "../core/hub.js";
import { JsonStore } from "../core/store.js";
import { tetrahedronGlb } from "../design/testGlb.js";
import { SessionService } from "./sessions.js";

const cleanup: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function blenderSession(engine?: ConstructorParameters<typeof SessionService>[3]) {
  const dir = await mkdtemp(join(tmpdir(), "locus-blender-approval-"));
  const project = await mkdtemp(join(tmpdir(), "locus-blender-project-"));
  cleanup.push(dir, project);
  const bin = join(dir, "fake-blender");
  await writeFile(
    bin,
    `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const req = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--") + 1], "utf8"));
const report = { ran: req.script ? fs.readFileSync(req.script, "utf8") : undefined };
if (req.action === "export") {
  fs.writeFileSync(path.join(req.output, "asset.glb"), Buffer.from("${tetrahedronGlb().toString("base64")}", "base64"));
  Object.assign(report, { export: "asset.glb", format: "glb" });
}
fs.writeFileSync(path.join(req.output, "report.json"), JSON.stringify(report));
if (req.action !== "export") fs.writeFileSync(path.join(req.output, "preview.png"), "png");
`,
    { mode: 0o755 },
  );
  vi.stubEnv("LOCUS_BLENDER_PATH", bin);
  await writeFile(join(project, "lantern.blend"), "blend");
  await writeFile(join(project, "edit.py"), "print('reviewed')\n");
  const store = new JsonStore(dir);
  await store.init();
  const config = await store.loadConfig();
  config.providers[0]!.apiKey = "sk-test";
  await store.saveConfig(config);
  const sessions = new SessionService(store, new MockHypervisor(dir), new Hub(), engine);
  const created = await sessions.create({
    os: "ubuntu",
    templateId: config.templates[0]!.id,
    runtime: "host",
    hostDir: project,
    playbook: "LOCUS_BLENDER_WORKFLOW",
    providerId: config.providers[0]!.id,
    model: config.providers[0]!.defaultModel,
    startVm: false,
  });
  (sessions as unknown as { cliGitTurns: Map<string, AbortSignal> }).cliGitTurns.set(
    created.id,
    new AbortController().signal,
  );
  const card = async () =>
    (await sessions.get(created.id))?.messages
      .flatMap((message) => message.toolCalls ?? [])
      .find((call) => call.name === "blender_editor");
  return { sessions, id: created.id, project, card };
}

describe.skipIf(process.platform === "win32")("Blender script approval", () => {
  it("runs the reviewed script and returns the result with a render", async () => {
    const { sessions, id, project, card } = await blenderSession();
    const pending = executeBlenderMcp(sessions, id, "blender_editor", {
      action: "script",
      file: "lantern.blend",
      script: "edit.py",
    });
    await vi.waitFor(async () => expect((await card())?.approval).toBe("needed"));
    expect((await card())?.result).toBe("print('reviewed')\n");
    // Swapping the file while the card is up must not change what runs.
    await writeFile(join(project, "edit.py"), "print('swapped')\n");
    await sessions.resolveApproval(id, (await card())!.id, "approved", undefined, true);
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.output).toContain("print('reviewed')");
    expect(result.output).not.toContain("swapped");
    expect(Buffer.from(result.screenshotBase64!, "base64").toString()).toBe("png");
    expect((await card())?.finishedAt).toBeDefined();
    // "Always allow" does not stick for scripts.
    expect((await sessions.get(id))?.autoAllow ?? []).toEqual([]);
  });

  it("passes the operator's note back when denied", async () => {
    const { sessions, id, card } = await blenderSession();
    const pending = executeBlenderMcp(sessions, id, "blender_editor", {
      action: "script",
      file: "lantern.blend",
      script: "edit.py",
    });
    await vi.waitFor(async () => expect((await card())?.approval).toBe("needed"));
    await sessions.resolveApproval(id, (await card())!.id, "denied", "keep the handle");
    expect(await pending).toEqual({ ok: false, output: "Script denied: keep the handle" });
  });

  it("runs only the reviewed script when the built-in agent asks", async () => {
    let round = 0;
    const seen: string[] = [];
    const { sessions, id, project, card } = await blenderSession(async function* (req) {
      round += 1;
      seen.push(JSON.stringify(req.messages));
      if (round === 1) {
        yield {
          type: "tool_call" as const,
          id: "b1",
          name: "blender_editor",
          arguments: { action: "script", file: "lantern.blend", script: "edit.py" },
        };
        return;
      }
      yield { type: "text" as const, text: "Done." };
    });
    await sessions.sendChat(id, "Make the handle thicker");
    await vi.waitFor(async () => expect((await card())?.approval).toBe("needed"), 15_000);
    expect((await card())?.result).toBe("print('reviewed')\n");
    await writeFile(join(project, "edit.py"), "print('swapped')\n");
    await sessions.resolveApproval(id, (await card())!.id, "approved", undefined, true);
    await vi.waitFor(() => expect(round).toBeGreaterThan(1), 15_000);
    expect(seen[1]).toContain("reviewed");
    expect(seen[1]).not.toContain("swapped");
    await vi.waitFor(async () => expect((await sessions.get(id))?.status).toBe("idle"), 15_000);
    expect((await sessions.get(id))?.autoAllow ?? []).toEqual([]);
  }, 40_000);

  it("publishes a GLB export as a linkable pack", async () => {
    const { sessions, id, project } = await blenderSession();
    await executeBlenderMcp(sessions, id, "blender_editor", {
      action: "export",
      file: "lantern.blend",
      format: "glb",
    });
    const result = await executeBlenderMcp(sessions, id, "blender_result", { waitMs: 20_000 });
    expect(result.output).toContain("@asset:lantern");
    expect((await sessions.get(id))?.assetPack).toMatchObject({
      slug: "lantern",
      kind: "mesh",
      source: "blender",
      files: ["model.glb"],
    });
    const packed = join(project, ".locus-blender", "packs", id, "model.glb");
    expect(await readFile(packed)).toEqual(tetrahedronGlb());
  });
});
