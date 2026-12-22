import { expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ENCRYPTION_KEY, WEBAPP_URL } from "@/lib/constants";
import { symmetricEncrypt } from "@/lib/crypto";
import { auth } from "@/modules/auth/lib/auth";
import { createSsoRecoveryIntent } from "@/modules/ee/sso/lib/recovery-intent";
import { createSsoRecoveryProof } from "@/modules/ee/sso/lib/recovery-proof";
import { completeSsoRecovery } from "@/modules/ee/sso/lib/sso-recovery";

// Completing a recovery queues its notice with `after()`, which throws outside a request.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

// EMAIL_VERIFICATION_DISABLED differs between environments — `0` in a dev `.env`, `1` in the `.env.example`
// CI copies — and `auth.ts` turns it into `requireEmailVerification` at import time. Pinning it keeps this
// file identical everywhere, and `1` is deliberately the *vulnerable* posture: it is what lets an account
// with an unproven address hold a live session, which is the state the session sweep exists for.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  EMAIL_VERIFICATION_DISABLED: true,
  // A dev `.env` ships PASSWORD_RESET_DISABLED=1 (CI's fixups flip it); the lockout test drives a
  // real reset, so pin it open.
  PASSWORD_RESET_DISABLED: false,
}));

// Fires inside setImmediate and calls getClientIpFromHeaders() outside a request scope.
vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>()),
  queueAuditEventBackground: vi.fn().mockResolvedValue(undefined),
}));

export const ATTACKER_PASSWORD = "Passw0rd!squatter";
export const VICTIM_EMAIL = "victim@example.com";
/** The widest key a squatter can mint: read and write on the whole organization. */
export const FULL_ORGANIZATION_ACCESS = {
  organizationAccess: { accessControl: { read: true, write: true } },
};

/**
 * `getApiKeyWithPermissions` refreshes `lastUsedAt` fire-and-forget whenever it is null or older than
 * 30s. Left alone, that write lands after the key has been deleted below and logs a P2025 that reads
 * like a test failure. Marking the keys as just used makes the lookup skip the write entirely.
 */
export const markApiKeysAsJustUsed = (organizationId: string) =>
  prisma.apiKey.updateMany({ where: { organizationId }, data: { lastUsedAt: new Date() } });

/**
 * Only the session-token cookie from a sign-in response, deliberately dropping `session_data`: with
 * `cookieCache` enabled, `getSession` serves a still-valid `session_data` cookie straight from its
 * signature without consulting Redis or Postgres. Carrying it along would make every revocation
 * assertion below pass OR fail for the wrong reason — the cache window (5 min) is a documented residual
 * of any revocation here, `revokeSessionsOnPasswordReset` included, not something these tests can bind.
 */
export const sessionTokenCookie = (response: Response): string => {
  const cookie = response.headers
    .getSetCookie()
    .map((setCookie) => setCookie.split(";")[0])
    .find((pair) => pair.startsWith("formbricks.session_token="));
  expect(cookie).toBeTruthy();
  return cookie!;
};

export const signIn = (password: string): Promise<Response> =>
  auth.api.signInEmail({ body: { email: VICTIM_EMAIL, password }, asResponse: true });

/**
 * The squatter's starting state: an account on someone else's address, with a working password and an
 * unproven email. Built through `signUpEmail` rather than by hand on purpose — 1.7 filters
 * `findCredentialAccount` on `issuer`, so a hand-seeded credential row would reject a *correct* password
 * and every assertion below would pass for the wrong reason.
 *
 * Deliberately does NOT enrol 2FA: for a `twoFactorEnabled` user Better Auth's sign-in hook deletes the
 * just-minted session and answers with a challenge instead, so any test that needs a real session cookie
 * from `signIn` must enrol 2FA only AFTER minting it (`enrollTwoFactor` below).
 */
export const seedSquatterAccount = async () => {
  await auth.api.signUpEmail({
    body: { email: VICTIM_EMAIL, password: ATTACKER_PASSWORD, name: "Squatter" },
    asResponse: true,
  });
  const user = await prisma.user.findUniqueOrThrow({ where: { email: VICTIM_EMAIL } });
  expect(user.emailVerified).toBe(false);

  return user;
};

/**
 * A 2FA enrolment in both stores, the shape `enableTwoFactorAuth` leaves behind. The `TwoFactor` row's
 * contents never need to verify (assertions only count rows). The legacy columns hold real ciphertext so
 * the fixture is the state production leaves, but no test here submits a second factor, so the verify
 * hooks' fallback that copies them into a missing row never runs: what disarms it is checked on the
 * columns themselves.
 */
export const enrollTwoFactor = async (userId: string) => {
  await prisma.twoFactor.create({
    data: { userId, secret: "encrypted-secret", backupCodes: "encrypted-backup-codes" },
  });
  await prisma.user.update({
    where: { id: userId },
    data: {
      twoFactorEnabled: true,
      twoFactorSecret: symmetricEncrypt("JBSWY3DPEHPK3PXP", ENCRYPTION_KEY),
      backupCodes: symmetricEncrypt(JSON.stringify(["aaaaabbbbb", "cccccddddd"]), ENCRYPTION_KEY),
    },
  });
};

/** The session the recovery link mints, which completion runs on and the sweep must spare. */
export const createRecoverySession = async (userId: string): Promise<string> => {
  const ctx = await auth.$context;
  const session = await ctx.internalAdapter.createSession(userId, false);
  return session.token;
};

export const runRecovery = async (user: { id: string; email: string }, sessionToken: string) => {
  // Through the real store against the real Redis, not a hand-built token: the intent lives there now
  // (ENG-2783), so anything else would exercise a shape production never produces.
  const stateId = await createSsoRecoveryIntent({
    userId: user.id,
    email: user.email,
    provider: "google",
    providerAccountId: "google-sub-recovery-1",
    callbackUrl: WEBAPP_URL,
  });

  return completeSsoRecovery({
    stateId,
    // From the browser that opened the emailed link (ENG-7310).
    recoveryProof: createSsoRecoveryProof(user.id, stateId),
    sessionUserId: user.id,
    sessionToken,
  });
};
