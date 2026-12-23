import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assetPolyBudgetFaces,
  assetTextureSize,
  type AssetBuild,
  type GameVendorLib,
} from "@locus/shared";

/**
 * Browser files Locus copies into a session's `vendor/` folder. The studio helpers live in
 * `./vendor`; Three.js comes from node_modules. The desktop bundle carries both beside
 * index.mjs in `studio-vendor/` (see bundle-server.mjs).
 */
const here = dirname(fileURLToPath(import.meta.url));
const packaged = join(here, "studio-vendor");

/** Three r163 split its core out of three.module.js, so the two always travel together. */
export const THREE_BUILD = ["three.module.js", "three.core.js"];
export const THREE_ADDONS = [
  "controls/OrbitControls.js",
  "environments/RoomEnvironment.js",
  "exporters/GLTFExporter.js",
  "exporters/STLExporter.js",
  "loaders/GLTFLoader.js",
  "utils/BufferGeometryUtils.js",
  "utils/SkeletonUtils.js",
];
const HELPERS = ["studio3d.js", "reconstruct.js"];
export const ASSET_BUILD_FILE = "vendor/asset-build.js";

function threePath(kind: "build" | "jsm", file: string): string {
  if (existsSync(packaged)) return join(packaged, "three", kind, file);
  const root = join(dirname(createRequire(import.meta.url).resolve("three")), "..");
  return join(root, kind === "build" ? "build" : "examples/jsm", file);
}

/** Drop doc comments (half of three.core.js) so every file stays under the 1.5 MB workspace limit. */
function withoutDocs(source: string): string {
  return source.replace(/^[ \t]*\/\*\*(?:(?!\*\/)[\s\S])*\*\/[ \t]*\n/gm, (comment) =>
    comment.includes("@license") ? comment : "",
  );
}

/** Addons import the bare name "three", which a page without an import map cannot resolve. */
function relativeThree(source: string): string {
  return source.replace(/(from\s*|import\s*)(['"])three\2/g, "$1$2../../three.module.js$2");
}

export async function readThreeVendor(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const file of THREE_BUILD) {
    files[`vendor/${file}`] = withoutDocs(await readFile(threePath("build", file), "utf8"));
  }
  for (const file of THREE_ADDONS) {
    const source = await readFile(threePath("jsm", file), "utf8");
    files[`vendor/jsm/${file}`] = relativeThree(withoutDocs(source));
  }
  return files;
}

export async function readStudioHelpers(): Promise<Record<string, string>> {
  const dir = existsSync(packaged) ? packaged : join(here, "vendor");
  const files: Record<string, string> = {};
  for (const file of HELPERS) files[`vendor/${file}`] = await readFile(join(dir, file), "utf8");
  return files;
}

/** Files a Games kit needs for its library, or none when the library is not installed. */
export async function readGameVendorFiles(lib: GameVendorLib): Promise<Record<string, string>> {
  if (lib === "three") return readThreeVendor();
  const require = createRequire(import.meta.url);
  for (const file of ["phaser/dist/phaser.esm.js", "phaser/dist/phaser.esm.min.js"]) {
    try {
      return { "vendor/phaser.esm.js": await readFile(require.resolve(file), "utf8") };
    } catch {
      /* try next */
    }
  }
  return {};
}

export type AssetViews = { side: boolean; back: boolean };

/** Build settings as code, so they apply to the mesh even when the agent forgets to pass them. */
export function assetBuildModule(build: AssetBuild, views: AssetViews): string {
  const settings = {
    ...build,
    faces: assetPolyBudgetFaces(build.polyBudget),
    textureSize: assetTextureSize(build.resolution),
  };
  const photos = {
    front: "./source.png",
    side: views.side ? "./source-side.png" : null,
    back: views.back ? "./source-back.png" : null,
  };
  return [
    "// Written by Locus from the operator's Build settings and attached photos. Do not edit:",
    "// it is replaced whenever they change. reconstruct.js and studio3d.js read it.",
    `export const BUILD = ${JSON.stringify(settings, null, 2)};`,
    `export const VIEWS = ${JSON.stringify(photos)};`,
    "",
  ].join("\n");
}
