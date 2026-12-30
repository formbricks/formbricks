/* eslint-disable turbo/no-undeclared-env-vars -- BETTER_AUTH_SECRETS is read by Better Auth itself, not app config */
import { generateSync } from "otplib";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { migrationPrisma } from "@/integration/migration-context";
import { resetDb } from "@/integration/reset-db";
import { AUTH_SECRET, ENCRYPTION_KEY } from "@/lib/constants";
import { generateTotpSecret } from "@/modules/auth/lib/__fixtures__/totp-secret";
import { auth } from "@/modules/auth/lib/auth";
import { copyLegacyTwoFactor } from "../../../packages/database/migration/20261130130000_copy_legacy_two_factor/migration";
import { PASSWORD, allCookies, createLegacyUser } from "./legacy-two-factor-copy";

// Set before `auth` is imported: Better Auth reads `BETTER_AUTH_SECRETS` when it builds its context, and
// then encrypts with the newest version and reads bare hex with `secret` (our AUTH_SECRET) as its legacy key.
vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRETS = "2:rotated-better-auth-secret-0123456789abcdefghijklmnop";
});

/**
 * ENG-1825: a self-hoster who set `BETTER_AUTH_SECRETS` still gets working setups from the migration,
 * which always writes bare hex under AUTH_SECRET (no `$ba$` envelope).
 */
beforeEach(async () => {
  await resetDb();
});

// Don't leak the rotation into another file that shares this worker.
afterAll(() => {
  delete process.env.BETTER_AUTH_SECRETS;
});

describe("legacy 2FA copy with BETTER_AUTH_SECRETS set (real Postgres)", () => {
  test("Better Auth reads the bare-hex rows through its legacy secret", async () => {
    const secretConfig = (await auth.$context).secretConfig;
    expect(typeof secretConfig).toBe("object");

    const secret = generateTotpSecret();
    const user = await createLegacyUser({
      email: "rotated@example.com",
      twoFactorEnabled: true,
      secret,
      backupCodes: ["aaaaabbbbb", "cccccddddd"],
    });

    expect(
      await copyLegacyTwoFactor(migrationPrisma, {
        encryptionKey: ENCRYPTION_KEY,
        betterAuthSecret: AUTH_SECRET,
      })
    ).toMatchObject({ copied: 1 });
    const row = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: user.id } });
    expect(row.secret).toMatch(/^[0-9a-f]+$/);

    const signIn = async () => {
      const res = await auth.api.signInEmail({
        body: { email: "rotated@example.com", password: PASSWORD },
        asResponse: true,
      });
      expect(res.status).toBe(200);
      return allCookies(res);
    };

    await auth.api.verifyTOTP({
      body: { code: generateSync({ secret }) },
      headers: { cookie: await signIn() },
    });
    await auth.api.verifyBackupCode({ body: { code: "aaaaa-bbbbb" }, headers: { cookie: await signIn() } });
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(2);

    // Using a code re-encrypts the list under the current version; the other code still works.
    const after = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: user.id } });
    expect(after.backupCodes.startsWith("$ba$2$")).toBe(true);
    await auth.api.verifyBackupCode({ body: { code: "ccccc-ddddd" }, headers: { cookie: await signIn() } });
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(3);
  });
});
