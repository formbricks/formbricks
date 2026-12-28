import {
  ATTACKER_PASSWORD,
  FULL_ORGANIZATION_ACCESS,
  VICTIM_EMAIL,
  createRecoverySession,
  enrollTwoFactor,
  markApiKeysAsJustUsed,
  runRecovery,
  seedSquatterAccount,
  sessionTokenCookie,
  signIn,
} from "./__mocks__/sso-recovery-integration-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { WEBAPP_URL } from "@/lib/constants";
import { auth } from "@/modules/auth/lib/auth";
import { getSessionTokenFromCookieHeader } from "@/modules/auth/lib/session-cookie";
import { sendPasswordResetLinkEmail } from "@/modules/email";
import {
  createApiKey,
  deleteApiKey,
  getApiKeyWithPermissions,
} from "@/modules/organization/settings/api-keys/lib/api-key";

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
