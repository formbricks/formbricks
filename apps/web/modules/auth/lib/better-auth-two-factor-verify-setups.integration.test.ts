import {
  PASSWORD,
  advanceSteps,
  advanceToFreshStep,
  challenge,
  codeAt,
  cookiesOf,
  createLegacyUser,
  createUser,
  enrol,
  failedCount,
  twoFactorAudits,
  verifyBackupCode,
  verifyBackupCodeOverHttp,
  verifyTotp,
  verifyTotpOverHttp,
} from "./__mocks__/two-factor-verify-integration";
import { base32 } from "@better-auth/utils/base32";
import { symmetricEncrypt as betterAuthEncrypt } from "better-auth/crypto";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { startWhileLocked } from "@/integration/postgres-locks";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { symmetricEncrypt } from "@/lib/crypto";
import { generateTotpSecret } from "@/modules/auth/lib/__fixtures__/totp-secret";
import { auth } from "@/modules/auth/lib/auth";
import { copyUserLegacyTwoFactor } from "./legacy-two-factor-copy";
import { TWO_FACTOR_UNREADABLE_CODE } from "./two-factor-error-codes";

// Same length and encoding as the configured key (32 Latin-1 characters or 64 hex), every character changed.
const WRONG_KEY = ENCRYPTION_KEY.replaceAll(/./g, (char) => (char === "0" ? "1" : "0"));

describe("unreadable setups", () => {
  test("a row the auth secret can't decrypt gets the coded error, audited, without counting an attempt", async () => {
    const userId = await createUser("unreadable@example.com");
    const secret = await enrol("unreadable@example.com");
    await prisma.twoFactor.update({
      where: { userId },
      data: { secret: await betterAuthEncrypt({ key: "a-different-auth-secret-".repeat(2), data: "x" }) },
    });
    advanceSteps(1);

    const res = await verifyTotpOverHttp(await challenge("unreadable@example.com"), codeAt(secret));

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await failedCount(userId)).toBe(0);
    expect(twoFactorAudits()).toEqual([
      expect.objectContaining({ newObject: expect.objectContaining({ failureReason: "unreadable" }) }),
    ]);
  });

  test("backup codes the auth secret can't decrypt get the same coded error, without counting an attempt", async () => {
    const userId = await createUser("unreadable-codes@example.com");
    await enrol("unreadable-codes@example.com");
    await prisma.twoFactor.update({
      where: { userId },
      data: {
        backupCodes: await betterAuthEncrypt({ key: "a-different-auth-secret-".repeat(2), data: "[]" }),
      },
    });

    const res = await verifyBackupCodeOverHttp(
      await challenge("unreadable-codes@example.com"),
      "abcd-ef01-2345-6789"
    );

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await failedCount(userId)).toBe(0);
    expect(twoFactorAudits()).toEqual([
      expect.objectContaining({
        newObject: expect.objectContaining({ failureReason: "unreadable", verifiedWith: "backupCode" }),
      }),
    ]);
  });

  test("old columns that don't decrypt with ENCRYPTION_KEY get the coded error, and no row is written", async () => {
    const { userId, secret } = await createLegacyUser("wrong-key@example.com", WRONG_KEY);

    const res = await verifyTotpOverHttp(await challenge("wrong-key@example.com"), codeAt(secret));

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
  });

  test("a backup code against old columns that don't decrypt gets the same coded error, audited", async () => {
    const { userId } = await createLegacyUser("wrong-key-backup@example.com", WRONG_KEY);

    const res = await verifyBackupCodeOverHttp(await challenge("wrong-key-backup@example.com"), "aaaaabbbbb");

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
    expect(twoFactorAudits()).toEqual([
      expect.objectContaining({
        newObject: expect.objectContaining({
          authMethod: "backup_code",
          failureReason: "unreadable",
          verifiedWith: "backupCode",
        }),
      }),
    ]);
  });
});

describe("a turn-on left on over a pending setup (ENG-7727)", () => {
  /** What a confirmation that failed after Better Auth set the flag, and whose undo failed too, leaves. */
  const stuckUser = async (email: string) => {
    const userId = await createUser(email);
    const secret = await enrol(email);
    await prisma.twoFactor.update({ where: { userId }, data: { verified: false } });
    return { userId, secret };
  };

  const signIn = (email: string, password = PASSWORD) =>
    auth.api.signInEmail({ body: { email, password }, asResponse: true });

  test("the password sign-in turns it back off and signs in; the last code can't confirm it again", async () => {
    const { userId, secret } = await stuckUser("stuck@example.com");

    const res = await signIn("stuck@example.com");

    expect(res.status).toBe(200);
    expect(await res.clone().json()).not.toHaveProperty("twoFactorRedirect");
    expect(await prisma.session.count({ where: { userId } })).toBe(1);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { twoFactor: true } });
    expect(user.twoFactorEnabled).toBe(false);
    expect(user.twoFactor?.verified).toBe(false);

    // The pending setup and the step its last code claimed are kept: that code is refused, the next confirms.
    const cookie = cookiesOf(res);
    const replayed = await auth.api.verifyTOTP({
      body: { code: codeAt(secret) },
      headers: { cookie },
      asResponse: true,
    });
    expect(replayed.status).toBe(401);
    await advanceToFreshStep(userId, secret);
    const next = await auth.api.verifyTOTP({
      body: { code: codeAt(secret) },
      headers: { cookie },
      asResponse: true,
    });
    expect(next.status).toBe(200);
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).verified).toBe(true);
  });

  test("a wrong password changes nothing", async () => {
    const { userId } = await stuckUser("stuck-wrong@example.com");

    const res = await signIn("stuck-wrong@example.com", `${PASSWORD}x`);

    expect(res.status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true);
  });

  test("a verified setup is still challenged", async () => {
    const userId = await createUser("verified@example.com");
    await enrol("verified@example.com");

    await challenge("verified@example.com");

    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true);
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
  });

  test("a setup from before 6.3 is still challenged, with or without a pending row beside it", async () => {
    const { userId } = await createLegacyUser("legacy-stuck@example.com", ENCRYPTION_KEY);
    await challenge("legacy-stuck@example.com");

    await prisma.twoFactor.create({
      data: { userId, secret: "pending", backupCodes: "pending", verified: false },
    });
    await challenge("legacy-stuck@example.com");

    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true);
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
  });
});

