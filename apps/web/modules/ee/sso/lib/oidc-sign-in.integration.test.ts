import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { BootstrapAdminMarker } from "@formbricks/database/prisma";
import { flushAfter } from "@/integration/after";
import { type TOidcProvider, startOidcProvider } from "@/integration/oidc-provider";
import { resetDb } from "@/integration/reset-db";
import { applySetCookies } from "@/integration/set-cookies";
import { canonicalAccountIssuer } from "@/modules/ee/sso/lib/constants";

/**
 * ENG-2445: a real generic-OIDC sign-in, end to end through the Formbricks auth route, for a user whose
 * provider account already exists. Until this file no test completed an SSO handshake: the provider
 * tests stop at the config objects, so a Better Auth upgrade that changes the callback path, the account
 * lookup or the id_token check could only be verified by hand on staging.
 *
 * Everything on the Formbricks side is real: the `[...all]` route with its legacy-callback mapping, Better
 * Auth with its discovery, state, PKCE, nonce and id_token verification, our hooks, Postgres and Redis.
 * The identity provider is integration/oidc-provider.ts on a loopback port, and the browser is a cookie
 * jar that follows the redirects. Only the license is faked, the same way as the other SSO integration
 * tests: the per-callback SSO gate still runs, with its license check stubbed.
 */

const idp = vi.hoisted(() => ({ issuer: "", clientId: "", clientSecret: "" }));

// Read lazily: the route is imported only after the provider is listening, so these hold its values when
// `@/lib/constants` is first evaluated and the `openid` provider is registered.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  ENTERPRISE_LICENSE_KEY: "integration-license",
  OIDC_OAUTH_ENABLED: true,
  OIDC_ISSUER: idp.issuer,
  OIDC_CLIENT_ID: idp.clientId,
  OIDC_CLIENT_SECRET: idp.clientSecret,
}));

// The SSO license gate (`ssoLicenseGateBefore`) re-checks the feature on every callback.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsSsoEnabled: vi.fn().mockResolvedValue(true),
}));

// The setup-token suite below claims a fresh instance; the harness turns the token off for everyone else.
vi.unmock("@/lib/instance/setup-token");
// Set rather than inherited: a developer's `.env` may carry any of these, and each changes that rule.
vi.hoisted(() => {
  process.env.IS_FORMBRICKS_CLOUD = "0";
  process.env.E2E_TESTING = "0";
  process.env.SETUP_TOKEN = "";
});

// Creating a user reads the request's locale and attribution cookie, and this suite has no Next request.
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined, getAll: () => [] }),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

const PINNED_CALLBACK_PATH = "/api/auth/oauth2/callback/openid";
const SUBJECT = { sub: "oidc-subject-1234", email: "existing@example.com", name: "Existing User" };

type TRouteHandler = (request: Request) => Promise<Response>;

let provider: TOidcProvider;
let GET: TRouteHandler;
let POST: TRouteHandler;
let deleteSessions: (userId: string) => Promise<void>;
let seededUserId: string | undefined;
// Derived from the configured app URL (AUTH_URL / WEBAPP_URL), as the app derives them, so the suite
// passes on any stack, not only on http://localhost:3000.
let appOrigin: string;
let pinnedCallbackUrl: string;

beforeAll(async () => {
  provider = await startOidcProvider();
  Object.assign(idp, {
    issuer: provider.issuer,
    clientId: provider.clientId,
    clientSecret: provider.clientSecret,
  });
  // Guards the lazy read above: if anything loaded the constants before the provider was listening, the
  // `openid` provider would register with an empty issuer and every assertion below would be about nothing.
  const { OIDC_ISSUER, OIDC_OAUTH_ENABLED } = await import("@/lib/constants");
  if (OIDC_ISSUER !== provider.issuer || !OIDC_OAUTH_ENABLED) {
    throw new Error(
      `openid provider not registered against the loopback IdP (OIDC_ISSUER=${String(OIDC_ISSUER)}, OIDC_OAUTH_ENABLED=${String(OIDC_OAUTH_ENABLED)})`
    );
  }
  const { getSsoCallbackUrl } = await import("@/modules/auth/lib/oauth-urls");
  pinnedCallbackUrl = getSsoCallbackUrl("openid");
  appOrigin = new URL(pinnedCallbackUrl).origin;
  const route = await import("@/app/api/auth/[...all]/route");
  GET = route.GET;
  POST = route.POST;
  const { auth } = await import("@/modules/auth/lib/auth");
  const context = await auth.$context;
  deleteSessions = (userId) => context.internalAdapter.deleteUserSessions(userId);
});

