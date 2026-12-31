import { symmetricDecrypt as betterAuthDecrypt } from "better-auth/crypto";
import { generateSync } from "otplib";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { hashSecret, symmetricEncrypt } from "@/lib/crypto";
import { generateTotpSecret } from "@/modules/auth/lib/__fixtures__/totp-secret";
import { auth } from "@/modules/auth/lib/auth";
import {
  reencodeAllTwoFactorSecrets,
  reencodeTwoFactorBackupCodes,
  reencodeTwoFactorSecret,
} from "@/modules/auth/lib/cutover/reencode-two-factor";

/**
 * Integration coverage for the cutover 2FA secret re-encode (ENG-1054, spike S3) against real Postgres.
 * Proves the cutover guarantee: an existing NextAuth-era 2FA user keeps their authenticator app — their
 * CURRENT TOTP code verifies via Better Auth after the secret is re-encoded into BA's TwoFactor table.
 */
const allCookies = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

beforeEach(async () => {
  await resetDb();
});

describe("2FA secret re-encode (real Postgres)", () => {
  test("an existing NextAuth-era 2FA user verifies their current authenticator code via BA after re-encode", async () => {
    const password = "TwoFa-User1!";
    const fbSecret = generateTotpSecret(); // the secret the user's authenticator already holds

    // NextAuth-era 2FA user: otplib secret + backup codes encrypted with ENCRYPTION_KEY, 2FA enabled
    const user = await prisma.user.create({
      data: {
        email: "tfa-legacy@example.com",
        name: "TfaLegacy",
        emailVerified: true,
        password: await hashSecret(password),
        twoFactorEnabled: true,
        twoFactorSecret: symmetricEncrypt(fbSecret, ENCRYPTION_KEY),
        backupCodes: symmetricEncrypt(JSON.stringify(["aaaaabbbbb", "cccccddddd"]), ENCRYPTION_KEY),
      },
    });
    // credential account (the credential-backfill's job) so the password step works
    await prisma.account.create({
      data: {
        userId: user.id,
        type: "credential",
        provider: "credential",
        providerAccountId: user.id,
        password: user.password!,
      },
    });

    // re-encode the secret + backup codes into BA's TwoFactor table, using BA's secretConfig
    const secretConfig = (await auth.$context).secretConfig;
    await prisma.twoFactor.create({
      data: {
        userId: user.id,
        secret: await reencodeTwoFactorSecret(user.twoFactorSecret!, secretConfig),
        backupCodes: await reencodeTwoFactorBackupCodes(user.backupCodes!, secretConfig),
      },
    });

    // password sign-in returns a 2FA challenge (no session yet)
    const challenge = await auth.api.signInEmail({
      body: { email: "tfa-legacy@example.com", password },
      asResponse: true,
    });
    expect(challenge.status).toBe(200);
    expect(await prisma.session.count()).toBe(0);

    // the user's CURRENT authenticator code (from the original Formbricks secret) completes the challenge
    await auth.api.verifyTOTP({
      body: { code: generateSync({ secret: fbSecret }) },
      headers: { cookie: allCookies(challenge) },
    });
    expect(await prisma.session.count()).toBe(1);
  });

  test("an existing user's saved (hyphenated) backup code verifies via BA after re-encode", async () => {
    const password = "Backup-User1!";
    const fbSecret = generateTotpSecret();
    // legacy backup codes are stored bare (10-char hex); the user saved the displayed hyphenated form
    const bareCodes = ["a1b2c3d4e5", "0f1e2d3c4b"];
    const user = await prisma.user.create({
      data: {
        email: "tfa-backup@example.com",
        name: "TfaBackup",
        emailVerified: true,
        password: await hashSecret(password),
        twoFactorEnabled: true,
        twoFactorSecret: symmetricEncrypt(fbSecret, ENCRYPTION_KEY),
        backupCodes: symmetricEncrypt(JSON.stringify(bareCodes), ENCRYPTION_KEY),
      },
    });
    await prisma.account.create({
      data: {
        userId: user.id,
        type: "credential",
        provider: "credential",
        providerAccountId: user.id,
        password: user.password!,
      },
    });

    const secretConfig = (await auth.$context).secretConfig;
    await prisma.twoFactor.create({
      data: {
        userId: user.id,
        secret: await reencodeTwoFactorSecret(user.twoFactorSecret!, secretConfig),
        backupCodes: await reencodeTwoFactorBackupCodes(user.backupCodes!, secretConfig),
      },
    });

    const challenge = await auth.api.signInEmail({
      body: { email: "tfa-backup@example.com", password },
      asResponse: true,
    });
    expect(challenge.status).toBe(200);
    expect(await prisma.session.count()).toBe(0);

    // the user enters their SAVED backup code (the displayed hyphenated form); BA exact-matches it
    await auth.api.verifyBackupCode({
      body: { code: "a1b2c-3d4e5" },
      headers: { cookie: allCookies(challenge) },
    });
    expect(await prisma.session.count()).toBe(1);
  });

  test("batch re-encode migrates every legacy 2FA user and is idempotent", async () => {
    const fbSecret = generateTotpSecret();
    const user = await prisma.user.create({
      data: {
        email: "tfa-batch@example.com",
        name: "Batch",
        emailVerified: true,
        twoFactorEnabled: true,
        twoFactorSecret: symmetricEncrypt(fbSecret, ENCRYPTION_KEY),
        backupCodes: symmetricEncrypt(JSON.stringify(["abcde01234"]), ENCRYPTION_KEY),
      },
    });
    const secretConfig = (await auth.$context).secretConfig;

    const first = await reencodeAllTwoFactorSecrets(secretConfig);
    expect(first.migrated).toBe(1);
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(1);

    // re-running skips the already-migrated user (idempotent), creating no duplicate row
    const second = await reencodeAllTwoFactorSecrets(secretConfig);
    expect(second.migrated).toBe(0);
    expect(second.skipped).toBe(1);
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(1);
  });

  // ENG-1824: a user enrolled on the legacy flow has 2FA + a legacy backup code but NO `TwoFactor`
  // row. When they enter a code at the challenge, the verify hooks' fallback must materialize the row from
  // their EXISTING (older) secret + backup codes — no migration run, no re-enrollment — so one of the codes
  // they saved back then still verifies. Drives the real verify-hook copy (not a hand-written row) and the
  // real BA verify-backup-code, end to end. (Before 6.3 a `/sign-in/email` after hook did this.)
  test("a legacy 2FA user's OLD backup code verifies through the verify-hook copy (no pre-existing row)", async () => {
    const password = "Legacy-Heal1!";
    const fbSecret = generateTotpSecret();
    // Codes as the legacy setup stored them: bare 10-char hex, encrypted with ENCRYPTION_KEY.
    const bareCodes = ["a1b2c3d4e5", "0f1e2d3c4b"];
    const user = await prisma.user.create({
      data: {
        email: "legacy-heal-backup@example.com",
        name: "LegacyHealBackup",
        emailVerified: true,
        password: await hashSecret(password),
        twoFactorEnabled: true,
        twoFactorSecret: symmetricEncrypt(fbSecret, ENCRYPTION_KEY),
        backupCodes: symmetricEncrypt(JSON.stringify(bareCodes), ENCRYPTION_KEY),
      },
    });
    await prisma.account.create({
      data: {
        userId: user.id,
        type: "credential",
        provider: "credential",
        providerAccountId: user.id,
        password: user.password!,
      },
    });

    // No TwoFactor row yet — the heal is the only thing that can create it.
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(0);

    // Password step: BA returns the 2FA challenge (no session yet); nothing is copied at this step.
    const challenge = await auth.api.signInEmail({
      body: { email: "legacy-heal-backup@example.com", password },
      asResponse: true,
    });
    expect(challenge.status).toBe(200);
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(0);

    // The user enters an OLD backup code in the displayed hyphenated form; the verify hook copies the
    // setup first, then BA exact-matches the code and promotes the partial session to a full one.
    await auth.api.verifyBackupCode({
      body: { code: "a1b2c-3d4e5" },
      headers: { cookie: allCookies(challenge) },
    });
    expect(await prisma.session.count()).toBe(1);
    expect((await prisma.twoFactor.findUnique({ where: { userId: user.id } }))?.verified).toBe(true);
  });

  // ENG-1824 regression: the legacy login consumed a used backup code by nulling its slot in place
  // (`backupCodes[i] = null`), so a real upgraded user who ever used one has `null` entries. The heal's
  // re-encode must skip those (not crash on `null.slice(...)`), materialize a row from the REMAINING
  // valid codes, and let one of them verify. Reproduces the actual upgrade failure that "TOTP not
  // enabled" masked.
  test("a legacy 2FA user with a CONSUMED (null) backup code still heals and a remaining code verifies", async () => {
    const password = "Legacy-Heal2!";
    const fbSecret = generateTotpSecret();
    // First slot nulled = the code the user already spent on the legacy app; second is still valid.
    const storedCodes = [null, "0f1e2d3c4b"];
    const user = await prisma.user.create({
      data: {
        email: "legacy-consumed-backup@example.com",
        name: "LegacyConsumed",
        emailVerified: true,
        password: await hashSecret(password),
        twoFactorEnabled: true,
        twoFactorSecret: symmetricEncrypt(fbSecret, ENCRYPTION_KEY),
        backupCodes: symmetricEncrypt(JSON.stringify(storedCodes), ENCRYPTION_KEY),
      },
    });
    await prisma.account.create({
      data: {
        userId: user.id,
        type: "credential",
        provider: "credential",
        providerAccountId: user.id,
        password: user.password!,
      },
    });

    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(0);

    const challenge = await auth.api.signInEmail({
      body: { email: "legacy-consumed-backup@example.com", password },
      asResponse: true,
    });
    expect(challenge.status).toBe(200);

    // The copy must NOT throw on the null slot: the verify hook materializes a verified row from the
    // survivors, and the still-valid code verifies (the consumed one was dropped, not carried over).
    await auth.api.verifyBackupCode({
      body: { code: "0f1e2-d3c4b" },
      headers: { cookie: allCookies(challenge) },
    });
    expect(await prisma.session.count()).toBe(1);
    const row = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: user.id } });
    expect(row.verified).toBe(true);
    // Better Auth removes only the code it redeemed, so a copied null slot would still be here.
    const { secretConfig } = await auth.$context;
    expect(JSON.parse(await betterAuthDecrypt({ key: secretConfig, data: row.backupCodes }))).toEqual([]);
  });
});
