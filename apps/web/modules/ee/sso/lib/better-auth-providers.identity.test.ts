import { type MockConstants, asSocial, loadProviders } from "./__mocks__/better-auth-providers-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { hungFetch, shortenFetchDeadlines } from "@/lib/utils/fetch-deadline-test-utils";

/**
 * Raised in review on #9017: setting `userInfoUrl` does not guarantee Better Auth calls it.
 *
 * `fetchUserInfo` opens with `decodeJwt(tokens.idToken)` — decode, not verify — and returns those
 * claims whenever the token carries `sub` and `email`, never touching the userinfo endpoint. The
 * explicit-endpoint branch deliberately has no `idToken` config, so nothing validates that token's
 * signature, issuer or nonce, and we request the `email` scope, so a real Microsoft token takes the
 * shortcut every time.
 *
 * These tests drive the provider Better Auth actually initialises rather than the config object,
 * because the config object cannot show which of the two paths runs — asserting `userInfoUrl` is
 * exactly the check that passed while the shortcut was live.
 */
describe("Azure identity comes from Graph, not an unverified id_token (#9017 review)", () => {
  // An UNSIGNED token carrying the claims the shortcut looks for. If it is ever accepted, an
  // attacker-supplied token would be too.
  const forgedIdToken = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(
    JSON.stringify({ sub: "forged-subject", email: "attacker@evil.test", name: "Forged" })
  ).toString("base64url")}.`;

  const initializedAzureProvider = async (tenant?: string) => {
    const m = await loadProviders({
      ENTERPRISE_LICENSE_KEY: "lic",
      AZURE_OAUTH_ENABLED: true,
      AZUREAD_CLIENT_ID: "az-id",
      AZUREAD_CLIENT_SECRET: "az-secret",
      AZUREAD_TENANT_ID: tenant,
    });
    const { betterAuth } = await import("better-auth");
    const { memoryAdapter } = await import("better-auth/adapters/memory");
    const { genericOAuth } = await import("better-auth/plugins");
    const auth = betterAuth({
      baseURL: "https://app.formbricks.test",
      secret: "sso-provider-contract-secret-0123456789",
      database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
      plugins: [genericOAuth({ config: m.ssoGenericOAuthConfig })],
    });
    const ctx = await auth.$context;
    return ctx.socialProviders.find((p) => p.id === "azuread");
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test.each([["common"], ["organizations"], [undefined]])(
    "tenant %s: a forged id_token is never accepted as the identity",
    async (tenant) => {
      // Graph is unreachable, so the ONLY way to produce a profile is the unverified shortcut.
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("graph unreachable")));

      const provider = await initializedAzureProvider(tenant);
      const result = await provider?.getUserInfo?.({
        accessToken: "access-token",
        idToken: forgedIdToken,
      });

      expect(result).toBeNull();
    }
  );

  test("the identity is the Graph response, and Graph is actually called", async () => {
    const graph = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ sub: "graph-subject", email: "real@corp.test", name: "Real User" }),
      })
    );
    vi.stubGlobal("fetch", graph);

    const provider = await initializedAzureProvider("common");
    const result = await provider?.getUserInfo?.({
      accessToken: "access-token",
      idToken: forgedIdToken,
    });

    expect(graph).toHaveBeenCalledWith(
      "https://graph.microsoft.com/oidc/userinfo",
      expect.objectContaining({ headers: { Authorization: "Bearer access-token" } })
    );
    // The forged subject must not appear anywhere in the resolved identity.
    expect(result?.user).toMatchObject({ email: "real@corp.test" });
    expect(JSON.stringify(result)).not.toContain("forged-subject");
    expect(JSON.stringify(result)).not.toContain("attacker@evil.test");
  });

  test("a Graph error fails the sign-in closed rather than falling back to the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) }))
    );

    const provider = await initializedAzureProvider("common");
    expect(await provider?.getUserInfo?.({ accessToken: "t", idToken: forgedIdToken })).toBeNull();
  });

  test(
    "a Graph that never answers fails the sign-in closed at the deadline",
    { timeout: 5_000 },
    async () => {
      const { MICROSOFT_GRAPH_USERINFO_TIMEOUT_MS } = await loadProviders();
      const timeoutSpy = shortenFetchDeadlines();
      const graph = hungFetch();
      vi.stubGlobal("fetch", graph);

      try {
        const provider = await initializedAzureProvider("common");
        expect(await provider?.getUserInfo?.({ accessToken: "t", idToken: forgedIdToken })).toBeNull();
        expect(graph).toHaveBeenCalledWith(
          "https://graph.microsoft.com/oidc/userinfo",
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        );
        expect(timeoutSpy).toHaveBeenCalledWith(MICROSOFT_GRAPH_USERINFO_TIMEOUT_MS);
      } finally {
        timeoutSpy.mockRestore();
      }
    }
  );

  // The concrete-tenant branch keeps discovery, where Better Auth verifies the id_token before any
  // profile is resolved — so it is intentionally left on the default path.
  test("a concrete tenant still uses discovery, not the Graph override", async () => {
    const m = await loadProviders({
      ENTERPRISE_LICENSE_KEY: "lic",
      AZURE_OAUTH_ENABLED: true,
      AZUREAD_TENANT_ID: "00000000-1111-2222-3333-444444444444",
    });
    const azure = m.ssoGenericOAuthConfig.find((c) => c.providerId === "azuread");

    expect(azure?.getUserInfo).toBeUndefined();
    expect(azure?.discoveryUrl).toBeDefined();
  });
});

/**
 * Raised in review on #9023: the generic OIDC provider reaches the same explicit-endpoint branch when
 * `OIDC_ISSUER` points at a Microsoft multi-tenant authority, so it inherited the same unverified
 * id_token shortcut. Driven through the initialised provider, for the same reason as the azuread
 * suite above: the config object cannot show which of the two paths actually runs.
 *
 * Also pins the sweep result — `saml` reaches an explicit-endpoint branch too but is NOT affected,
 * because it requests no `openid` scope, so BoxyHQ never mints an id_token for the shortcut to read.
 */
describe("OIDC identity comes from Graph when pointed at Microsoft (#9023 review)", () => {
  const forgedIdToken = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(
    JSON.stringify({ sub: "forged-subject", email: "attacker@evil.test" })
  ).toString("base64url")}.`;

  const initializedProvider = async (providerId: string, overrides: Partial<MockConstants>) => {
    const m = await loadProviders({ ENTERPRISE_LICENSE_KEY: "lic", ...overrides });
    const { betterAuth } = await import("better-auth");
    const { memoryAdapter } = await import("better-auth/adapters/memory");
    const { genericOAuth } = await import("better-auth/plugins");
    const auth = betterAuth({
      baseURL: "https://app.formbricks.test",
      secret: "sso-oidc-contract-secret-0123456789ab",
      database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
      plugins: [genericOAuth({ config: m.ssoGenericOAuthConfig })],
    });
    return (await auth.$context).socialProviders.find((p) => p.id === providerId);
  };

  const oidcAtMicrosoft = {
    OIDC_OAUTH_ENABLED: true,
    OIDC_CLIENT_ID: "oidc-id",
    OIDC_CLIENT_SECRET: "oidc-secret",
    OIDC_ISSUER: "https://login.microsoftonline.com/common/v2.0",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("a forged id_token is never accepted as the identity", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("graph unreachable")));

    const provider = await initializedProvider("openid", oidcAtMicrosoft);
    expect(await provider?.getUserInfo?.({ accessToken: "t", idToken: forgedIdToken })).toBeNull();
  });

  test("the identity is the Graph response, and Graph is actually called", async () => {
    const graph = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ sub: "graph-subject", email: "real@corp.test", name: "Real User" }),
      })
    );
    vi.stubGlobal("fetch", graph);

    const provider = await initializedProvider("openid", oidcAtMicrosoft);
    const result = await provider?.getUserInfo?.({
      accessToken: "access-token",
      idToken: forgedIdToken,
    });

    expect(graph).toHaveBeenCalledWith("https://graph.microsoft.com/oidc/userinfo", expect.anything());
    // Assert the Graph identity positively first: on its own, `not.toContain` passes for a `null`
    // result, so the two negatives below would hold even if the provider resolved nothing at all.
    expect(result?.user).toMatchObject({ email: "real@corp.test" });
    expect(result?.data).toMatchObject({ sub: "graph-subject", email: "real@corp.test" });
    expect(JSON.stringify(result)).not.toContain("forged-subject");
    expect(JSON.stringify(result)).not.toContain("attacker@evil.test");
  });

  test("a normal OIDC issuer keeps discovery and the default profile path", async () => {
    const m = await loadProviders({
      ENTERPRISE_LICENSE_KEY: "lic",
      ...oidcAtMicrosoft,
      OIDC_ISSUER: "https://idp.test",
    });
    const oidc = m.ssoGenericOAuthConfig.find((c) => c.providerId === "openid");

    expect(oidc?.getUserInfo).toBeUndefined();
    expect(oidc?.discoveryUrl).toBe("https://idp.test/.well-known/openid-configuration");
  });

  /**
   * The sweep result, pinned. `saml` also configures explicit endpoints with no discovery, which is
   * the shape that exposed the other two — but BoxyHQ only mints an id_token for an OIDC-flow request
   * (`requestedOIDCFlow` in Jackson's oauth controller), and this provider requests no scopes at all.
   * No id_token means the shortcut cannot fire, so no override is needed. If someone ever adds
   * `openid` to these scopes, this test fails and says why.
   */
  test("saml requests no openid scope, so no id_token exists for the shortcut to read", async () => {
    const m = await loadProviders({ ENTERPRISE_LICENSE_KEY: "lic", SAML_OAUTH_ENABLED: true });
    const saml = m.ssoGenericOAuthConfig.find((c) => c.providerId === "saml");

    // Anchor the negatives: without this, an unregistered `saml` makes `saml?.scopes ?? []` an empty
    // array and `saml?.discoveryUrl` undefined, so both assertions below would hold while proving
    // nothing about the provider they are supposed to be describing.
    if (!saml) throw new Error("saml provider not registered");

    expect(saml.scopes ?? []).not.toContain("openid");
    expect(saml.discoveryUrl).toBeUndefined();
  });
});

