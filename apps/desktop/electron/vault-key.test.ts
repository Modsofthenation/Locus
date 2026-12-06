import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const { wrapMasterKey } = createRequire(import.meta.url)("./vault-key.cjs") as {
  wrapMasterKey: (
    safeStorage: {
      isAsyncEncryptionAvailable?: () => Promise<boolean>;
      encryptStringAsync: (plain: string) => Promise<Buffer>;
      decryptStringAsync: (
        encrypted: Buffer,
      ) => Promise<{ result: string; shouldReEncrypt: boolean }>;
    },
    opts?: { unlinkPlaintext?: boolean },
  ) => Promise<{ LOCUS_MASTER_KEY?: string; LOCUS_MASTER_KEY_SOURCE?: string }>;
};

const fakeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (plain: string) => Buffer.from(plain, "utf8"),
  decryptStringAsync: async (encrypted: Buffer) => ({
    result: Buffer.from(encrypted).toString("utf8"),
    shouldReEncrypt: false,
  }),
};

describe("wrapMasterKey", () => {
  const previousHome = process.env.LOCUS_HOME;
  const previousKey = process.env.LOCUS_MASTER_KEY;

  afterEach(() => {
    if (previousHome === undefined) delete process.env.LOCUS_HOME;
    else process.env.LOCUS_HOME = previousHome;
    if (previousKey === undefined) delete process.env.LOCUS_MASTER_KEY;
    else process.env.LOCUS_MASTER_KEY = previousKey;
  });

  it("keeps plaintext master.key in unpackaged mode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "locus-wrap-dev-"));
    delete process.env.LOCUS_MASTER_KEY;
    process.env.LOCUS_HOME = dir;
    writeFileSync(join(dir, "master.key"), `${"ab".repeat(32)}\n`, { mode: 0o600 });
    const result = await wrapMasterKey(fakeStorage, { unlinkPlaintext: false });
    expect(result.LOCUS_MASTER_KEY).toBe("ab".repeat(32));
    expect(existsSync(join(dir, "master.key"))).toBe(true);
    expect(existsSync(join(dir, "master.key.safe"))).toBe(true);
  });

  it("deletes leftover plaintext master.key after wrapping", async () => {
    const dir = mkdtempSync(join(tmpdir(), "locus-wrap-pkg-"));
    delete process.env.LOCUS_MASTER_KEY;
    process.env.LOCUS_HOME = dir;
    writeFileSync(join(dir, "master.key"), `${"cd".repeat(32)}\n`, { mode: 0o600 });
    const result = await wrapMasterKey(fakeStorage, { unlinkPlaintext: true });
    expect(result.LOCUS_MASTER_KEY).toBe("cd".repeat(32));
    expect(existsSync(join(dir, "master.key"))).toBe(false);
    expect(existsSync(join(dir, "master.key.safe"))).toBe(true);
  });

  it("deletes leftover plaintext when a wrapped key already exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "locus-wrap-left-"));
    delete process.env.LOCUS_MASTER_KEY;
    process.env.LOCUS_HOME = dir;
    writeFileSync(join(dir, "master.key"), `${"ef".repeat(32)}\n`, { mode: 0o600 });
    await wrapMasterKey(fakeStorage, { unlinkPlaintext: false });
    expect(existsSync(join(dir, "master.key"))).toBe(true);
    const result = await wrapMasterKey(fakeStorage, { unlinkPlaintext: true });
    expect(result.LOCUS_MASTER_KEY).toBe("ef".repeat(32));
    expect(existsSync(join(dir, "master.key"))).toBe(false);
  });

  it("adopts a rotated key from master.key.next and rewraps it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "locus-wrap-next-"));
    delete process.env.LOCUS_MASTER_KEY;
    process.env.LOCUS_HOME = dir;
    writeFileSync(join(dir, "master.key"), `${"11".repeat(32)}\n`, { mode: 0o600 });
    await wrapMasterKey(fakeStorage, { unlinkPlaintext: false });
    writeFileSync(join(dir, "master.key.next"), `${"22".repeat(32)}\n`, { mode: 0o600 });
    const result = await wrapMasterKey(fakeStorage, { unlinkPlaintext: false });
    expect(result).toEqual({
      LOCUS_MASTER_KEY: "22".repeat(32),
      LOCUS_MASTER_KEY_SOURCE: "safeStorage",
    });
    expect(existsSync(join(dir, "master.key.next"))).toBe(false);
    expect(readFileSync(join(dir, "master.key.safe"), "utf8")).toBe("22".repeat(32));
    expect(readFileSync(join(dir, "master.key"), "utf8").trim()).toBe("22".repeat(32));
    const again = await wrapMasterKey(fakeStorage, { unlinkPlaintext: false });
    expect(again.LOCUS_MASTER_KEY).toBe("22".repeat(32));
  });
});
