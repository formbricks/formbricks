import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { getTwoFactorAccount } from "./two-factor-account";

/**
 * ENG-1825 against real Postgres: `hasPassword` is true only when the user's own `credential` account (keyed
 * by their id) holds a password. That is the sign-in 2FA protects, so the 2FA setting and routes refuse an
 * account without one.
 */

// A stored bcrypt hash only has to be non-null here; nothing verifies it.
const HASH = "$2a$12$integration.test.hash.not.a.real.password.hash.value"; // NOSONAR

const createUser = (email: string) =>
  prisma.user.create({ data: { email, name: email.split("@")[0], emailVerified: true } });

const addCredentialAccount = (userId: string, password: string | null, providerAccountId = userId) =>
  prisma.account.create({
    data: { userId, type: "credential", provider: "credential", providerAccountId, password },
  });

beforeEach(async () => {
  await resetDb();
});

describe("getTwoFactorAccount (real Postgres)", () => {
  test("a credential account with a password can use 2FA", async () => {
    const user = await createUser("password@example.com");
    await addCredentialAccount(user.id, HASH);

    await expect(getTwoFactorAccount(user.id)).resolves.toEqual({
      id: user.id,
      email: "password@example.com",
      locale: user.locale,
      twoFactorEnabled: false,
      twoFactor: null,
      hasPassword: true,
    });
  });

  test("a credential account without a password has nothing for 2FA to protect", async () => {
    const user = await createUser("null-password@example.com");
    await addCredentialAccount(user.id, null);

    await expect(getTwoFactorAccount(user.id)).resolves.toMatchObject({ hasPassword: false });
  });

  test("an SSO-only account has nothing for 2FA to protect", async () => {
    const user = await createUser("sso@example.com");
    // An OAuth account row can carry a password column too; only the credential provider counts. Keyed by
    // the user's own id, like their credential row would be, so the provider alone rules it out.
    await prisma.account.create({
      data: {
        userId: user.id,
        type: "oauth",
        provider: "google",
        providerAccountId: user.id,
        password: HASH,
      },
    });

    await expect(getTwoFactorAccount(user.id)).resolves.toMatchObject({ hasPassword: false });
  });

  test("another user's credential password doesn't count", async () => {
    const user = await createUser("mine@example.com");
    const other = await createUser("other@example.com");
    await addCredentialAccount(other.id, HASH);

    await expect(getTwoFactorAccount(user.id)).resolves.toMatchObject({ hasPassword: false });
    await expect(getTwoFactorAccount(other.id)).resolves.toMatchObject({ hasPassword: true });
  });

  test("a credential row the user holds under another id isn't their password sign-in", async () => {
    // Better Auth keys the user's credential account by their own id; `verifyUserPassword` reads only that.
    const user = await createUser("mismatch@example.com");
    await addCredentialAccount(user.id, HASH, "some-other-id");

    await expect(getTwoFactorAccount(user.id)).resolves.toMatchObject({ hasPassword: false });
  });

  test("a missing user is null", async () => {
    await expect(getTwoFactorAccount("user_missing")).resolves.toBeNull();
  });

  test.each([
    [false, { verified: false }],
    [true, { verified: true }],
  ])("a TwoFactor row with verified=%s reads as %j", async (verified, twoFactor) => {
    const user = await createUser(`two-factor-${verified}@example.com`);
    await addCredentialAccount(user.id, HASH);
    await prisma.user.update({ where: { id: user.id }, data: { twoFactorEnabled: verified } });
    await prisma.twoFactor.create({
      data: { userId: user.id, secret: "encrypted-secret", backupCodes: "encrypted-codes", verified },
    });

    await expect(getTwoFactorAccount(user.id)).resolves.toMatchObject({
      hasPassword: true,
      twoFactorEnabled: verified,
      twoFactor,
    });
  });
});