describe("the fallback copy of an old setup", () => {
  test("an authenticator code from before 6.3 signs in, and the setup is copied once", async () => {
    const { userId, secret } = await createLegacyUser("legacy-totp@example.com");

    const res = await verifyTotp(await challenge("legacy-totp@example.com"), codeAt(secret));

    expect(res.status).toBe(200);
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(1);
  });

  test("an old backup code signs in however it is typed, and works only once", async () => {
    const { userId } = await createLegacyUser("legacy-backup@example.com");

    const first = await verifyBackupCode(await challenge("legacy-backup@example.com"), " AAAAA bbbbb ");
    expect(first.status).toBe(200);
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(1);

    const again = await verifyBackupCode(await challenge("legacy-backup@example.com"), "aaaaa-bbbbb");
    expect(again.status).toBe(401);
  });

  test("refuses a legacy secret the 6.3 migration refuses (a byte above 0x7F): coded error, no row", async () => {
    // otplib-era secrets are 20 bytes, every byte <= 0x7F; this one sets the high bit of the first byte.
    const highBit = base32.encode(
      Uint8Array.from({ length: 20 }, (_, i) => (i === 0 ? 0xc1 : 0x41)),
      {
        padding: false,
      }
    );
    const { userId } = await createLegacyUser("high-bit@example.com", ENCRYPTION_KEY, highBit);

    const res = await verifyTotpOverHttp(await challenge("high-bit@example.com"), codeAt(highBit));

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
  });

  test("waits for an open transaction that turns 2FA off, then writes nothing (as the migration does)", async () => {
    vi.useRealTimers(); // the lock wait polls on the real clock
    const { userId } = await createLegacyUser("recovering@example.com");
    const before = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, twoFactorEnabled: true, twoFactorSecret: true, backupCodes: true },
    });
    const { secretConfig } = await auth.$context;

    // SSO recovery's strip turns 2FA off in an interactive transaction and commits only later.
    await startWhileLocked(
      (tx) =>
        tx.user.update({
          where: { id: userId },
          data: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
        }),
      () => copyUserLegacyTwoFactor(before, secretConfig)
    );

    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
  });

  test("never rebuilds an existing row: a backup code spent at sign-in stays spent", async () => {
    const { userId } = await createLegacyUser("spent@example.com");
    expect((await verifyBackupCode(await challenge("spent@example.com"), "aaaaabbbbb")).status).toBe(200);
    const before = await prisma.twoFactor.findUniqueOrThrow({ where: { userId } });

    // The old column still lists the spent code; the copy must not bring it back.
    const res = await verifyBackupCode(await challenge("spent@example.com"), "aaaaabbbbb");

    expect(res.status).toBe(401);
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).id).toBe(before.id);
  });

  // The hook only calls the copy for a user it read without a row, so the tests below call it directly: a
  // row can still appear, or the old columns change, between that read and the insert.
  const readLegacyColumns = (userId: string) =>
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, twoFactorEnabled: true, twoFactorSecret: true, backupCodes: true },
    });

  test("never overwrites a row that appeared after the user was read", async () => {
    const { userId } = await createLegacyUser("raced@example.com");
    const read = await readLegacyColumns(userId);
    const existing = await prisma.twoFactor.create({
      data: { userId, secret: "row-secret", backupCodes: "row-codes", verified: true },
    });

    await copyUserLegacyTwoFactor(read, (await auth.$context).secretConfig);

    expect(await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).toMatchObject({
      id: existing.id,
      secret: "row-secret",
      backupCodes: "row-codes",
    });
  });

  test("copies a setup whose backup codes column is null", async () => {
    const { userId } = await createLegacyUser("no-codes@example.com");
    await prisma.user.update({ where: { id: userId }, data: { backupCodes: null } });

    await copyUserLegacyTwoFactor(await readLegacyColumns(userId), (await auth.$context).secretConfig);

    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(1);
  });

  test.each([
    ["the secret was replaced", { twoFactorSecret: symmetricEncrypt(generateTotpSecret(), ENCRYPTION_KEY) }],
    [
      "the backup codes were replaced",
      { backupCodes: symmetricEncrypt(JSON.stringify(["eeeeefffff"]), ENCRYPTION_KEY) },
    ],
    ["the backup codes were cleared", { backupCodes: null }],
  ])("writes nothing when %s after the user was read", async (_, change) => {
    const { userId } = await createLegacyUser("changed@example.com");
    const read = await readLegacyColumns(userId);
    await prisma.user.update({ where: { id: userId }, data: change });

    await copyUserLegacyTwoFactor(read, (await auth.$context).secretConfig);

    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
  });
});