afterAll(async () => {
  await provider?.close();
});

beforeEach(async () => {
  await resetDb();
  provider.reset();
  provider.setSubject(SUBJECT);
  seededUserId = undefined;
});

// Cleans up after itself as well as before: the next suite in this serial run shares the database and Redis.
afterEach(async () => {
  await flushAfter();
  // Sessions live in Redis as well as Postgres, and resetDb only clears Postgres.
  if (seededUserId) await deleteSessions(seededUserId);
  await resetDb();
});

/**
 * A user who signed in with this IdP before, in the current account schema. `issuer` is what a row may
 * carry: the canonical value our `account.create.before` hook still writes for a 1.7.0 rollback, or none,
 * as on a row written by a pod that did not set it. Better Auth 1.7.7+ must find the account by
 * `(provider, providerAccountId)` either way (ENG-3880).
 */
const seedExistingSsoUser = async (issuer: string | null): Promise<string> => {
  const user = await prisma.user.create({
    data: {
      email: SUBJECT.email,
      name: SUBJECT.name,
      emailVerified: true,
      identityProvider: "openid",
      identityProviderAccountId: SUBJECT.sub,
      accounts: {
        create: {
          type: "oauth",
          provider: "openid",
          providerAccountId: SUBJECT.sub,
          issuer,
        },
      },
    },
  });
  return user.id;
};

