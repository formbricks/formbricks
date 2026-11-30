import { symmetricDecrypt as betterAuthDecrypt } from "better-auth/crypto";
import { generateSync } from "otplib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { resetDb } from "@/integration/reset-db";
import { AUTH_SECRET, ENCRYPTION_KEY } from "@/lib/constants";
import { symmetricEncrypt } from "@/lib/crypto";
import { auth } from "@/modules/auth/lib/auth";
import { buildReencodedTwoFactorData } from "@/modules/auth/lib/cutover/reencode-two-factor";
import { generateTotpSecret } from "@/modules/auth/lib/totp";
// The data migration under test (auto-discovered by the migration runner).
import { resolveBetterAuthSecret } from "../../../packages/database/migration/20261130130000_copy_legacy_two_factor/crypto";
import {
  copyLegacyTwoFactor,
  copyLegacyTwoFactorMigration,
} from "../../../packages/database/migration/20261130130000_copy_legacy_two_factor/migration";
import { PASSWORD, allCookies, createLegacyUser } from "./legacy-two-factor-copy";
import { waitForBlockOn } from "./postgres-locks";

/**
 * ENG-1825 against real Postgres: the 6.3 data migration carries legacy 2FA setups into Better Auth's
 * `TwoFactor` table insert-only, and Better Auth reads what it wrote (the parity guarantee of ADR 0063).
 */
const KEYS = { encryptionKey: ENCRYPTION_KEY, betterAuthSecret: AUTH_SECRET };
const runCopy = () => copyLegacyTwoFactor(prisma, KEYS);

const challenge = async (email: string): Promise<string> => {
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  expect(res.status).toBe(200);
  return allCookies(res);
};

const signInWithCode = async (email: string, secret: string) => {
  const cookie = await challenge(email);
  await auth.api.verifyTOTP({ body: { code: generateSync({ secret }) }, headers: { cookie } });
};

const signInWithBackupCode = async (email: string, code: string) => {
  const cookie = await challenge(email);
  await auth.api.verifyBackupCode({ body: { code }, headers: { cookie } });
};

const sessionsOf = (userId: string) => prisma.session.count({ where: { userId } });

