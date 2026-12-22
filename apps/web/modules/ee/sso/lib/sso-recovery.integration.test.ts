import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { ENCRYPTION_KEY, WEBAPP_URL } from "@/lib/constants";
import { symmetricEncrypt } from "@/lib/crypto";
import { auth } from "@/modules/auth/lib/auth";
import { getSessionTokenFromCookieHeader } from "@/modules/auth/lib/session-cookie";
import { createSsoRecoveryIntent } from "@/modules/ee/sso/lib/recovery-intent";
import { createSsoRecoveryProof } from "@/modules/ee/sso/lib/recovery-proof";
import { completeSsoRecovery } from "@/modules/ee/sso/lib/sso-recovery";
import { sendPasswordResetLinkEmail } from "@/modules/email";
import {
  createApiKey,
  deleteApiKey,
  getApiKeyWithPermissions,
} from "@/modules/organization/settings/api-keys/lib/api-key";

// Completing a recovery queues its notice with `after()`, which throws outside a request.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

/**
 * The real red-green proof for ENG-2557, against real Postgres and real Redis.
 *
 * The bug was invisible to the unit suite for a reason worth restating: the control looked present, wrote
 * to `User.password` / `User.twoFactorSecret`, and asserted exactly that — but ENG-1054 had moved both
 * factors elsewhere, so it stripped nothing. Only a test that drives Better Auth's own sign-in against a
 * real database can tell "the password is gone" from "we nulled a column nobody reads".
 *
 * Every security assertion here therefore goes through `auth.api.*` rather than reading columns.
 */

// EMAIL_VERIFICATION_DISABLED differs between environments — `0` in a dev `.env`, `1` in the `.env.example`
// CI copies — and `auth.ts` turns it into `requireEmailVerification` at import time. Pinning it keeps this
// file identical everywhere, and `1` is deliberately the *vulnerable* posture: it is what lets an account
// with an unproven address hold a live session, which is the state the session sweep exists for.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  EMAIL_VERIFICATION_DISABLED: true,
  // A dev `.env` ships PASSWORD_RESET_DISABLED=1 (CI's fixups flip it); the lockout test below drives a
  // real reset, so pin it open.
  PASSWORD_RESET_DISABLED: false,
}));

// Fires inside setImmediate and calls getClientIpFromHeaders() outside a request scope.
vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>()),
  queueAuditEventBackground: vi.fn().mockResolvedValue(undefined),
}));

const ATTACKER_PASSWORD = "Passw0rd!squatter";
const VICTIM_EMAIL = "victim@example.com";
/** The widest key a squatter can mint: read and write on the whole organization. */
const FULL_ORGANIZATION_ACCESS = { organizationAccess: { accessControl: { read: true, write: true } } };

/**
 * `getApiKeyWithPermissions` refreshes `lastUsedAt` fire-and-forget whenever it is null or older than
 * 30s. Left alone, that write lands after the key has been deleted below and logs a P2025 that reads
 * like a test failure. Marking the keys as just used makes the lookup skip the write entirely.
 */
const markApiKeysAsJustUsed = (organizationId: string) =>
  prisma.apiKey.updateMany({ where: { organizationId }, data: { lastUsedAt: new Date() } });

/**
 * Only the session-token cookie from a sign-in response, deliberately dropping `session_data`: with
 * `cookieCache` enabled, `getSession` serves a still-valid `session_data` cookie straight from its
 * signature without consulting Redis or Postgres. Carrying it along would make every revocation
 * assertion below pass OR fail for the wrong reason — the cache window (5 min) is a documented residual
 * of any revocation here, `revokeSessionsOnPasswordReset` included, not something these tests can bind.
 */
const sessionTokenCookie = (response: Response): string => {
  const cookie = response.headers
    .getSetCookie()
    .map((setCookie) => setCookie.split(";")[0])
    .find((pair) => pair.startsWith("formbricks.session_token="));
  expect(cookie).toBeTruthy();
  return cookie!;
};

