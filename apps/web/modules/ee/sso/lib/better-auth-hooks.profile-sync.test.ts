import { callbackCtx } from "./__mocks__/better-auth-hooks-setup";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE } from "@formbricks/types/errors";
import { ssoDatabaseHooks, ssoProfileSyncUpdateBefore } from "./better-auth-hooks";
import { gateSsoProvisioning } from "./sso-provisioning";
import { runWithSsoRequestContext } from "./sso-request-context";

describe("ssoProfileSyncUpdateBefore", () => {
  // The shape Better Auth writes under `overrideUserInfo`: handleOAuthUserInfo destructures the
  // resolved userInfo, so name/image/email/emailVerified are all present on this one update.
  const overrideWrite = {
    name: "Jane Doe-Smith",
    image: "https://graph.microsoft.com/v1.0/me/photo/$value",
    email: "jane@corp.test",
    emailVerified: true,
  };

  test("drops `image`, which has no column on User and would fail the update", async () => {
    const result = await ssoProfileSyncUpdateBefore(overrideWrite, callbackCtx);
    // `undefined` is how a field is removed: on an update the adapter skips every undefined field
    // that has no `onUpdate`. Asserting the key is present and undefined, not merely absent, because
    // the hook's return is shallow-MERGED over the original data — a missing key would keep the URL.
    expect(result?.data).toHaveProperty("image", undefined);
  });

  test("keeps the stored email and its verified flag out of the sync", async () => {
    const result = await ssoProfileSyncUpdateBefore(overrideWrite, callbackCtx);
    expect(result?.data).toHaveProperty("email", undefined);
    expect(result?.data).toHaveProperty("emailVerified", undefined);
  });

  test("syncs the renamed display name", async () => {
    const result = await ssoProfileSyncUpdateBefore(overrideWrite, callbackCtx);
    expect(result?.data.name).toBe("Jane Doe-Smith");
  });

  test("normalizes an IdP name the same way sign-up does (ENG-1743)", async () => {
    const result = await ssoProfileSyncUpdateBefore(
      { ...overrideWrite, name: "Jane  Doe-Smith \u2028<script>" },
      callbackCtx
    );
    expect(result?.data.name).toBe("Jane Doe-Smith script");
  });

  test("leaves the stored name alone when the IdP name normalizes away", async () => {
    const result = await ssoProfileSyncUpdateBefore({ ...overrideWrite, name: "🎉🎉" }, callbackCtx);
    // Unlike sign-up there is already a good name in the row, so no email-local-part fallback.
    expect(result?.data).toHaveProperty("name", undefined);
  });

  test("ignores updates made outside an SSO callback", async () => {
    // e.g. POST /change-email — clamping here would silently break it.
    await expect(
      ssoProfileSyncUpdateBefore(overrideWrite, { path: "/change-email" })
    ).resolves.toBeUndefined();
  });

  test("ignores a same-request update that carries no profile fields", async () => {
    // account.create.after denormalizes identityProvider via updateUser on this very callback.
    await expect(
      ssoProfileSyncUpdateBefore(
        { identityProvider: "azuread", identityProviderAccountId: "sub-1" },
        callbackCtx
      )
    ).resolves.toBeUndefined();
  });

  test("ignores the bare emailVerified flip on the link path", async () => {
    await expect(ssoProfileSyncUpdateBefore({ emailVerified: true }, callbackCtx)).resolves.toBeUndefined();
  });
});

/**
 * ENG-2589 — the framework boundary the unit tests above cannot see. Better Auth derives
 * `emailVerified` from GitHub's /user/emails lookup (`verified ?? false`) before `user.create.before`
 * runs, hands it to the hook in its `user` argument, and `createWithHooks` shallow-merges the hook's
 * return over it. These drive a REAL Better Auth instance through the full sign-in → callback flow —
 * with `fetch` stubbed at the GitHub boundary — and assert the row that is actually persisted, so a
 * change in the provider's signal derivation or in the hook-merge order fails here, not in production.
 *
 * The github registration is deliberately minimal: production's `mapProfileToUser` returns only
 * `{ email }` (better-auth-providers.ts), so Better Auth's own emailVerified survives the profile
 * mapping identically in both shapes.
 */