const storedBackupCodes = async (userId: string): Promise<string[]> => {
  const row = await prisma.twoFactor.findUniqueOrThrow({ where: { userId } });
  return JSON.parse(await betterAuthDecrypt({ key: AUTH_SECRET!, data: row.backupCodes })) as string[];
};

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("legacy 2FA copy (real Postgres)", () => {
  test("copies only the setups 6.2 left without a row, and Better Auth reads each one", async () => {
    const secretOf = { a: generateTotpSecret(), b: generateTotpSecret(), c: generateTotpSecret() };
    const secretE = generateTotpSecret();
    const secretF = generateTotpSecret();

    // A: the normal case. The row exists, and one of its codes was used at sign-in after the row was
    // made; the legacy array still lists it.
    const a = await createLegacyUser({
      email: "state-a@example.com",
      twoFactorEnabled: true,
      secret: secretOf.a,
      backupCodes: ["a1b2c3d4e5", "0f1e2d3c4b"],
    });
    const aUser = await prisma.user.findUniqueOrThrow({ where: { id: a.id } });
    const secretConfig = (await auth.$context).secretConfig;
    await prisma.twoFactor.create({
      data: {
        userId: a.id,
        verified: true,
        ...(await buildReencodedTwoFactorData(aUser.twoFactorSecret!, aUser.backupCodes, secretConfig)),
      },
    });
    await signInWithBackupCode("state-a@example.com", "0f1e2-d3c4b");
    const aRowBefore = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: a.id } });

    // B: 2FA on, legacy secret, no row.
    const b = await createLegacyUser({
      email: "state-b@example.com",
      twoFactorEnabled: true,
      secret: secretOf.b,
      backupCodes: ["1111122222", "3333344444"],
    });
    // C: an abandoned setup (2FA off, secret set).
    const c = await createLegacyUser({
      email: "state-c@example.com",
      twoFactorEnabled: false,
      secret: secretOf.c,
      backupCodes: ["5555566666"],
    });
    // D: 2FA on with no secret (already locked out).
    const d = await createLegacyUser({
      email: "state-d@example.com",
      twoFactorEnabled: true,
      secret: null,
      backupCodes: null,
    });
    // E: a consumed (null) slot, and a null column.
    const e1 = await createLegacyUser({
      email: "state-e1@example.com",
      twoFactorEnabled: true,
      secret: secretE,
      backupCodes: [null, "abcdeabcde", null, "fedcbfedcb"],
    });
    const e2 = await createLegacyUser({
      email: "state-e2@example.com",
      twoFactorEnabled: true,
      secret: generateTotpSecret(),
      backupCodes: null,
    });
    // F: secret and codes in the pre-2025-04-24 AES-CBC format.
    const f = await createLegacyUser({
      email: "state-f@example.com",
      twoFactorEnabled: true,
      secret: secretF,
      backupCodes: ["9999988888"],
      cbc: true,
    });

    const stats = await runCopy();
    expect(stats).toEqual({ candidates: 4, copied: 4, skipped: 0, unreadable: 0 });

    // A is untouched, and the code used at sign-in stays used.
    expect(await prisma.twoFactor.findUniqueOrThrow({ where: { userId: a.id } })).toEqual(aRowBefore);
    await expect(signInWithBackupCode("state-a@example.com", "0f1e2-d3c4b")).rejects.toThrow();

    // C and D get nothing.
    expect(await prisma.twoFactor.count({ where: { userId: { in: [c.id, d.id] } } })).toBe(0);

    // B, E and F verify through Better Auth with the authenticator they already have.
    for (const [user, email, secret] of [
      [b, "state-b@example.com", secretOf.b],
      [e1, "state-e1@example.com", secretE],
      [f, "state-f@example.com", secretF],
    ] as const) {
      const row = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: user.id } });
      expect(row).toMatchObject({ verified: true, failedVerificationCount: 0, lockedUntil: null });
      await signInWithCode(email, secret);
      expect(await sessionsOf(user.id)).toBe(1);
    }

    // Backup codes carry over hyphenated, without the consumed slots, and verify through Better Auth.
    expect(await storedBackupCodes(e1.id)).toEqual(["abcde-abcde", "fedcb-fedcb"]);
    expect(await storedBackupCodes(e2.id)).toEqual([]);
    expect(await storedBackupCodes(f.id)).toEqual(["99999-88888"]);
    await signInWithBackupCode("state-b@example.com", "33333-44444");
    expect(await sessionsOf(b.id)).toBe(2);
    await signInWithBackupCode("state-f@example.com", "99999-88888");
    expect(await sessionsOf(f.id)).toBe(2);
  });

  test.each([
    { BETTER_AUTH_SECRET: "better-auth-secret-0123456789abcdefghij", NEXTAUTH_SECRET: undefined },
    { BETTER_AUTH_SECRET: undefined, NEXTAUTH_SECRET: "nextauth-secret-0123456789abcdefghijklm" },
    { BETTER_AUTH_SECRET: "   ", NEXTAUTH_SECRET: "nextauth-secret-0123456789abcdefghijklm" },
    {
      BETTER_AUTH_SECRET: "better-auth-secret-0123456789abcdefghij",
      NEXTAUTH_SECRET: "nextauth-secret-0123456789abcdefghijklm",
    },
  ])("the copied secret rule picks the app's AUTH_SECRET for %o", async (secrets) => {
    for (const [name, value] of Object.entries(secrets)) vi.stubEnv(name, value);
    vi.resetModules();
    const { AUTH_SECRET: appSecret } = await import("@/lib/constants");

    expect(resolveBetterAuthSecret(process.env)).toBe(appSecret);
  });

  test("the migration's own run reads the keys the app uses, and the app signs the user in", async () => {
    const secret = generateTotpSecret();
    const user = await createLegacyUser({
      email: "env-keys@example.com",
      twoFactorEnabled: true,
      secret,
      backupCodes: ["0a0a0b0b0c"],
    });

    await copyLegacyTwoFactorMigration.run({ prisma: prisma as never, signal: new AbortController().signal });

    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(1);
    await signInWithCode("env-keys@example.com", secret);
    expect(await sessionsOf(user.id)).toBe(1);
  });

  test("a second run changes nothing", async () => {
    const user = await createLegacyUser({
      email: "rerun@example.com",
      twoFactorEnabled: true,
      secret: generateTotpSecret(),
      backupCodes: ["1234512345", "6789067890"],
    });

    expect(await runCopy()).toMatchObject({ copied: 1 });
    // A code used between the runs must stay used.
    await signInWithBackupCode("rerun@example.com", "12345-12345");
    const rowAfterFirst = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: user.id } });

    expect(await runCopy()).toEqual({ candidates: 0, copied: 0, skipped: 0, unreadable: 0 });
    expect(await prisma.twoFactor.findUniqueOrThrow({ where: { userId: user.id } })).toEqual(rowAfterFirst);
    expect(await storedBackupCodes(user.id)).toEqual(["67890-67890"]);
  });

  /** The migration's handle, with `beforeInsert` run between its read of a page and each insert. */
  const interleave = (beforeInsert: () => Promise<unknown>) => ({
    $queryRawUnsafe: prisma.$queryRawUnsafe.bind(prisma),
    $executeRawUnsafe: async (...args: Parameters<typeof prisma.$executeRawUnsafe>) => {
      await beforeInsert();
      return prisma.$executeRawUnsafe(...args);
    },
  });
  const SKIPPED_ONE = { candidates: 1, copied: 0, skipped: 1, unreadable: 0 };

  test.each([
    ["turned off", { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null }],
    // Still on, but with a new secret: only the secret comparison catches it.
    ["set up again", { twoFactorSecret: symmetricEncrypt(generateTotpSecret(), ENCRYPTION_KEY) }],
  ])("skips a setup a 6.2 pod %s between the read and the insert", async (_label, change) => {
    const user = await createLegacyUser({
      email: "changed@example.com",
      twoFactorEnabled: true,
      secret: generateTotpSecret(),
      backupCodes: ["aaaaabbbbb"],
    });
    const handle = interleave(() => prisma.user.update({ where: { id: user.id }, data: change }));

    expect(await copyLegacyTwoFactor(handle as never, KEYS)).toEqual(SKIPPED_ONE);
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(0);
  });

  test("keeps a row that appears between the read and the insert, used codes included", async () => {
    const user = await createLegacyUser({
      email: "healed-meanwhile@example.com",
      twoFactorEnabled: true,
      secret: generateTotpSecret(),
      backupCodes: ["aaaaabbbbb", "cccccddddd"],
    });
    // The 6.2 sign-in heal writes the row, and the user spends a code, after the migration read the page.
    const handle = interleave(async () => {
      if (await prisma.twoFactor.count({ where: { userId: user.id } })) return;
      const secretConfig = (await auth.$context).secretConfig;
      const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      await prisma.twoFactor.create({
        data: {
          userId: user.id,
          verified: true,
          ...(await buildReencodedTwoFactorData(fresh.twoFactorSecret!, fresh.backupCodes, secretConfig)),
        },
      });
      await signInWithBackupCode("healed-meanwhile@example.com", "aaaaa-bbbbb");
    });

    expect(await copyLegacyTwoFactor(handle as never, KEYS)).toEqual(SKIPPED_ONE);
    expect(await storedBackupCodes(user.id)).toEqual(["ccccc-ddddd"]);
  });

  test("waits for an open transaction that turns 2FA off, then leaves the user alone", async () => {
    const user = await createLegacyUser({
      email: "sso-recovered@example.com",
      twoFactorEnabled: true,
      secret: generateTotpSecret(),
      backupCodes: ["aaaaabbbbb"],
    });
    let copy: ReturnType<typeof runCopy> | undefined;

    // The SSO recovery strip turns 2FA off in an interactive transaction and commits only later.
    await prisma.$transaction(
      async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
        });
        copy = runCopy();
        // The copy still reads the committed row as a candidate, then has to wait on the user row's lock.
        await waitForBlockOn(tx);
      },
      { timeout: 15_000 }
    );

    expect(await copy).toEqual(SKIPPED_ONE);
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(0);
  });

  test("a wrong ENCRYPTION_KEY skips every row, writes nothing and reports at error", async () => {
    const errorSpy = vi.spyOn(logger, "error");
    const warnSpy = vi.spyOn(logger, "warn");
    const users = await Promise.all(
      ["wrong-1@example.com", "wrong-2@example.com"].map((email) =>
        createLegacyUser({ email, twoFactorEnabled: true, secret: generateTotpSecret(), backupCodes: null })
      )
    );

    const stats = await copyLegacyTwoFactor(prisma, { ...KEYS, encryptionKey: "f".repeat(64) });

    expect(stats).toEqual({ candidates: 2, copied: 0, skipped: 0, unreadable: 2 });
    expect(await prisma.twoFactor.count()).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("ENCRYPTION_KEY is probably not the key"));
    // Logged by user id only, never by value.
    for (const user of users) {
      expect(warnSpy).toHaveBeenCalledWith(
        { userId: user.id, reason: "decrypt" },
        "Skipped an unreadable legacy two-factor setup"
      );
    }

    // Restoring the right key lets the next run copy them.
    expect(await runCopy()).toMatchObject({ copied: 2, unreadable: 0 });
  });
});
