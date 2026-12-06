import { randomBytes } from "node:crypto";
import { readFile, readdir, rm, stat, writeFile, chmod } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { moveIntoPlace } from "./atomic.js";
import {
  bumpMasterKeyEpoch,
  decryptVault,
  encryptVault,
  loadOrCreateMasterKey,
  readVaultFile,
} from "./vault.js";

/**
 * Master-key rotation: re-encrypt every file sealed with the vault key under a fresh random key.
 *
 * 1. Stage: decrypt each sealed file with the current key and write `<file>.rotate-new` under the
 *    new key, plus `master.key.rotate-new` holding the new key. A crash here leaves the old key
 *    and old files in place; the staged copies are swept on the next start.
 * 2. Commit marker: `vault-rotate.commit` lists the staged files. From here a crash is finished
 *    forward on the next start ({@link recoverMasterKeyRotation}).
 * 3. Commit: move each staged file over the original and install the key, then drop the marker.
 *
 * Key install depends on where the key came from:
 * - `file`: `master.key` is replaced.
 * - `safeStorage` (the desktop app passes the unwrapped key as LOCUS_MASTER_KEY with
 *   LOCUS_MASTER_KEY_SOURCE=safeStorage): the new key goes to `master.key.next`, and this process
 *   switches to it at once. The desktop app wraps `master.key.next` into `master.key.safe` the
 *   next time it starts the control plane.
 * - `env` (an operator-set LOCUS_MASTER_KEY): not rotatable here; the operator changes it.
 */

export type MasterKeySource = "file" | "safeStorage" | "env";

export type RotateResult = {
  source: Exclude<MasterKeySource, "env">;
  files: number;
};

const MARKER = "vault-rotate.commit";
const STAGED = ".rotate-new";
const KEY_FILE = "master.key";
const NEXT_KEY_FILE = "master.key.next";
const VAULT_FILE = "secrets.enc";
const SEALED_DIRS = ["slack"];
const SEALED_PREFIX = "locus1.";

type Marker = { source: Exclude<MasterKeySource, "env">; files: string[] };

export function masterKeySource(env: NodeJS.ProcessEnv = process.env): MasterKeySource {
  if (!env.LOCUS_MASTER_KEY?.trim()) return "file";
  return env.LOCUS_MASTER_KEY_SOURCE?.trim() === "safeStorage" ? "safeStorage" : "env";
}

export async function rotateMasterKey(dataDir: string): Promise<RotateResult> {
  const root = resolve(dataDir);
  await recoverMasterKeyRotation(root);
  const source = masterKeySource();
  if (source === "env") {
    throw new Error(
      "LOCUS_MASTER_KEY is set in the control plane's environment, so Locus cannot replace it. Re-encrypt by changing that variable yourself: stop Locus, run it once with the old key, export your secrets, then start it with a new key.",
    );
  }
  const oldKey = await loadOrCreateMasterKey(root);
  // Fail closed before touching anything: the vault must open with the current key.
  await readVaultFile(root, oldKey);
  const material = randomBytes(32).toString("hex");
  const newKey = Buffer.from(material, "hex");
  const files = await sealedFiles(root);
  const staged: string[] = [];
  try {
    for (const file of files) {
      const raw = (await readFile(file, "utf8")).trim();
      let plain: string;
      try {
        plain = decryptVault(raw, oldKey);
      } catch (err) {
        // The vault itself must decrypt; a cache file that does not is dropped.
        if (file === join(root, VAULT_FILE)) throw err;
        await rm(file, { force: true });
        continue;
      }
      await writeSecret(`${file}${STAGED}`, encryptVault(plain, newKey));
      staged.push(file);
    }
    await writeSecret(join(root, `${KEY_FILE}${STAGED}`), `${material}\n`);
  } catch (err) {
    await sweepStaged(root);
    throw err;
  }
  const marker: Marker = {
    source,
    files: staged.map((file) => relative(root, file)),
  };
  await writeSecret(join(root, `${MARKER}.tmp`), JSON.stringify(marker));
  await moveIntoPlace(join(root, `${MARKER}.tmp`), join(root, MARKER));
  await commit(root, marker);
  return { source, files: staged.length };
}

/** Call at startup, before the key is used: finish a committed rotation or sweep a staged one. */
export async function recoverMasterKeyRotation(dataDir: string): Promise<void> {
  const root = resolve(dataDir);
  const marker = await readMarker(root);
  if (marker) {
    await commit(root, marker);
    return;
  }
  await sweepStaged(root);
}

async function commit(root: string, marker: Marker): Promise<void> {
  for (const rel of marker.files) {
    const file = resolve(root, rel);
    if (file !== root && !file.startsWith(`${root}${sep}`)) continue;
    if (await exists(`${file}${STAGED}`)) await moveIntoPlace(`${file}${STAGED}`, file);
  }
  const stagedKey = join(root, `${KEY_FILE}${STAGED}`);
  if (await exists(stagedKey)) {
    const target = marker.source === "file" ? KEY_FILE : NEXT_KEY_FILE;
    await moveIntoPlace(stagedKey, join(root, target));
    await chmod(join(root, target), 0o600).catch(() => undefined);
  }
  if (marker.source === "safeStorage") {
    const next = (await readFile(join(root, NEXT_KEY_FILE), "utf8").catch(() => "")).trim();
    if (next) process.env.LOCUS_MASTER_KEY = next;
  }
  await rm(join(root, MARKER), { force: true });
  bumpMasterKeyEpoch();
}

async function readMarker(root: string): Promise<Marker | undefined> {
  try {
    const parsed = JSON.parse(await readFile(join(root, MARKER), "utf8")) as Partial<Marker>;
    if (
      (parsed.source === "file" || parsed.source === "safeStorage") &&
      Array.isArray(parsed.files) &&
      parsed.files.every((row) => typeof row === "string")
    ) {
      return { source: parsed.source, files: parsed.files };
    }
  } catch {
    /* no marker, or a torn write that never committed */
  }
  return undefined;
}

/** Files sealed with the vault key: secrets.enc plus encrypted caches. */
async function sealedFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  if (await exists(join(root, VAULT_FILE))) out.push(join(root, VAULT_FILE));
  for (const dir of SEALED_DIRS) {
    for (const file of await walk(join(root, dir))) {
      if (file.endsWith(STAGED)) continue;
      const head = await readFile(file, "utf8")
        .then((text) => text.trimStart().slice(0, SEALED_PREFIX.length))
        .catch(() => "");
      if (head === SEALED_PREFIX) out.push(file);
    }
  }
  return out;
}

async function sweepStaged(root: string): Promise<void> {
  await rm(join(root, `${MARKER}.tmp`), { force: true });
  await rm(join(root, `${KEY_FILE}${STAGED}`), { force: true });
  await rm(join(root, `${VAULT_FILE}${STAGED}`), { force: true });
  for (const dir of SEALED_DIRS) {
    for (const file of await walk(join(root, dir))) {
      if (file.endsWith(STAGED)) await rm(file, { force: true });
    }
  }
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function writeSecret(path: string, contents: string): Promise<void> {
  await writeFile(path, contents, { encoding: "utf8", mode: 0o600 });
  await chmod(path, 0o600).catch(() => undefined);
}
