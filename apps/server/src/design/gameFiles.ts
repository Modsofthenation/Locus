import type { Dirent } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, posix } from "node:path";
import { ensureParentInside } from "@locus/guest-agent";
import { isWorkspaceRawBytesPath } from "@locus/shared";
import type { StudioZipWorkspace } from "./studioZip.js";

/** Everything the browser needs to run one version of a game, by relative path. */
export type GameBundle = Record<string, Buffer>;

export const MAX_GAME_BUNDLE_BYTES = 64 * 1024 * 1024;
const MAX_GAME_BUNDLE_FILES = 2000;
/** Folders to look in. A Host game can sit in a large checkout. */
const MAX_GAME_FOLDERS = 2000;

const SHIPPED = new Set(
  (
    ".html .htm .js .mjs .css .json .webmanifest .map .txt .csv .xml .wasm " +
    ".png .jpg .jpeg .webp .gif .avif .svg .ico .ktx2 .hdr .exr " +
    ".mp3 .ogg .wav .m4a .aac .flac .webm .mp4 " +
    ".glb .gltf .bin .stl .obj .mtl .fbx " +
    ".woff .woff2 .ttf .otf .fnt .atlas .tmx .tsx .tmj .glsl .vert .frag .wgsl"
  ).split(" "),
);
const TOOLING =
  /^(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|(?:vite|eslint|webpack|rollup|playwright|vitest)\.config\.\w+)$/i;

/**
 * Whether a workspace file belongs to the game. Dot paths never do: they hold Locus notes,
 * `.env` files and git data. Neither do build tooling and node_modules.
 */
export function isShippedGameFile(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.some((part) => !part || part.startsWith(".") || part === "node_modules")) return false;
  return SHIPPED.has(extname(rel).toLowerCase()) && !TOOLING.test(rel);
}

const READABLE_TEXT = /\.(?:html?|m?js|css|json|txt|svg)$/i;

function skipFolder(name: string): boolean {
  return name.startsWith(".") || name === "node_modules";
}

class BundleBuilder {
  readonly files: GameBundle = {};
  private bytes = 0;
  private count = 0;

  /** Check before reading, so an oversized game fails without being loaded. */
  reserve(size: number) {
    this.bytes += size;
    this.count += 1;
    if (this.bytes > MAX_GAME_BUNDLE_BYTES) {
      throw new Error("This game is too large to package. Keep it under 64 MB.");
    }
    if (this.count > MAX_GAME_BUNDLE_FILES) {
      throw new Error(`This game has more than ${MAX_GAME_BUNDLE_FILES} files.`);
    }
  }
}

/** The game's files from a folder on this machine. Symlinks are left out. */
export async function readGameBundle(root: string): Promise<GameBundle> {
  const bundle = new BundleBuilder();
  const folders = [""];
  let visited = 0;
  for (let folder = folders.shift(); folder != null; folder = folders.shift()) {
    visited += 1;
    if (visited > MAX_GAME_FOLDERS) throw new Error("This workspace has too many folders.");
    const entries: Dirent[] = await readdir(join(root, folder), { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = posix.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!skipFolder(entry.name)) folders.push(rel);
      } else if (entry.isFile() && isShippedGameFile(rel)) {
        const path = join(root, rel);
        bundle.reserve((await stat(path)).size);
        bundle.files[rel] = await readFile(path);
      }
    }
  }
  return bundle.files;
}

/** The same, from a worker's workspace over its file API. */
export async function readRemoteGameBundle(
  workspace: StudioZipWorkspace,
  sessionId: string,
): Promise<GameBundle> {
  const bundle = new BundleBuilder();
  const listed = await workspace.listWorkspace(sessionId, "", "");
  for (const entry of listed.entries) {
    const rel = entry.path.replace(/^\.\//, "");
    if (entry.type === "dir" || !isShippedGameFile(rel)) continue;
    const body = await readRemoteFile(workspace, sessionId, rel);
    if (!body) {
      // The worker API never serves some types. Anything else missing would break the copy.
      if (!READABLE_TEXT.test(rel) && !isWorkspaceRawBytesPath(rel)) continue;
      throw new Error(`Could not read ${rel} from the worker`);
    }
    bundle.reserve(body.length);
    bundle.files[rel] = body;
  }
  return bundle.files;
}

async function readRemoteFile(
  workspace: StudioZipWorkspace,
  sessionId: string,
  rel: string,
): Promise<Buffer | undefined> {
  const text = await workspace.readWorkspace(sessionId, rel).catch(() => undefined);
  if (text?.content != null) return Buffer.from(text.content, "utf8");
  const raw = await workspace.readWorkspaceRaw(sessionId, rel).catch(() => undefined);
  return raw?.bytes ?? undefined;
}

/** Write a bundle into a folder, over what is there. Files outside the bundle stay. */
export async function writeGameBundle(root: string, bundle: GameBundle): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const [rel, body] of Object.entries(bundle)) {
    if (!isShippedGameFile(rel)) continue;
    const parent = await ensureParentInside(root, rel);
    if (!parent) throw new Error(`Invalid path: ${rel}`);
    const target = join(parent, basename(rel));
    // Writing to a link would follow it out of the folder.
    const existing = await lstat(target).catch(() => undefined);
    if (existing && !existing.isFile()) throw new Error(`Invalid path: ${rel}`);
    await writeFile(target, body);
  }
}

/** Paths that differ between two versions, including files only one of them has. */
export function changedBundleFiles(before: GameBundle, after: GameBundle): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((rel) => {
      const a = before[rel];
      const b = after[rel];
      return !a || !b || !a.equals(b);
    })
    .sort();
}

/** Remove game files from a folder. A link is removed, never what it points to. */
export async function removeGameFiles(root: string, rels: string[]): Promise<void> {
  for (const rel of rels) {
    if (!isShippedGameFile(rel)) continue;
    const parent = await ensureParentInside(root, rel);
    if (!parent) throw new Error(`Invalid path: ${rel}`);
    await rm(join(parent, basename(rel)), { force: true });
  }
}

/** Changes when any file in the game does. */
export function gameBundleDigest(bundle: GameBundle): string {
  const hash = createHash("sha256");
  for (const rel of Object.keys(bundle).sort()) {
    hash.update(`${rel}\0${bundle[rel]!.length}\0`).update(bundle[rel]!);
  }
  return hash.digest("hex").slice(0, 16);
}