const signIn = (password: string): Promise<Response> =>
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
const seedSquatterAccount = async () => {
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
const enrollTwoFactor = async (userId: string) => {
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
const createRecoverySession = async (userId: string): Promise<string> => {
  const ctx = await auth.$context;
  const session = await ctx.internalAdapter.createSession(userId, false);
  return session.token;
};

const runRecovery = async (user: { id: string; email: string }, sessionToken: string) => {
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

beforeEach(async () => {
  await resetDb();
  vi.mocked(sendPasswordResetLinkEmail).mockClear();
});

describe("SSO recovery strips the live local auth factors (real Postgres + Redis)", () => {
  test("the squatter's password no longer authenticates after the address is proven", async () => {
    const user = await seedSquatterAccount();

    // Anti-vacuity: the password genuinely signs in before recovery. Without this the assertion below
    // can pass because the fixture silently failed — the exact failure mode that let this ship.
    expect((await signIn(ATTACKER_PASSWORD)).status).toBe(200);
    // Test-only cleanup of the precondition session's row, so this test asserts only the password strip
    // and stays green even if the session sweep were to regress (it has its own tests below).
    await prisma.session.deleteMany({});

    await runRecovery(user, await createRecoverySession(user.id));

    // Pre-fix this was 200: the strip nulled `User.password` while the live hash sat on `Account`.
    expect((await signIn(ATTACKER_PASSWORD)).status).toBe(401);
    // A rejection alone can be right for the wrong reason, so also check nothing was minted: the
    // recovery session must be the only one that exists.
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
  });

  test("the 2FA enrolment does not survive on an account that changed hands", async () => {
    const user = await seedSquatterAccount();
    await enrollTwoFactor(user.id);

    await runRecovery(user, await createRecoverySession(user.id));

    // Pre-fix this was 1. Dormant rather than exploitable (Better Auth gates its challenge on
    // `user.twoFactorEnabled`, which the legacy update already cleared), but a stale TOTP secret and
    // backup codes must not outlive the handover.
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(0);
    // The legacy columns stay null too: the verify hooks' fallback
    // (`legacy-two-factor-copy.ts`) inserts a `TwoFactor` row from them, so leaving them set would re-arm the
    // factor.
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.twoFactorEnabled).toBe(false);
    expect(after.twoFactorSecret).toBeNull();
    expect(after.backupCodes).toBeNull();
  });

  test("a session the squatter was holding stops resolving, in both session stores", async () => {
    const user = await seedSquatterAccount();
    const squatterCookie = sessionTokenCookie(await signIn(ATTACKER_PASSWORD));
    expect(await auth.api.getSession({ headers: { cookie: squatterCookie } })).not.toBeNull();

    await runRecovery(user, await createRecoverySession(user.id));

    // `getSession` reads Redis first, so this is the assertion a raw `prisma.session.deleteMany()` would
    // fail: it would clear the row and leave the session perfectly valid here.
    expect(await auth.api.getSession({ headers: { cookie: squatterCookie } })).toBeNull();
  });

  /**
   * Binds the seam the route relies on and nothing else exercises live: `route.ts` derives
   * `keepSessionToken` from the request cookie via `getSessionTokenFromCookieHeader`, and the sweep
   * compares it against `Session.sessionToken` rows. Better Auth signs its cookie as
   * `token.signature` — if the helper ever returned the signed form (or the secret resolution drifted
   * from auth.ts's), the filter would match nothing and recovery would sign its own caller out.
   */
  test("the route's cookie-derived keep-token matches the stored session token", async () => {
    const user = await seedSquatterAccount();
    const cookie = sessionTokenCookie(await signIn(ATTACKER_PASSWORD));

    const keepToken = getSessionTokenFromCookieHeader(cookie);

    expect(keepToken).toBeTruthy();
    const stored = await prisma.session.findMany({
      where: { userId: user.id },
      select: { sessionToken: true },
    });
    expect(stored.map((row) => row.sessionToken)).toContain(keepToken);
  });

  test("the recovering user's own session is spared, so the redirect stays signed in", async () => {
    const user = await seedSquatterAccount();
    await signIn(ATTACKER_PASSWORD); // a second session, to be swept
    const recoverySessionToken = await createRecoverySession(user.id);

    await runRecovery(user, recoverySessionToken);

    const remaining = await prisma.session.findMany({ where: { userId: user.id } });
    expect(remaining.map((session) => session.sessionToken)).toEqual([recoverySessionToken]);
  });

  /**
   * The refresh token is the persistence that outlives every session: `oauthProvider` is registered
   * unconditionally with open dynamic client registration and a 30-day refresh lifetime, and both token
   * tables' `session` FK is `onDelete: SetNull`, so sweeping sessions blanks the liveness check instead
   * of failing it. Revoking is the only thing that stops it, and `handleRefreshTokenGrant` reads
   * `revoked`, so this asserts a value the grant path genuinely consults.
   *
   * Access tokens are deliberately NOT asserted here. Our config sets `resources` and never sets
   * `disableJwtPlugin`, so every access token is a self-contained JWT that is signed and never
   * persisted, and `/api/mcp` verifies bearers against JWKS without reading the table. Seeding a row
   * production never writes and asserting its column would be exactly the "assert a column nothing
   * reads" mistake this whole file exists to catch. The 15-minute JWT residual is called out in the
   * strip's docblock and in the PR's open gaps instead.
   */
  test("the refresh token and consent do not survive recovery", async () => {
    const user = await seedSquatterAccount();
    const client = await prisma.oauthClient.create({
      data: {
        clientId: "mcp-client-live-1",
        name: "smoke client",
        redirectUris: [`${WEBAPP_URL}/cb`],
        disabled: false,
      },
    });
    await prisma.oauthRefreshToken.create({
      data: {
        token: "refresh-token-live-1",
        clientId: client.clientId,
        userId: user.id,
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        createdAt: new Date(),
      },
    });
    // Consent is what lets `/authorize` skip the consent screen, so leaving it would let a
    // still-cookie-cached session mint a replacement refresh token and undo the revocation.
    await prisma.oauthConsent.create({
      data: {
        clientId: client.clientId,
        userId: user.id,
        scopes: ["openid"],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });

    await runRecovery(user, await createRecoverySession(user.id));

    const refreshed = await prisma.oauthRefreshToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(refreshed.revoked).not.toBeNull();
    expect(await prisma.oauthConsent.count({ where: { userId: user.id } })).toBe(0);
  });

  /**
   * ENG-2634. The one credential that outlived recovery entirely: a key is org-scoped with no expiry and
   * no session behind it, so after password, 2FA, sessions and OAuth grants had all died the squatter
   * kept reading and writing through the API. Asserted through the API auth path rather than a row count
   * — "the row is gone" and "the key no longer authenticates" are only the same fact when the lookup is
   * the one production uses.
   */
  test("an API key the squatter minted stops authenticating, and a colleague's key does not", async () => {
    const user = await seedSquatterAccount();
    const organization = await prisma.organization.create({ data: { name: "Squatted Org" } });
    const colleague = await prisma.user.create({
      data: { email: "colleague@example.com", name: "Colleague", emailVerified: true },
    });
    const { actualKey: squatterKey } = await createApiKey(organization.id, user.id, {
      label: "squatter",
      ...FULL_ORGANIZATION_ACCESS,
    });
    const { id: colleagueKeyId, actualKey: colleagueKey } = await createApiKey(
      organization.id,
      colleague.id,
      {
        label: "colleague",
        ...FULL_ORGANIZATION_ACCESS,
      }
    );
    await markApiKeysAsJustUsed(organization.id);
    // Anti-vacuity: the key genuinely authenticates before recovery.
    expect(await getApiKeyWithPermissions(squatterKey)).not.toBeNull();

    await runRecovery(user, await createRecoverySession(user.id));

    // Pre-fix this still resolved: nothing in the sweep touched `ApiKey`.
    expect(await getApiKeyWithPermissions(squatterKey)).toBeNull();
    // Narrow on purpose: the sweep is scoped to the keys this user created, not to every key on an
    // organization they reached, so a colleague sharing the organization keeps theirs.
    expect(await getApiKeyWithPermissions(colleagueKey)).not.toBeNull();

    // `createApiKey` projects into SpiceDB, which a local run shares with the dev stack and `resetDb`
    // never touches. Drop the survivor through the production path so its relationships go with it.
    await deleteApiKey(colleagueKeyId);
  });

  /**
   * Recovery flips `identityProvider` to the SSO provider and nothing ever flips it back, so without this
   * the fix would trade a takeover for a lockout: no password, and no way to ask for one.
   */
  test("a recovered user can still get a password back", async () => {
    const user = await seedSquatterAccount();
    await enrollTwoFactor(user.id);

    await runRecovery(user, await createRecoverySession(user.id));

    // The credential row survives with a null password — that row is what identifies them as a password
    // user to `POST /api/internal/password-reset-requests` after `identityProvider` has moved on.
    const credential = await prisma.account.findFirstOrThrow({
      where: { userId: user.id, provider: "credential" },
    });
    expect(credential.password).toBeNull();

    await auth.api.requestPasswordReset({
      body: { email: VICTIM_EMAIL, redirectTo: `${WEBAPP_URL}/auth/forgot-password/reset` },
    });
    const [{ verifyLink }] = vi.mocked(sendPasswordResetLinkEmail).mock.calls.at(-1)!;
    // Better Auth builds `${baseURL}/reset-password/${token}?callbackURL=…`, so the token is a path
    // segment — reading it as a query param yields null and the reset below would fail as unauthenticated.
    const token = new URL(verifyLink).pathname.split("/").pop();
    expect(token).toBeTruthy();

    const newPassword = "Passw0rd!rightful-owner";
    await auth.api.resetPassword({ body: { newPassword, token: token! } });

    // A 2FA challenge also answers 200, with no session cookie. Resolving the session the sign-in set is
    // what shows the new password alone signs the owner in.
    const resetSignIn = await signIn(newPassword);
    expect(resetSignIn.status).toBe(200);
    const resetSession = await auth.api.getSession({ headers: { cookie: sessionTokenCookie(resetSignIn) } });
    expect(resetSession?.user.id).toBe(user.id);
    expect((await signIn(ATTACKER_PASSWORD)).status).toBe(401);

    // The `TwoFactor` row is absent after the reset sign-in. No second factor is submitted, so this does
    // not exercise the verify hooks' fallback that would copy one back from the legacy `User` columns; the
    // guard on those columns is the direct assertions in "the 2FA enrolment does not survive on an
    // account that changed hands" above.
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(0);
  });

  test("an already-proven account keeps its password, sessions, 2FA and API keys", async () => {
    const user = await seedSquatterAccount();
    await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
    const organization = await prisma.organization.create({ data: { name: "Owner Org" } });
    const { id: ownerKeyId, actualKey: ownerKey } = await createApiKey(organization.id, user.id, {
      label: "owner",
      ...FULL_ORGANIZATION_ACCESS,
    });
    await markApiKeysAsJustUsed(organization.id);
    // Mint the owner's session BEFORE enrolling 2FA — after enrolment, `signIn` answers with a 2FA
    // challenge instead of a session cookie.
    const ownerCookie = sessionTokenCookie(await signIn(ATTACKER_PASSWORD));
    expect(await auth.api.getSession({ headers: { cookie: ownerCookie } })).not.toBeNull();
    await enrollTwoFactor(user.id);

    await runRecovery(user, await createRecoverySession(user.id));

    // Linking another provider to a legitimate account must not strip it or sign it out everywhere.
    // With 2FA enrolled, a correct password now yields the challenge (still 200; a stripped password
    // would 401 before the 2FA hook runs), so the 200 proves the credential survived.
    expect((await signIn(ATTACKER_PASSWORD)).status).toBe(200);
    expect(await auth.api.getSession({ headers: { cookie: ownerCookie } })).not.toBeNull();
    expect(await prisma.twoFactor.count({ where: { userId: user.id } })).toBe(1);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.twoFactorEnabled).toBe(true);
    expect(await getApiKeyWithPermissions(ownerKey)).not.toBeNull();
    await deleteApiKey(ownerKeyId); // shared local SpiceDB, see the squatter-key test above
  });
});
