import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hexToBytes } from "@noble/ciphers/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import {
  buildTwoFactorValues,
  copyLegacyTwoFactor,
  copyLegacyTwoFactorMigration,
  getUnreadableReason,
} from "./migration";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
const AUTH_SECRET = "better-auth-secret-for-the-unit-test";
const KEYS = { encryptionKey: ENCRYPTION_KEY, betterAuthSecret: AUTH_SECRET };
// The RFC 6238 test secret, "12345678901234567890": 20 bytes, all <= 0x7F, as otplib produced them.
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const encryptGcm = (text: string, key = ENCRYPTION_KEY): string => {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  const data = cipher.update(text, "utf8", "hex") + cipher.final("hex");
  return `${iv.toString("hex")}:${data}:${cipher.getAuthTag().toString("hex")}`;
};
const decryptBetterAuth = (hex: string): string => {
  const bytes = hexToBytes(hex);
  const cipher = xchacha20poly1305(sha256(new TextEncoder().encode(AUTH_SECRET)), bytes.subarray(0, 24));
  return new TextDecoder().decode(cipher.decrypt(bytes.subarray(24)));
};

const reasonOf = (fn: () => unknown): string | null => {
  try {
    fn();
  } catch (error) {
    return getUnreadableReason(error);
  }
  return "no error";
};

describe("buildTwoFactorValues", () => {
  test("re-encodes the secret as latin1 and hyphenates the unused backup codes", () => {
    const values = buildTwoFactorValues(
      {
        twoFactorSecret: encryptGcm(SECRET),
        backupCodes: encryptGcm(JSON.stringify([null, "a1b2c3d4e5", null, "0f1e2d3c4b"])),
      },
      KEYS
    );
    expect(decryptBetterAuth(values.secret)).toBe("12345678901234567890");
    expect(JSON.parse(decryptBetterAuth(values.backupCodes))).toEqual(["a1b2c-3d4e5", "0f1e2-d3c4b"]);
  });

  test("a null backup-code column becomes an empty list", () => {
    const values = buildTwoFactorValues({ twoFactorSecret: encryptGcm(SECRET), backupCodes: null }, KEYS);
    expect(JSON.parse(decryptBetterAuth(values.backupCodes))).toEqual([]);
  });

  test("an undecryptable secret or backup-code list is unreadable", () => {
    const wrongKey = { ...KEYS, encryptionKey: "f".repeat(64) };
    expect(
      reasonOf(() =>
        buildTwoFactorValues({ twoFactorSecret: encryptGcm(SECRET), backupCodes: null }, wrongKey)
      )
    ).toBe("decrypt");
    expect(
      reasonOf(() =>
        buildTwoFactorValues({ twoFactorSecret: encryptGcm(SECRET), backupCodes: "00:zz" }, KEYS)
      )
    ).toBe("decrypt");
  });

  test.each([
    ["lowercase", SECRET.toLowerCase()],
    ["too short", SECRET.slice(0, 16)],
    ["padding", `${SECRET.slice(0, 24)}========`],
    // 20 bytes of 0xFF: right length, but a high bit Better Auth's UTF-8 HMAC can't reproduce.
    ["high bit", "77777777777777777777777777777777"],
  ])("a secret with the wrong shape (%s) is unreadable", (_label, secret) => {
    expect(
      reasonOf(() => buildTwoFactorValues({ twoFactorSecret: encryptGcm(secret), backupCodes: null }, KEYS))
    ).toBe("secret_shape");
  });

  test.each([
    ["not JSON", "not json"],
    ["not an array", JSON.stringify({ codes: [] })],
    ["a number", JSON.stringify([1234567890])],
    ["uppercase hex", JSON.stringify(["A1B2C3D4E5"])],
    ["already hyphenated", JSON.stringify(["a1b2c-3d4e5"])],
    ["wrong length", JSON.stringify(["a1b2c3d4e5f6"])],
  ])("a backup-code list with the wrong shape (%s) is unreadable", (_label, plaintext) => {
    expect(
      reasonOf(() =>
        buildTwoFactorValues(
          { twoFactorSecret: encryptGcm(SECRET), backupCodes: encryptGcm(plaintext) },
          KEYS
        )
      )
    ).toBe("backup_codes_shape");
  });
});

