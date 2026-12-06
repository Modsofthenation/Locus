import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SlackCache } from "../slack/slackCache.js";
import { JsonStore } from "./store.js";
import {
  decryptVault,
  encryptVault,
  loadOrCreateMasterKey,
  readVaultFile,
  emptySecrets,
  writeVaultFile,
} from "./vault.js";
import { masterKeySource, recoverMasterKeyRotation, rotateMasterKey } from "./vaultRotate.js";

const saved = {
  key: process.env.LOCUS_MASTER_KEY,
  source: process.env.LOCUS_MASTER_KEY_SOURCE,
};

function restoreEnv() {
  if (saved.key === undefined) delete process.env.LOCUS_MASTER_KEY;
  else process.env.LOCUS_MASTER_KEY = saved.key;
  if (saved.source === undefined) delete process.env.LOCUS_MASTER_KEY_SOURCE;
  else process.env.LOCUS_MASTER_KEY_SOURCE = saved.source;
}

describe("master key rotation", () => {
  beforeEach(() => {
    delete process.env.LOCUS_MASTER_KEY;
    delete process.env.LOCUS_MASTER_KEY_SOURCE;
  });
  afterEach(restoreEnv);

  it("re-encrypts the vault and Slack cache under a new master.key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-rotate-file-"));
    const store = new JsonStore(dir);
    await store.init();
    const config = await store.loadConfig();
    config.providers[0] = { ...config.providers[0]!, apiKey: "sk-keep-me", enabled: true };
    await store.saveConfig(config);
    const cache = new SlackCache(dir);
    await cache.saveConversations("T1", []);
    const oldMaterial = (await readFile(join(dir, "master.key"), "utf8")).trim();
    const oldKey = Buffer.from(oldMaterial, "hex");
    const oldVault = await readFile(join(dir, "secrets.enc"), "utf8");

    const result = await store.rotateMasterKey();

    expect(result).toEqual({ source: "file", files: 2 });
    const newMaterial = (await readFile(join(dir, "master.key"), "utf8")).trim();
    expect(newMaterial).toMatch(/^[0-9a-f]{64}$/);
    expect(newMaterial).not.toBe(oldMaterial);
    expect(() => decryptVault(oldVault, Buffer.from(newMaterial, "hex"))).toThrow();
    const vault = await readFile(join(dir, "secrets.enc"), "utf8");
    expect(() => decryptVault(vault, oldKey)).toThrow();
    expect((await store.loadConfig()).providers[0]?.apiKey).toBe("sk-keep-me");
    const slackFile = await readFile(join(dir, "slack", "T1", "conversations.json"), "utf8");
    expect(() => decryptVault(slackFile, oldKey)).toThrow();
    expect((await cache.loadConversations("T1")).rows).toEqual([]);
    expect(existsSync(join(dir, "vault-rotate.commit"))).toBe(false);
    expect(existsSync(join(dir, "master.key.rotate-new"))).toBe(false);
  });

  it("hands a safeStorage key back through master.key.next and switches this process", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-rotate-safe-"));
    const oldMaterial = "aa".repeat(32);
    process.env.LOCUS_MASTER_KEY = oldMaterial;
    process.env.LOCUS_MASTER_KEY_SOURCE = "safeStorage";
    const secrets = { ...emptySecrets(), providerKeys: { p: "sk-safe" } };
    await writeVaultFile(dir, Buffer.from(oldMaterial, "hex"), secrets);

    const result = await rotateMasterKey(dir);

    expect(result.source).toBe("safeStorage");
    const next = (await readFile(join(dir, "master.key.next"), "utf8")).trim();
    expect(next).not.toBe(oldMaterial);
    expect(process.env.LOCUS_MASTER_KEY).toBe(next);
    expect(existsSync(join(dir, "master.key"))).toBe(false);
    const vault = await readVaultFile(dir, await loadOrCreateMasterKey(dir));
    expect(vault?.providerKeys.p).toBe("sk-safe");
  });

  it("refuses an operator-set LOCUS_MASTER_KEY and leaves the vault alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-rotate-env-"));
    process.env.LOCUS_MASTER_KEY = "bb".repeat(32);
    expect(masterKeySource()).toBe("env");
    await writeVaultFile(dir, Buffer.from("bb".repeat(32), "hex"), emptySecrets());
    const before = await readFile(join(dir, "secrets.enc"), "utf8");
    await expect(rotateMasterKey(dir)).rejects.toThrow(/LOCUS_MASTER_KEY is set/);
    expect(await readFile(join(dir, "secrets.enc"), "utf8")).toBe(before);
  });

  it("fails closed when the vault does not open with the current key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-rotate-bad-"));
    await loadOrCreateMasterKey(dir);
    await writeFile(join(dir, "secrets.enc"), encryptVault("{}", Buffer.alloc(32, 7)));
    const before = await readFile(join(dir, "master.key"), "utf8");
    await expect(rotateMasterKey(dir)).rejects.toThrow();
    expect(await readFile(join(dir, "master.key"), "utf8")).toBe(before);
    expect(existsSync(join(dir, "secrets.enc.rotate-new"))).toBe(false);
  });

  it("finishes a rotation interrupted after the commit marker", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-rotate-crash-"));
    const oldKey = await loadOrCreateMasterKey(dir);
    await writeVaultFile(dir, oldKey, { ...emptySecrets(), providerKeys: { p: "sk-crash" } });
    const newMaterial = "cc".repeat(32);
    const newKey = Buffer.from(newMaterial, "hex");
    const plain = decryptVault(await readFile(join(dir, "secrets.enc"), "utf8"), oldKey);
    await writeFile(join(dir, "secrets.enc.rotate-new"), encryptVault(plain, newKey));
    await writeFile(join(dir, "master.key.rotate-new"), `${newMaterial}\n`);
    await writeFile(
      join(dir, "vault-rotate.commit"),
      JSON.stringify({ source: "file", files: ["secrets.enc"] }),
    );

    await recoverMasterKeyRotation(dir);

    expect((await readFile(join(dir, "master.key"), "utf8")).trim()).toBe(newMaterial);
    expect((await readVaultFile(dir, newKey))?.providerKeys.p).toBe("sk-crash");
    expect(existsSync(join(dir, "vault-rotate.commit"))).toBe(false);
  });

  it("sweeps staged files when the crash came before the commit marker", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-rotate-sweep-"));
    const oldKey = await loadOrCreateMasterKey(dir);
    await writeVaultFile(dir, oldKey, emptySecrets());
    await mkdir(join(dir, "slack", "T1"), { recursive: true });
    await writeFile(join(dir, "slack", "T1", "emoji.json.rotate-new"), "x");
    await writeFile(join(dir, "secrets.enc.rotate-new"), "x");
    await writeFile(join(dir, "master.key.rotate-new"), "dd".repeat(32));

    await recoverMasterKeyRotation(dir);

    expect(existsSync(join(dir, "secrets.enc.rotate-new"))).toBe(false);
    expect(existsSync(join(dir, "master.key.rotate-new"))).toBe(false);
    expect(existsSync(join(dir, "slack", "T1", "emoji.json.rotate-new"))).toBe(false);
    expect(await readVaultFile(dir, oldKey)).toBeDefined();
  });
});
