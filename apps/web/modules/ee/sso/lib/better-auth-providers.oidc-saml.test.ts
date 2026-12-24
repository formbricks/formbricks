import {
  callMapper,
  captureSsoIdentity,
  loadProviders,
  loggerWarn,
} from "./__mocks__/better-auth-providers-setup";
import { describe, expect, test, vi } from "vitest";

describe("better-auth SSO providers", () => {
  describe("generic-OAuth providers (Azure / OIDC / SAML)", () => {
    /**
     * ENG-2754: the generic OIDC provider shares ENG-2750's failure mode, because it too resolves its
     * endpoints from a discovery document. Pointed at a Microsoft multi-tenant authority it would
     * verify id_tokens against a `{tenantid}` placeholder and fail every sign-in, so those authorities
     * skip discovery here too — and the operator is told to prefer the dedicated azuread provider.
     */
    const oidcBase = {
      ENTERPRISE_LICENSE_KEY: "lic",
      OIDC_OAUTH_ENABLED: true,
      OIDC_CLIENT_ID: "oidc-id",
      OIDC_CLIENT_SECRET: "oidc-secret",
    };

    test("Azure mapProfileToUser resolves the display name through its fallback chain", async () => {
      const m = await loadProviders({ ENTERPRISE_LICENSE_KEY: "lic", AZURE_OAUTH_ENABLED: true });
      const azure = m.ssoGenericOAuthConfig.find((c) => c.providerId === "azuread");
      const mapper = azure?.mapProfileToUser;

      // `emailVerified: true` on every profile here: none of them carries an `email_verified` claim,
      // and an absent claim resolves to verified (ENG-2589). The claim matrix itself is below.
      expect(callMapper(mapper, { email: "a@az.test", sub: "az-sub", name: "Ada Lovelace" })).toEqual({
        email: "a@az.test",
        name: "Ada Lovelace",
        emailVerified: true,
      });
      expect(captureSsoIdentity).toHaveBeenLastCalledWith({
        email: "a@az.test",
        providerAccountId: "az-sub",
      });

      expect(
        callMapper(mapper, { email: "b@az.test", sub: "s", given_name: "Grace", family_name: "Hopper" })
      ).toEqual({ email: "b@az.test", name: "Grace Hopper", emailVerified: true });

      expect(callMapper(mapper, { email: "c@az.test", sub: "s", preferred_username: "charles" })).toEqual({
        email: "c@az.test",
        name: "charles",
        emailVerified: true,
      });
    });

    test("OIDC registers with issuer validation and builds the discovery URL from the issuer", async () => {
      const m = await loadProviders({
        ENTERPRISE_LICENSE_KEY: "lic",
        OIDC_OAUTH_ENABLED: true,
        OIDC_CLIENT_ID: "oidc-id",
        OIDC_CLIENT_SECRET: "oidc-secret",
        OIDC_ISSUER: "https://idp.test",
      });
      const oidc = m.ssoGenericOAuthConfig.find((c) => c.providerId === "openid");
      if (!oidc) throw new Error("openid provider not registered");
      expect(oidc).toMatchObject({
        clientId: "oidc-id",
        clientSecret: "oidc-secret",
        pkce: true,
        // Issuer validation is automatic in 1.7 for providers that return `iss`, so the flag is gone.
      });
      expect(oidc.discoveryUrl).toBe("https://idp.test/.well-known/openid-configuration");
      expect(
        callMapper(oidc.mapProfileToUser, { email: "d@idp.test", sub: "oidc-sub", name: "Dee" })
      ).toEqual({
        email: "d@idp.test",
        name: "Dee",
        emailVerified: true, // no claim on this profile → verified (ENG-2589)
      });
      expect(captureSsoIdentity).toHaveBeenLastCalledWith({
        email: "d@idp.test",
        providerAccountId: "oidc-sub",
      });
    });

    test.each([
      ["https://login.microsoftonline.com/common/v2.0", "common"],
      ["https://login.microsoftonline.com/organizations/v2.0", "organizations"],
      // Case and a trailing slash are operator typing, not a different provider.
      ["https://LOGIN.microsoftonline.com/Common/", "common"],
      // No /v2.0 suffix: the authority is the first path segment either way.
      ["https://login.microsoftonline.com/common", "common"],
    ])("OIDC pointed at %s skips discovery and uses Microsoft's endpoints", async (issuer, authority) => {
      const m = await loadProviders({ ...oidcBase, OIDC_ISSUER: issuer });
      const oidc = m.ssoGenericOAuthConfig.find((c) => c.providerId === "openid");

      expect(oidc?.discoveryUrl).toBeUndefined();
      expect(oidc?.authorizationUrl).toBe(
        `https://login.microsoftonline.com/${authority}/oauth2/v2.0/authorize`
      );
      expect(oidc?.tokenUrl).toBe(`https://login.microsoftonline.com/${authority}/oauth2/v2.0/token`);
      expect(oidc?.userInfoUrl).toBe("https://graph.microsoft.com/oidc/userinfo");
      expect(loggerWarn).toHaveBeenCalledTimes(1);
      // Recommends the dedicated provider, and — like the azuread warning — does not imply the
      // configured authority has been discarded, since `organizations` keeps restricting sign-in.
      const message = loggerWarn.mock.calls[0][0] as string;
      expect(message).toContain("AZUREAD_CLIENT_ID");
      expect(message).toContain("still applies");
      expect(message).not.toMatch(/like unset|treated as unset/i);
    });

    /**
     * Everything else keeps discovery. `consumers` is included deliberately: it is a Microsoft
     * authority but advertises a real issuer, so it must not be swept up with the other two — the same
     * distinction ENG-2750 turns on. The lookalike host guards against matching on a substring.
     */
    test.each([
      ["a normal IdP", "https://idp.test"],
      ["Microsoft's personal-accounts authority", "https://login.microsoftonline.com/consumers/v2.0"],
      [
        "a concrete Microsoft tenant",
        "https://login.microsoftonline.com/00000000-1111-2222-3333-444444444444/v2.0",
      ],
      ["a lookalike host", "https://login.microsoftonline.com.evil.test/common/v2.0"],
    ])("OIDC keeps discovery for %s", async (_label, issuer) => {
      const m = await loadProviders({ ...oidcBase, OIDC_ISSUER: issuer });
      const oidc = m.ssoGenericOAuthConfig.find((c) => c.providerId === "openid");

      expect(oidc?.discoveryUrl).toBe(`${issuer}/.well-known/openid-configuration`);
      expect(oidc?.authorizationUrl).toBeUndefined();
      expect(loggerWarn).not.toHaveBeenCalled();
    });

    test("OIDC does not warn about a Microsoft authority when the instance is unlicensed", async () => {
      const m = await loadProviders({
        ...oidcBase,
        ENTERPRISE_LICENSE_KEY: undefined,
        OIDC_ISSUER: "https://login.microsoftonline.com/common/v2.0",
      });

      expect(m.ssoGenericOAuthConfig.find((c) => c.providerId === "openid")).toBeUndefined();
      expect(loggerWarn).not.toHaveBeenCalled();
    });

    /**
     * ENG-2589. The generic providers read the RAW `email_verified` claim in their mapper, because
     * that is the only place the three-way answer still exists — Better Auth's own value has already
     * been through `email_verified ?? false` by the time any hook sees it, which cannot tell an IdP
     * that asserted `false` from one that never sent the claim.
     *
     * The absent case is the load-bearing one: it must stay `true`, or every self-hoster whose IdP
     * omits the claim gets unverified users on upgrade.
     */
    describe("generic providers resolve the raw email_verified claim (ENG-2589)", () => {
      const genericMapper = async (providerId: "azuread" | "openid") => {
        const m = await loadProviders({
          ENTERPRISE_LICENSE_KEY: "lic",
          AZURE_OAUTH_ENABLED: true,
          OIDC_OAUTH_ENABLED: true,
          OIDC_CLIENT_ID: "oidc-id",
          OIDC_CLIENT_SECRET: "oidc-secret",
          OIDC_ISSUER: "https://idp.test",
        });
        const config = m.ssoGenericOAuthConfig.find((c) => c.providerId === providerId);
        if (!config) throw new Error(`${providerId} provider not registered`);
        return config.mapProfileToUser;
      };

      test.each([
        { claim: { email_verified: true }, expected: true, label: "asserted true" },
        { claim: { email_verified: false }, expected: false, label: "asserted false" },
        { claim: { email_verified: "false" }, expected: false, label: "asserted false as a string" },
        { claim: { email_verified: "true" }, expected: true, label: "asserted true as a string" },
        { claim: {}, expected: true, label: "absent — the upgrade-safe default" },
        { claim: { email_verified: null }, expected: true, label: "null" },
      ])("azuread: $label → $expected", async ({ claim, expected }) => {
        const mapper = await genericMapper("azuread");
        expect(callMapper(mapper, { email: "a@az.test", sub: "s", ...claim })).toMatchObject({
          emailVerified: expected,
        });
      });

      test.each([
        { claim: { email_verified: true }, expected: true, label: "asserted true" },
        { claim: { email_verified: false }, expected: false, label: "asserted false" },
        { claim: { email_verified: "false" }, expected: false, label: "asserted false as a string" },
        { claim: {}, expected: true, label: "absent — the upgrade-safe default" },
      ])("openid: $label → $expected", async ({ claim, expected }) => {
        const mapper = await genericMapper("openid");
        expect(callMapper(mapper, { email: "d@idp.test", sub: "s", ...claim })).toMatchObject({
          emailVerified: expected,
        });
      });

      /**
       * The azuread claim reaches the mapper only because `microsoftGraphUserInfo` spreads the raw Graph
       * profile. That spread is now load-bearing and nothing else asserts it: an edit that normalised or
       * whitelisted the Graph response would strip the claim, every Azure sign-up would silently resolve
       * verified, and every other test here would still pass because they feed the mapper directly.
       */
      test("the Graph userinfo passes the raw verification claims through to the mapper", async () => {
        const m = await loadProviders({
          ENTERPRISE_LICENSE_KEY: "lic",
          AZURE_OAUTH_ENABLED: true,
          AZUREAD_TENANT_ID: "common", // the explicit-endpoint branch, where getUserInfo is ours
        });
        const azure = m.ssoGenericOAuthConfig.find((c) => c.providerId === "azuread");
        if (!azure?.getUserInfo) throw new Error("azuread should use the Graph override on `common`");

        vi.stubGlobal(
          "fetch",
          vi.fn(() =>
            Promise.resolve({
              ok: true,
              json: () =>
                Promise.resolve({
                  sub: "graph-sub",
                  email: "user@corp.test",
                  email_verified: false,
                  xms_edov: false,
                }),
            })
          )
        );

        const profile = (await azure.getUserInfo({ accessToken: "t" })) as Record<string, unknown>;

        expect(profile).toMatchObject({ email_verified: false, xms_edov: false });
        // And the mapper turns them into a denial, which is the property that actually matters.
        expect(callMapper(azure.mapProfileToUser, profile)).toMatchObject({ emailVerified: false });
      });

      // Entra emits no `email_verified` at all; `xms_edov` is Microsoft's own equivalent, and honouring
      // it is what makes azuread's `raw-claim` classification true rather than aspirational.
      test("azuread honours xms_edov when email_verified is absent", async () => {
        const m = await loadProviders({ ENTERPRISE_LICENSE_KEY: "lic", AZURE_OAUTH_ENABLED: true });
        const azure = m.ssoGenericOAuthConfig.find((c) => c.providerId === "azuread");

        expect(
          callMapper(azure?.mapProfileToUser, { email: "a@az.test", sub: "s", xms_edov: false })
        ).toMatchObject({ emailVerified: false });
        // A tenant that enables neither claim is unchanged — absent stays verified.
        expect(callMapper(azure?.mapProfileToUser, { email: "a@az.test", sub: "s" })).toMatchObject({
          emailVerified: true,
        });
      });

      // SAML is `never-attests`: it must not smuggle a claim into the mapped user at all, so the hook's
      // forced `true` is the single decision for it (BoxyHQ carries no `email_verified` on any path).
      test("saml maps no emailVerified at all", async () => {
        const m = await loadProviders({ ENTERPRISE_LICENSE_KEY: "lic", SAML_OAUTH_ENABLED: true });
        const saml = m.ssoGenericOAuthConfig.find((c) => c.providerId === "saml");
        if (!saml) throw new Error("saml provider not registered");

        const mapped = callMapper(saml.mapProfileToUser, { email: "s@saml.test", id: "saml-id" });
        expect(mapped).not.toHaveProperty("emailVerified");
      });
    });

    test("SAML bridges to the local Jackson endpoints and resolves first/last name", async () => {
      const m = await loadProviders({
        ENTERPRISE_LICENSE_KEY: "lic",
        SAML_OAUTH_ENABLED: true,
        WEBAPP_URL: "https://app.formbricks.test",
      });
      const saml = m.ssoGenericOAuthConfig.find((c) => c.providerId === "saml");
      if (!saml) throw new Error("saml provider not registered");
      expect(saml).toMatchObject({
        clientId: "dummy",
        clientSecret: "dummy",
        pkce: true,
        authorizationUrl: "https://app.formbricks.test/api/auth/saml/authorize",
        tokenUrl: "https://app.formbricks.test/api/auth/saml/token",
        userInfoUrl: "https://app.formbricks.test/api/auth/saml/userinfo",
      });
      // authorizationUrlParams also carries the hardcoded SAML_TENANT/SAML_PRODUCT constants. Vitest's
      // module mock surfaces those primitive `const` exports as undefined in unit tests (they resolve
      // normally in production), so assert the stable provider key rather than the unobservable values.
      expect(saml.authorizationUrlParams).toMatchObject({ provider: "saml" });

      expect(
        callMapper(saml.mapProfileToUser, { email: "e@saml.test", id: 7, firstName: "Eve", lastName: "Ng" })
      ).toEqual({ email: "e@saml.test", name: "Eve Ng" });
      expect(captureSsoIdentity).toHaveBeenLastCalledWith({
        email: "e@saml.test",
        providerAccountId: "7",
      });

      expect(callMapper(saml.mapProfileToUser, { email: "f@saml.test", id: 8, name: "Full Name" })).toEqual({
        email: "f@saml.test",
        name: "Full Name",
      });
    });

    test("registers all three generic-OAuth providers together when enabled", async () => {
      const m = await loadProviders({
        ENTERPRISE_LICENSE_KEY: "lic",
        AZURE_OAUTH_ENABLED: true,
        OIDC_OAUTH_ENABLED: true,
        OIDC_ISSUER: "https://idp.test",
        SAML_OAUTH_ENABLED: true,
      });
      expect(m.ssoGenericOAuthConfig.map((c) => c.providerId)).toEqual(["azuread", "openid", "saml"]);
    });
  });
});
