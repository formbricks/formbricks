import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  BASE_URL,
  ORIGIN,
  REDIRECT_URI,
  authorize,
  consent,
  createUser,
  grant,
  handle,
  registerClient,
  signIn,
} from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { auth } from "@/modules/auth/lib/auth";
import { MCP_OAUTH_SCOPES, getMcpResourceUrl } from "@/modules/auth/lib/oauth-urls";
import { redisSecondaryStorage } from "@/modules/auth/lib/secondary-storage";
import { revokeUserSessionsExcept } from "@/modules/auth/lib/session-revocation";
import { sendPasswordResetLinkEmail } from "@/modules/email";

/**
 * GHSA-fvxx-76fc-893x, the part Better Auth 1.7.29 leaves open: the OAuth provider resolves the browser's
 * session with `getSessionFromCtx`, which trusts a still-valid `session_data` cookie (`cookieCache`, 5 min)
 * without asking Redis or Postgres. A session revoked in both stores could still mint an authorization
 * code, and a grant outlives the session. `oauthGrantReadsSessionStoreBeforeHandler` strips that cookie
 * from the three routes that mint one, so they read the store.
 */
const EMAIL = "revoked-authorize@example.com";
const PASSWORD = "Revoked-Authorize-Passw0rd!";
const SCOPE = "surveys:read offline_access";

/** The code an authorize or consent response hands back, wherever it put the redirect. */
const codeIn = async (response: Response): Promise<string | null> => {
  const body = await response.text();
  const json = body.startsWith("{") ? (JSON.parse(body) as { url?: string }) : {};
  for (const url of [response.headers.get("location"), json.url]) {
    const code = url ? new URL(url, BASE_URL).searchParams.get("code") : null;
    if (code) return code;
  }
  return null;
};

/** A signed-in user holding the whole cookie jar, `session_data` included, who has consented once. */
const signedInConsentedUser = async () => {
  await createUser(EMAIL, PASSWORD, "Revoked Authorize");
  const { cookie, userId } = await signIn(EMAIL, PASSWORD);
  // The premise: without the cache cookie this test would pass for the wrong reason.
  expect(cookie).toContain("session_data");
  const clientId = await registerClient("MCP client");
  await grant(cookie, clientId, SCOPE);
  return { cookie, userId, clientId };
};

/**
 * A pending authorization the way the login page holds it: `/oauth2/authorize` while signed out answers with
 * a redirect to sign in, carrying the signed query that `/oauth2/continue` later resumes.
 */
const pendingAuthorization = async (clientId: string): Promise<string> => {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: getMcpResourceUrl(),
    state: "state",
  });
  const response = await handle(`/oauth2/authorize?${query}`, { headers: { accept: "text/html" } });
  const login = new URL(response.headers.get("location") ?? "", BASE_URL);
  expect(login.pathname).toBe("/auth/login");
  return login.search.slice(1);
};

const continueAuthorization = (cookie: string, signedQuery: string) =>
  handle("/oauth2/continue", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", cookie, origin: ORIGIN },
    body: JSON.stringify({ selected: true, oauth_query: signedQuery }),
  });

beforeEach(async () => {
  await resetDb();
  await prisma.oauthResource.createMany({
    data: [{ identifier: getMcpResourceUrl(), name: "Formbricks MCP", allowedScopes: [...MCP_OAUTH_SCOPES] }],
    skipDuplicates: true,
  });
});

describe("OAuth authorization with a revoked session (real Postgres and Valkey)", () => {
  test("a live session with a prior consent still gets its authorization code", async () => {
    const { cookie, clientId } = await signedInConsentedUser();

    const { target } = await authorize(cookie, clientId, SCOPE);

    expect(target.searchParams.get("code")).toBeTruthy();
    expect(target.origin + target.pathname).toBe(REDIRECT_URI);
  });

  test("/oauth2/authorize sends a revoked session to sign in instead of minting a code", async () => {
    const { cookie, userId, clientId } = await signedInConsentedUser();
    await revokeUserSessionsExcept({ userId });
    expect(await prisma.session.count()).toBe(0);

    const { target } = await authorize(cookie, clientId, SCOPE);

    expect(target.searchParams.get("code")).toBeNull();
    expect(target.pathname).toBe("/auth/login");
  });

  test("a cache cookie written with whitespace before the = does not get past the hook", async () => {
    const { cookie, userId, clientId } = await signedInConsentedUser();
    // Both of Better Auth's cookie parsers trim the name, so this is still the cache cookie to them.
    const spaced = cookie.replace(/(session_data(?:\.\d+)?)=/g, "$1 =");
    expect(spaced).not.toBe(cookie);
    await revokeUserSessionsExcept({ userId });

    const { target } = await authorize(spaced, clientId, SCOPE);

    expect(target.searchParams.get("code")).toBeNull();
    expect(target.pathname).toBe("/auth/login");
  });

  test("/oauth2/continue resumes a pending authorization for a live session, and not for a revoked one", async () => {
    const { cookie, userId, clientId } = await signedInConsentedUser();
    const signedQuery = await pendingAuthorization(clientId);

    expect(await codeIn(await continueAuthorization(cookie, signedQuery))).toBeTruthy();

    await revokeUserSessionsExcept({ userId });

    expect(await codeIn(await continueAuthorization(cookie, signedQuery))).toBeNull();
  });

  test("/oauth2/update-consent does not widen a stored consent for a revoked session", async () => {
    const { cookie, userId } = await signedInConsentedUser();
    const stored = await prisma.oauthConsent.findFirstOrThrow({ where: { userId } });
    await revokeUserSessionsExcept({ userId });

    const response = await handle("/oauth2/update-consent", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ id: stored.id, update: { scopes: ["surveys:read", "surveys:write"] } }),
    });

    expect(response.status).toBe(401);
    expect((await prisma.oauthConsent.findUniqueOrThrow({ where: { id: stored.id } })).scopes).toEqual(
      stored.scopes
    );
  });

  test("/oauth2/consent does not turn a revoked session's approval into a code", async () => {
    const { cookie, userId } = await signedInConsentedUser();
    const freshClientId = await registerClient("Second MCP client");
    const { target } = await authorize(cookie, freshClientId, SCOPE);
    expect(target.pathname).toBe("/account/authorize");
    await revokeUserSessionsExcept({ userId });

    const response = await consent(cookie, target, { accept: true });

    expect(await codeIn(response)).toBeNull();
    expect(await prisma.oauthConsent.count({ where: { clientId: freshClientId } })).toBe(0);
  });
});