type TRow = { id: string; twoFactorSecret: string; backupCodes: string | null };
/** A candidate row as the migration's page query returns it. */
const row = (id: string, secret = encryptGcm(SECRET)): TRow => ({
  id,
  twoFactorSecret: secret,
  backupCodes: null,
});

describe("copyLegacyTwoFactor", () => {
  const prismaWith = (pages: TRow[][], written: number[] = []) => {
    const queue = [...pages];
    return {
      $queryRawUnsafe: vi.fn(() => Promise.resolve(queue.shift() ?? [])),
      $executeRawUnsafe: vi.fn(() => Promise.resolve(written.shift() ?? 1)),
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("copies each candidate once, walks by keyset and logs an info summary", async () => {
    const prisma = prismaWith([[row("a"), row("b")], [row("c")]]);
    const stats = await copyLegacyTwoFactor(prisma as never, KEYS);

    expect(stats).toEqual({ candidates: 3, copied: 3, skipped: 0, unreadable: 0 });
    expect(prisma.$queryRawUnsafe.mock.calls.map((call) => (call as unknown[])[1])).toEqual(["", "b", "c"]);
    expect(logger.info).toHaveBeenCalledWith(
      "Legacy two-factor copy complete: 3 copied, 0 skipped, 0 unreadable"
    );
  });

  test("the insert is conditional on the legacy values it read and never updates", async () => {
    const candidate = row("a");
    const prisma = prismaWith([[candidate]]);
    await copyLegacyTwoFactor(prisma as never, KEYS);

    const [sql, id, secret, backupCodes, userId, legacySecret, legacyCodes] = prisma.$executeRawUnsafe.mock
      .calls[0] as unknown as [string, ...unknown[]];
    expect(sql).toContain(`ON CONFLICT ("userId") DO NOTHING`);
    expect(sql).not.toMatch(/DO UPDATE|UPDATE "TwoFactor"/);
    expect(sql).toContain(`u."twoFactorSecret" = $5`);
    expect(sql).toContain(`u."backupCodes" IS NOT DISTINCT FROM $6`);
    expect(sql).toContain("FOR SHARE");
    expect(id).toMatch(/^[a-z0-9]{24}$/);
    expect(decryptBetterAuth(secret as string)).toBe("12345678901234567890");
    expect(JSON.parse(decryptBetterAuth(backupCodes as string))).toEqual([]);
    expect([userId, legacySecret, legacyCodes]).toEqual(["a", candidate.twoFactorSecret, null]);
  });

  test("an insert that writes nothing counts as skipped", async () => {
    const stats = await copyLegacyTwoFactor(prismaWith([[row("a"), row("b")]], [0, 1]) as never, KEYS);
    expect(stats).toEqual({ candidates: 2, copied: 1, skipped: 1, unreadable: 0 });
  });

  test("skips an unreadable row by user id only, keeps going and summarises at warn", async () => {
    const prisma = prismaWith([[row("a", encryptGcm("not base32")), row("b")]]);
    const stats = await copyLegacyTwoFactor(prisma as never, KEYS);

    expect(stats).toEqual({ candidates: 2, copied: 1, skipped: 0, unreadable: 1 });
    expect(logger.warn).toHaveBeenCalledWith(
      { userId: "a", reason: "secret_shape" },
      "Skipped an unreadable legacy two-factor setup"
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "Legacy two-factor copy complete: 1 copied, 0 skipped, 1 unreadable (secret_shape: 1)"
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("logs at error and names the key when every candidate is unreadable", async () => {
    const stats = await copyLegacyTwoFactor(prismaWith([[row("a"), row("b")]]) as never, {
      ...KEYS,
      encryptionKey: "f".repeat(64),
    });

    expect(stats).toEqual({ candidates: 2, copied: 0, skipped: 0, unreadable: 2 });
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("ENCRYPTION_KEY is probably not the key")
    );
  });

  test("does not blame the key when every candidate fails the shape check", async () => {
    const stats = await copyLegacyTwoFactor(
      prismaWith([[row("a", encryptGcm("not base32")), row("b", encryptGcm("also not"))]]) as never,
      KEYS
    );

    expect(stats).toMatchObject({ candidates: 2, unreadable: 2 });
    expect(logger.error).toHaveBeenCalledWith(
      "Legacy two-factor copy complete: 0 copied, 0 skipped, 2 unreadable (secret_shape: 2). No legacy two-factor setup could be read."
    );
  });

  test("still names the key when a wrong key turns one CBC value into garbage instead of failing", async () => {
    const wrongKey = { ...KEYS, encryptionKey: "f".repeat(64) };
    // Simulated with GCM: row b is encrypted under the wrong key itself, so it decrypts to text that fails the
    // shape check, as a legacy CBC value does about once in 256 wrong-key decrypts. Rows are listed in the
    // reverse of the summary's fixed reason order to pin that order.
    const garbled = encryptGcm("not base32", "f".repeat(64));
    const stats = await copyLegacyTwoFactor(prismaWith([[row("b", garbled), row("a")]]) as never, wrongKey);

    expect(stats).toMatchObject({ candidates: 2, unreadable: 2 });
    expect(logger.error).toHaveBeenCalledWith(
      "Legacy two-factor copy complete: 0 copied, 0 skipped, 2 unreadable (decrypt: 1, secret_shape: 1). No legacy two-factor setup could be read: ENCRYPTION_KEY is probably not the key they were written with."
    );
  });

  test.each([
    [{ encryptionKey: undefined, betterAuthSecret: AUTH_SECRET }, "ENCRYPTION_KEY is not set"],
    [
      { encryptionKey: ENCRYPTION_KEY, betterAuthSecret: undefined },
      "BETTER_AUTH_SECRET (or NEXTAUTH_SECRET) is not set",
    ],
  ])("refuses to run without a key once there is a setup to copy, writing nothing", async (keys, message) => {
    const prisma = prismaWith([[row("a")]]);

    await expect(copyLegacyTwoFactor(prisma as never, keys)).rejects.toThrow(message);
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    // The runner logs a failed migration without its message, so the reason is logged here.
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(message));
  });

  test.each(["short", "z".repeat(64), "0123456789abcdef".repeat(3)])(
    "refuses a malformed ENCRYPTION_KEY (%s) before writing anything",
    async (encryptionKey) => {
      const prisma = prismaWith([[row("a")]]);

      await expect(copyLegacyTwoFactor(prisma as never, { ...KEYS, encryptionKey })).rejects.toThrow(
        "ENCRYPTION_KEY must be 32 characters or 64 hex characters"
      );
      expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining("ENCRYPTION_KEY must be 32 characters or 64 hex characters")
      );
    }
  );

  test("does nothing on a database with no candidates, even without keys", async () => {
    const prisma = prismaWith([]);
    const stats = await copyLegacyTwoFactor(prisma as never, {
      encryptionKey: undefined,
      betterAuthSecret: undefined,
    });

    expect(stats).toEqual({ candidates: 0, copied: 0, skipped: 0, unreadable: 0 });
    expect(logger.info).toHaveBeenCalledWith(
      "Legacy two-factor copy complete: 0 copied, 0 skipped, 0 unreadable"
    );
  });

  test("stops between chunks once the runner's lock is lost", async () => {
    const controller = new AbortController();
    const prisma = prismaWith([[row("a")], [row("b")]]);
    prisma.$executeRawUnsafe.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve(1);
    });

    await expect(copyLegacyTwoFactor(prisma as never, KEYS, controller.signal)).rejects.toThrow();
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
  });

  test("rethrows a database error instead of counting it as unreadable", async () => {
    const prisma = prismaWith([[row("a")]]);
    prisma.$executeRawUnsafe.mockRejectedValueOnce(new Error("connection lost"));
    await expect(copyLegacyTwoFactor(prisma as never, KEYS)).rejects.toThrow("connection lost");
  });
});

describe("copyLegacyTwoFactorMigration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("is an autocommit data migration that reads the keys from the environment", async () => {
    expect(copyLegacyTwoFactorMigration).toMatchObject({ type: "data", transactional: false });
    vi.stubEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    vi.stubEnv("NEXTAUTH_SECRET", AUTH_SECRET);
    const prisma = {
      $queryRawUnsafe: vi
        .fn()
        .mockResolvedValueOnce([row("a")])
        .mockResolvedValue([]),
      $executeRawUnsafe: vi.fn().mockResolvedValue(1),
    };

    await copyLegacyTwoFactorMigration.run({ prisma: prisma as never, signal: new AbortController().signal });

    const secret = (prisma.$executeRawUnsafe.mock.calls[0] as unknown[])[2] as string;
    expect(decryptBetterAuth(secret)).toBe("12345678901234567890");
  });
});
