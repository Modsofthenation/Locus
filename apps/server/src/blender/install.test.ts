import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  blenderCandidates,
  blenderExecutable,
  blenderStatus,
  listBlenderFiles,
} from "./install.js";

const dirs: string[] = [];
async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "locus-blender-install-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("Finding Blender", () => {
  it("looks in the macOS app bundle", async () => {
    const home = await folder();
    const found = await blenderCandidates({ platform: "darwin", env: { PATH: "/usr/bin" }, home });
    expect(found[0]).toBe(join("/usr/bin", "blender"));
    expect(found).toContain(join("/Applications", "Blender.app", "Contents", "MacOS", "Blender"));
  });
  it("prefers the newest Windows install", async () => {
    const base = await folder();
    for (const name of ["Blender 4.2", "Blender 5.10", "Blender 5.2"])
      await mkdir(join(base, "Blender Foundation", name), { recursive: true });
    const found = await blenderCandidates({
      platform: "win32",
      env: { PATH: "", ProgramFiles: base },
      home: base,
    });
    expect(found[0]).toBe(join(base, "Blender Foundation", "Blender 5.10", "blender.exe"));
  });
  it("treats LOCUS_BLENDER_PATH as the only choice", async () => {
    const home = await folder();
    const host = { platform: "linux" as const, env: { LOCUS_BLENDER_PATH: "/nope/blender" }, home };
    expect(await blenderCandidates(host)).toEqual(["/nope/blender"]);
    await expect(blenderExecutable(host)).rejects.toThrow("Blender was not found");
    expect(await blenderStatus(host)).toMatchObject({ installed: false });
  });
  it.skipIf(process.platform === "win32")("finds an unpacked Linux build", async () => {
    const home = await folder();
    const dir = join(home, "blender-5.2-linux-x64");
    await mkdir(dir);
    await writeFile(join(dir, "blender"), "#!/bin/sh\necho 'Blender 5.2.1 LTS'\n", { mode: 0o755 });
    const found = await blenderCandidates({ platform: "linux", env: { PATH: "" }, home });
    expect(found).toContain(join(dir, "blender"));
    expect(
      await blenderStatus({
        platform: "linux",
        env: { LOCUS_BLENDER_PATH: join(dir, "blender") },
        home,
      }),
    ).toMatchObject({ installed: true, version: "5.2.1" });
  });
  it("lists project files and skips generated folders", async () => {
    const root = await folder();
    for (const dir of ["art", ".locus-blender/runs", "node_modules/x"])
      await mkdir(join(root, dir), { recursive: true });
    await writeFile(join(root, "art", "b.blend"), "");
    await writeFile(join(root, "a.blend"), "");
    await writeFile(join(root, "a.blend1"), "");
    await writeFile(join(root, "edit.py"), "");
    await writeFile(join(root, ".locus-blender", "runs", "bridge.py"), "");
    await writeFile(join(root, "node_modules", "x", "y.py"), "");
    expect(await listBlenderFiles(root)).toEqual({
      blend: ["a.blend", "art/b.blend"],
      scripts: ["edit.py"],
    });
  });
});