describe("per-sign-in profile sync", () => {
  // Everything on, so one load covers all five providers.
  const ALL_ON = {
    ENTERPRISE_LICENSE_KEY: "license",
    GITHUB_OAUTH_ENABLED: true,
    GOOGLE_OAUTH_ENABLED: true,
    AZURE_OAUTH_ENABLED: true,
    OIDC_OAUTH_ENABLED: true,
    OIDC_ISSUER: "https://idp.test",
    SAML_OAUTH_ENABLED: true,
  };

  test("is on for every SSO provider, so a directory rename reaches Formbricks", async () => {
    const m = await loadProviders(ALL_ON);
    // Named by provider so a missed one is identifiable from the failure, not just a count.
    expect(m.ssoGenericOAuthConfig.map((c) => [c.providerId, c.overrideUserInfo])).toEqual([
      ["azuread", true],
      ["openid", true],
      ["saml", true],
    ]);
    const social = asSocial(m.ssoSocialProviders);
    expect(social.github?.overrideUserInfoOnSignIn).toBe(true);
    expect(social.google?.overrideUserInfoOnSignIn).toBe(true);
  });
});

/**
 * ENG-2779: Better Auth builds its context once, and every `/api/auth/*` handler awaits it, so a plugin
 * `init` that throws takes every auth route down for the life of the process (ENG-2772). Better Auth
 * 1.7's `genericOAuth.init` still throws, rather than skipping the provider, when:
 *
 * - `requireIdTokenVerification` is set on a provider with no `discoveryUrl` (Azure's multi-tenant
 *   branch and SAML have none), or
 * - `tokenEndpointAuth` / `authentication: "basic"` disagrees with whether a `clientSecret` is set.
 *
 * Our configuration avoids both today. These tests make a future edit that reintroduces either fail
 * here rather than as a sign-in outage. They initialise the real plugin with our config, with
 * discovery unreachable, because that is when the skip-or-throw split decides the outcome.
 */