/** Up to the way back from the IdP: the callback URL it sends the browser to, not opened yet. */
const startSignIn = async (initialCookie = "") => {
  let cookie = initialCookie;
  const start = await POST(
    new Request(`${appOrigin}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: appOrigin, cookie },
      body: JSON.stringify({ provider: "openid", callbackURL: "/", errorCallbackURL: "/auth/login" }),
    })
  );
  expect(start.status).toBe(200);
  cookie = applySetCookies(cookie, start.headers);
  const { url: authorizationUrl } = (await start.json()) as { url: string };
  expect(new URL(authorizationUrl).origin).toBe(provider.issuer);

  // The IdP has no login screen: it signs the configured subject in and redirects straight back.
  const atIdp = await fetch(authorizationUrl, { redirect: "manual" });
  expect(atIdp.status).toBe(302);
  return { callbackUrl: new URL(atIdp.headers.get("location") ?? ""), cookie };
};

/** A browser: one cookie jar, and every hop it takes, IdP and app alike. */
const signInThroughBrowser = async (initialCookie = "") => {
  const started = await startSignIn(initialCookie);
  const { callbackUrl } = started;
  let { cookie } = started;

  // The IdP sends the browser to the URL it was given, which must be the pinned one; the route maps it
  // onto Better Auth's handler path.
  const callback = await GET(new Request(callbackUrl, { headers: { cookie } }));
  cookie = applySetCookies(cookie, callback.headers);
  return { callbackUrl, callback, cookie };
};

const getSession = async (cookie: string) => {
  const response = await GET(new Request(`${appOrigin}/api/auth/get-session`, { headers: { cookie } }));
  expect(response.status).toBe(200);
  return (await response.json()) as { user?: { id: string; email: string } } | null;
};

describe("generic OIDC sign-in for an existing linked user (ENG-2445)", () => {
  test.each([
    ["with the canonical Account.issuer", canonicalAccountIssuer("openid")],
    ["with no Account.issuer", null],
  ])("signs the original user in through a real authorization-code exchange, %s", async (_label, issuer) => {
    seededUserId = await seedExistingSsoUser(issuer);

    const { callbackUrl, callback, cookie } = await signInThroughBrowser();

    // The pinned URL is what the IdP saw on both legs, and what the browser came back to.
    expect(provider.redirectUris()).toEqual({
      authorize: [pinnedCallbackUrl],
      token: [pinnedCallbackUrl],
    });
    expect(callbackUrl.pathname).toBe(PINNED_CALLBACK_PATH);
    expect(provider.exchangedCodes()).toBe(1);

    // A redirect alone proves too little: it must land on the callbackURL, carrying a session.
    expect(callback.status).toBe(302);
    const location = new URL(callback.headers.get("location") ?? "", appOrigin);
    expect(location.searchParams.get("error")).toBeNull();
    expect(location.pathname).toBe("/");
    expect(cookie).toMatch(/session_token=/);

    // The cookie authenticates the original user on the next request.
    const session = await getSession(cookie);
    expect(session?.user?.id).toBe(seededUserId);
    expect(session?.user?.email).toBe(SUBJECT.email);

    // Matched the existing account rather than creating a second user or account.
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.account.findMany({ select: { userId: true, provider: true } })).toEqual([
      { userId: seededUserId, provider: "openid" },
    ]);
    expect(await prisma.session.count({ where: { userId: seededUserId } })).toBe(1);
  });

  test("refuses an id_token the provider's JWKS does not sign, and creates no session", async () => {
    seededUserId = await seedExistingSsoUser(canonicalAccountIssuer("openid"));
    provider.setTokenResponseMode("foreign-signature");

    const { callback, cookie } = await signInThroughBrowser();

    // The handshake reached the token exchange, so it is the id_token check that refused it.
    expect(provider.exchangedCodes()).toBe(1);
    expect(callback.status).toBe(302);
    expect(
      new URL(callback.headers.get("location") ?? "", appOrigin).searchParams.get("error")
    ).not.toBeNull();
    expect(cookie).not.toMatch(/session_token=/);
    expect(await getSession(cookie)).toBeNull();
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.account.count()).toBe(1);
  });
});

describe("claiming a fresh instance over SSO (ENG-7531)", () => {
  const enterSetupToken = async (): Promise<string> => {
    const { ensureGeneratedSetupToken } = await import("@/lib/instance/setup-token");
    const { SETUP_PROOF_COOKIE_NAME, exchangeSetupTokenForProof } =
      await import("@/modules/auth/lib/setup-authorization");
    const proof = await exchangeSetupTokenForProof(await ensureGeneratedSetupToken());
    return `${SETUP_PROOF_COOKIE_NAME}=${String(proof)}`;
  };

  test("creates the administrator in the browser that entered the setup token", async () => {
    const { callback } = await signInThroughBrowser(await enterSetupToken());

    expect(new URL(callback.headers.get("location") ?? "", appOrigin).searchParams.get("error")).toBeNull();
    const user = await prisma.user.findFirstOrThrow();
    seededUserId = user.id;
    expect(user.email).toBe(SUBJECT.email);
    expect(user.isBootstrapAdmin).toBe(BootstrapAdminMarker.bootstrapAdmin);
    expect(await prisma.instanceSetupToken.count()).toBe(0);
  });

  test("sends a browser without the token to the page that asks for it", async () => {
    await enterSetupToken();

    const { callback } = await signInThroughBrowser();

    const location = new URL(callback.headers.get("location") ?? "", appOrigin);
    expect(location.pathname).toBe("/setup/signup");
    expect(location.searchParams.get("error")).toBe("setup_token_required");
    expect(await prisma.user.count()).toBe(0);
  });

  test("refuses a sign-in someone else started, opened in the browser that entered the token", async () => {
    const ownerCookie = await enterSetupToken();
    // Someone else's sign-in up to the callback, whose state cookie then ends up in the owner's browser.
    const { callbackUrl, cookie } = await startSignIn();

    const callback = await GET(
      new Request(callbackUrl, { headers: { cookie: `${cookie}; ${ownerCookie}` } })
    );

    expect(callback.headers.get("location")).toContain("error=setup_token_required");
    expect(provider.exchangedCodes()).toBe(1);
    expect(await prisma.user.count()).toBe(0);
  });
});