/**
 * ENG-7687: a revocation whose Redis step failed. The session rows are gone but Redis still holds the
 * session, and Better Auth's `findSession` serves it from there. The grant-minting routes must require the
 * Postgres row as well, the check `getSession` makes on every request.
 */
describe("OAuth authorization with a session whose row is gone but whose Redis entry survived (ENG-7687)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The state a failed cache cleanup leaves: rows deleted, the Redis entries and the revoked-before marker not. */
  const strandInRedis = async (userId: string, cookie: string) => {
    await prisma.session.deleteMany({ where: { userId } });
    // The premise: Better Auth itself still serves the session from the store, past the cookie cache.
    expect(
      await auth.api.getSession({ headers: new Headers({ cookie }), query: { disableCookieCache: true } })
    ).not.toBeNull();
  };

  test("/oauth2/authorize sends it to sign in instead of minting a code", async () => {
    const { cookie, userId, clientId } = await signedInConsentedUser();
    await strandInRedis(userId, cookie);

    const { target } = await authorize(cookie, clientId, SCOPE);

    expect(target.searchParams.get("code")).toBeNull();
    expect(target.pathname).toBe("/auth/login");
  });

  test("/oauth2/continue does not resume a pending authorization for it", async () => {
    const { cookie, userId, clientId } = await signedInConsentedUser();
    const signedQuery = await pendingAuthorization(clientId);
    await strandInRedis(userId, cookie);

    expect(await codeIn(await continueAuthorization(cookie, signedQuery))).toBeNull();
  });

  test("/oauth2/consent does not turn its approval into a code", async () => {
    const { cookie, userId } = await signedInConsentedUser();
    const freshClientId = await registerClient("Second MCP client");
    const { target } = await authorize(cookie, freshClientId, SCOPE);
    expect(target.pathname).toBe("/account/authorize");
    await strandInRedis(userId, cookie);

    const response = await consent(cookie, target, { accept: true });

    expect(await codeIn(response)).toBeNull();
    expect(await prisma.oauthConsent.count({ where: { clientId: freshClientId } })).toBe(0);
  });

  test.each([
    ["whitespace before the =", (cookie: string) => cookie.replace(/(session_token)=/, "$1 =")],
    ["a quoted value", (cookie: string) => cookie.replace(/(session_token)=([^;]+)/, '$1="$2"')],
  ])("/oauth2/authorize refuses it when the header is written by hand with %s", async (_, rewrite) => {
    const { cookie, userId, clientId } = await signedInConsentedUser();
    await strandInRedis(userId, cookie);
    const handWritten = rewrite(cookie);
    expect(handWritten).not.toBe(cookie);
    // The premise: Better Auth itself still reads the session from the hand-written header.
    expect(
      await auth.api.getSession({
        headers: new Headers({ cookie: handWritten }),
        query: { disableCookieCache: true },
      })
    ).not.toBeNull();

    const { target } = await authorize(handWritten, clientId, SCOPE);

    expect(target.searchParams.get("code")).toBeNull();
  });

  test("/oauth2/update-consent does not widen a stored consent for it", async () => {
    const { cookie, userId } = await signedInConsentedUser();
    const stored = await prisma.oauthConsent.findFirstOrThrow({ where: { userId } });
    await strandInRedis(userId, cookie);

    const response = await handle("/oauth2/update-consent", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ id: stored.id, update: { scopes: ["surveys:read", "surveys:write"] } }),
    });

    expect(response.status).toBe(401);
    expect((await prisma.oauthConsent.findUniqueOrThrow({ where: { id: stored.id } })).scopes).toEqual(
      stored.scopes
    );
  });

  test("after a password reset whose cache cleanup failed, the old session mints no code", async () => {
    const { cookie, userId, clientId } = await signedInConsentedUser();
    vi.mocked(sendPasswordResetLinkEmail).mockClear();
    await auth.api.requestPasswordReset({ body: { email: EMAIL } });
    const link = vi.mocked(sendPasswordResetLinkEmail).mock.calls[0]?.[0]?.verifyLink;
    const resetToken = link ? new URL(link).pathname.split("/").filter(Boolean).pop() : undefined;
    expect(resetToken).toBeTruthy();
    const realSet = redisSecondaryStorage.set.bind(redisSecondaryStorage);
    vi.spyOn(redisSecondaryStorage, "set").mockImplementation(async (key, value, ttl) => {
      if (key.startsWith("revoked-sessions-before-")) throw new Error("Socket closed unexpectedly");
      return realSet(key, value, ttl);
    });

    await expect(
      auth.api.resetPassword({
        body: { token: resetToken, newPassword: "Fresh-unique-passphrase-9" },
      })
    ).rejects.toThrow("Socket closed unexpectedly");
    expect(await prisma.session.count({ where: { userId } })).toBe(0);

    const { target } = await authorize(cookie, clientId, SCOPE);

    expect(target.searchParams.get("code")).toBeNull();
    expect(target.pathname).toBe("/auth/login");
  });
});