describe("SSO provider config cannot fail Better Auth's init (ENG-2779)", () => {
  const ALL_ON: Partial<MockConstants> = {
    ENTERPRISE_LICENSE_KEY: "license",
    AZURE_OAUTH_ENABLED: true,
    AZUREAD_CLIENT_ID: "az-id",
    AZUREAD_CLIENT_SECRET: "az-secret",
    OIDC_OAUTH_ENABLED: true,
    OIDC_CLIENT_ID: "oidc-id",
    OIDC_CLIENT_SECRET: "oidc-secret",
    OIDC_ISSUER: "https://idp.test",
    SAML_OAUTH_ENABLED: true,
  };

  const initGenericOAuth = async (
    config: Awaited<ReturnType<typeof loadProviders>>["ssoGenericOAuthConfig"]
  ) => {
    const { betterAuth } = await import("better-auth");
    const { memoryAdapter } = await import("better-auth/adapters/memory");
    const { genericOAuth } = await import("better-auth/plugins");
    const auth = betterAuth({
      baseURL: "https://app.formbricks.test",
      secret: "sso-provider-contract-secret-0123456789",
      database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
      plugins: [genericOAuth({ config })],
      // Better Auth logs the failed discovery fetches; keep them out of the test output.
      logger: { disabled: true },
    });
    return auth.$context;
  };

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("discovery unreachable")));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Each axis that moves a provider between discovery and explicit endpoints, since only a provider
  // without a `discoveryUrl` turns `requireIdTokenVerification` into a throw.
  const ENDPOINT_SHAPES: [string, Partial<MockConstants>][] = [
    ["multi-tenant Azure", { AZUREAD_TENANT_ID: undefined }],
    ["single-tenant Azure", { AZUREAD_TENANT_ID: "contoso.onmicrosoft.com" }],
    [
      "OIDC at a Microsoft template authority",
      { OIDC_ISSUER: "https://login.microsoftonline.com/common/v2.0" },
    ],
  ];

  test.each(ENDPOINT_SHAPES)(
    "no generic provider requires id_token verification: %s",
    async (_label, overrides) => {
      const m = await loadProviders({ ...ALL_ON, ...overrides });
      expect(
        m.ssoGenericOAuthConfig.filter((c) => c.requireIdTokenVerification).map((c) => c.providerId)
      ).toEqual([]);
    }
  );

  test.each([
    ...ENDPOINT_SHAPES,
    [
      "credentials unset",
      {
        AZUREAD_CLIENT_ID: undefined,
        AZUREAD_CLIENT_SECRET: undefined,
        OIDC_CLIENT_ID: undefined,
        OIDC_CLIENT_SECRET: undefined,
      },
    ],
  ])("initialises with every generic provider registered: %s", async (_label, overrides) => {
    const m = await loadProviders({ ...ALL_ON, ...overrides });
    expect(m.ssoGenericOAuthConfig.map((c) => c.providerId)).toEqual(["azuread", "openid", "saml"]);

    await expect(initGenericOAuth(m.ssoGenericOAuthConfig)).resolves.toBeDefined();
  });

  // The tripwire itself: if Better Auth ever stops throwing here, the tests above prove nothing and
  // this one says so.
  test("Better Auth still throws at init for the shapes this suite guards against", async () => {
    const m = await loadProviders(ALL_ON);
    const saml = m.ssoGenericOAuthConfig.find((c) => c.providerId === "saml");
    expect(saml).toBeDefined();

    await expect(initGenericOAuth([{ ...saml!, requireIdTokenVerification: true }])).rejects.toThrow(
      /requires verified ID tokens/
    );
    await expect(
      initGenericOAuth([
        { ...saml!, requireIdTokenVerification: false, clientSecret: "", authentication: "basic" },
      ])
    ).rejects.toThrow(/requires clientSecret/);
  });
});