describe("SSO sign-up persists the IdP's email_verified claim (real Better Auth, ENG-2589)", () => {
  const BASE_URL = "https://app.formbricks.test";

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const signUpThroughGithub = async (verifiedAtIdp: boolean) => {
    const { betterAuth } = await import("better-auth");
    const { memoryAdapter } = await import("better-auth/adapters/memory");
    const db: Record<string, Record<string, unknown>[]> = {
      user: [],
      session: [],
      account: [],
      verification: [],
    };
    const auth = betterAuth({
      baseURL: BASE_URL,
      secret: "eng-2589-email-verified-boundary-secret",
      database: memoryAdapter(db),
      user: {
        // The two fields the account.create.after hook denormalizes (parity with auth.ts).
        additionalFields: {
          identityProvider: { type: "string", required: false, input: false },
          identityProviderAccountId: { type: "string", required: false, input: false },
        },
      },
      socialProviders: { github: { clientId: "gh-id", clientSecret: "gh-secret" } },
      databaseHooks: ssoDatabaseHooks,
    });

    // Leg 1: sign-in issues the authorization URL, the state row, and its signed cookie.
    const signIn = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ provider: "github", callbackURL: "/" }),
      })
    );
    expect(signIn.status).toBe(200);
    const { url } = (await signIn.json()) as { url: string };
    const state = new URL(url).searchParams.get("state") ?? "";
    expect(state).not.toBe("");
    const cookie = (signIn.headers.getSetCookie?.() ?? []).map((v) => v.split(";")[0]).join("; ");

    // Leg 2: the callback, with GitHub's token + profile + emails endpoints stubbed. The /user/emails
    // `verified` flag is the IdP's actual attestation — the value under test.
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) => {
        const requested = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (requested.startsWith("https://github.com/login/oauth/access_token")) {
          return Promise.resolve(Response.json({ access_token: "gh-token", token_type: "bearer" }));
        }
        if (requested.startsWith("https://api.github.com/user/emails")) {
          return Promise.resolve(
            Response.json([{ email: "squatter@corp.test", primary: true, verified: verifiedAtIdp }])
          );
        }
        if (requested.startsWith("https://api.github.com/user")) {
          return Promise.resolve(
            Response.json({
              id: 4242,
              login: "squatter",
              name: "Squatter",
              email: "squatter@corp.test",
            })
          );
        }
        return Promise.reject(new Error(`unexpected outbound fetch: ${requested}`));
      })
    );

    const callback = await runWithSsoRequestContext(() =>
      auth.handler(
        new Request(`${BASE_URL}/api/auth/callback/github?code=gh-code&state=${state}`, {
          headers: { cookie },
        })
      )
    );

    // Anchor the flow itself: a rejected callback would leave db.user empty and a bare
    // `toMatchObject` on undefined would blame the wrong thing.
    expect(callback.status).toBeGreaterThanOrEqual(300);
    return { db, callback };
  };

  /** The sign-up cases expect exactly one row; a reject case asserts on `db` directly. */
  const signUpUserThroughGithub = async (verifiedAtIdp: boolean) => {
    const { db } = await signUpThroughGithub(verifiedAtIdp);
    expect(db.user).toHaveLength(1);
    return db.user[0];
  };

  test("github reporting the address as unverified must not mint a verified account", async () => {
    const user = await signUpUserThroughGithub(false);
    expect(user).toMatchObject({ email: "squatter@corp.test", emailVerified: false });
  });

  test("github reporting the address as verified keeps it verified", async () => {
    const user = await signUpUserThroughGithub(true);
    expect(user).toMatchObject({ email: "squatter@corp.test", emailVerified: true });
  });

  /**
   * ENG-2537, through the real framework rather than against the hook's return value. `return false`
   * makes Better Auth resolve `createUser` to `null` and redirect with a generic `unable_to_create_user`.
   * Only a run against the real `createWithHooks` and `link-account` can tell that apart from our
   * tailored rejection, so this is the case that actually proves the fix: revert the throw to
   * `return false` and the redirect assertion goes red.
   */
  test("a gated reject redirects cleanly and reports no internal fault", async () => {
    vi.mocked(gateSsoProvisioning).mockResolvedValue({
      action: "reject",
      reason: SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE,
    });

    const { db, callback } = await signUpThroughGithub(true);

    // Nothing was created: the throw aborts Better Auth's user+account transaction.
    expect(db.user).toHaveLength(0);
    expect(db.account).toHaveLength(0);
    // The discriminating assertion. Returning `false` makes Better Auth fail the creation generically and
    // redirect with `error=unable_to_create_user` (before 1.7.22 it also dereferenced null and logged the
    // TypeError, which our own logger forwards to Sentry). An APIError carrying a `code` is recognised
    // instead, so the redirect names OUR reason and nothing is reported as a fault.
    const location = callback.headers.get("location") ?? "";
    expect(location).toContain(`error=${SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE}`);
    expect(location).not.toContain("unable_to_create_user");
  });
});
