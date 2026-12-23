import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

export const BLENDER_MISSING =
  "Blender was not found. Install it from blender.org, or set LOCUS_BLENDER_PATH to the Blender executable and restart Locus.";

type Host = {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
};
const thisHost = (): Host => ({ platform: process.platform, env: process.env, home: homedir() });

/** Newest version first: "Blender 5.10" sorts above "Blender 5.2". */
async function versionedFolders(parent: string, name: RegExp): Promise<string[]> {
  const rows = await readdir(parent).catch(() => []);
  return rows
    .filter((row) => name.test(row))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map((row) => join(parent, row));
}

/** Everywhere Blender's own installers and the common stores put it, best match first. */
export async function blenderCandidates(host: Host = thisHost()): Promise<string[]> {
  const { platform, env, home } = host;
  const binary = platform === "win32" ? "blender.exe" : "blender";
  const onPath = (name: string) =>
    (env.PATH ?? "")
      .split(platform === "win32" ? ";" : ":")
      .filter(Boolean)
      .map((dir) => join(dir, name));
  const configured = env.LOCUS_BLENDER_PATH?.trim();
  // An explicit choice never falls back to a different install.
  if (configured) return isAbsolute(configured) ? [configured] : onPath(configured);
  const found = onPath(binary);
  if (platform === "darwin") {
    for (const apps of ["/Applications", join(home, "Applications")]) {
      const bundles = [
        join(apps, "Blender.app"),
        ...(await versionedFolders(apps, /^Blender.+\.app$/i)),
      ];
      found.push(...bundles.map((dir) => join(dir, "Contents", "MacOS", "Blender")));
    }
  } else if (platform === "win32") {
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"]]) {
      if (!base) continue;
      const parent = join(base, "Blender Foundation");
      found.push(
        ...(await versionedFolders(parent, /^Blender/i)).map((dir) => join(dir, binary)),
        join(base, "Steam", "steamapps", "common", "Blender", binary),
      );
    }
  } else {
    found.push("/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender");
    for (const parent of ["/opt", home, join(home, "Applications")]) {
      found.push(
        ...(await versionedFolders(parent, /^blender/i)).map((dir) => join(dir, "blender")),
      );
    }
    found.push(join(home, ".steam/steam/steamapps/common/Blender/blender"));
  }
  return [...new Set(found)];
}

export async function blenderExecutable(host: Host = thisHost()): Promise<string> {
  for (const candidate of await blenderCandidates(host)) {
    // Keep the path as found: a snap launcher is a symlink that depends on its own name.
    const ok = await stat(candidate)
      .then((info) => info.isFile())
      .catch(() => false);
    if (!ok) continue;
    const runnable = await access(candidate, constants.X_OK)
      .then(() => true)
      .catch(() => false);
    if (runnable) return candidate;
  }
  throw new Error(BLENDER_MISSING);
}

export type BlenderStatus = {
  installed: boolean;
  path?: string;
  version?: string;
  message?: string;
};
const versions = new Map<string, string>();

export async function blenderStatus(host: Host = thisHost()): Promise<BlenderStatus> {
  let path: string;
  try {
    path = await blenderExecutable(host);
  } catch (error) {
    return { installed: false, message: error instanceof Error ? error.message : String(error) };
  }
  let version = versions.get(path);
  if (!version) {
    const output = await new Promise<string>((resolve) => {
      execFile(path, ["--version"], { timeout: 20_000, windowsHide: true }, (error, stdout) =>
        resolve(error ? "" : String(stdout)),
      );
    });
    version = /Blender\s+(\d+(?:\.\d+)+)/.exec(output)?.[1];
    if (version) versions.set(path, version);
  }
  return version
    ? { installed: true, path, version }
    : { installed: true, path, message: "Blender was found but did not report its version." };
}

const SKIP = new Set(["node_modules", "__pycache__"]);
const MAX_LISTED = 500;
const MAX_VISITED = 5000;

/** Project-relative .blend and .py files, for the panel's pickers. Symlinks are not followed. */
export async function listBlenderFiles(
  root: string,
): Promise<{ blend: string[]; scripts: string[] }> {
  const blend: string[] = [];
  const scripts: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < MAX_VISITED) {
    const { dir, depth } = queue.shift()!;
    const rows = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const row of rows) {
      visited += 1;
      if (row.name.startsWith(".") || SKIP.has(row.name)) continue;
      const full = join(dir, row.name);
      if (row.isDirectory()) {
        if (depth < 6) queue.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!row.isFile()) continue;
      const rel = relative(root, full).split(sep).join("/");
      if (row.name.endsWith(".blend") && blend.length < MAX_LISTED) blend.push(rel);
      else if (row.name.endsWith(".py") && scripts.length < MAX_LISTED) scripts.push(rel);
    }
  }
  return { blend: blend.sort(), scripts: scripts.sort() };
}
