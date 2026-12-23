import { beforeEach, describe, expect, test, vi } from "vitest";
import { getIsSamlSsoEnabled, getIsSsoEnabled } from "@/modules/ee/license-check/lib/utils";
import { getSsoAvailability, hasUsableSsoProvider, toSsoFormProps } from "./sso-availability";

const mocks = vi.hoisted(() => ({
  configured: { google: true, github: true, azuread: true, openid: true, saml: true },
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/constants", () => ({
  get GOOGLE_OAUTH_ENABLED() {
    return mocks.configured.google;
  },
  get GITHUB_OAUTH_ENABLED() {
    return mocks.configured.github;
  },
  get AZURE_OAUTH_ENABLED() {
    return mocks.configured.azuread;
  },
  get OIDC_OAUTH_ENABLED() {
    return mocks.configured.openid;
  },
  get SAML_OAUTH_ENABLED() {
    return mocks.configured.saml;
  },
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsSsoEnabled: vi.fn(),
  getIsSamlSsoEnabled: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.configured = { google: true, github: true, azuread: true, openid: true, saml: true };
  vi.mocked(getIsSsoEnabled).mockResolvedValue(true);
  vi.mocked(getIsSamlSsoEnabled).mockResolvedValue(true);
});

describe("getSsoAvailability", () => {
  test("offers every configured provider when SSO and SAML are licensed", async () => {
    expect(await getSsoAvailability()).toEqual({
      isSsoEnabled: true,
      providers: { google: true, github: true, azuread: true, openid: true, saml: true },
    });
  });

  test("offers none without the SSO licence, as the pages hide the whole block", async () => {
    vi.mocked(getIsSsoEnabled).mockResolvedValue(false);

    expect(await getSsoAvailability()).toEqual({
      isSsoEnabled: false,
      providers: { google: false, github: false, azuread: false, openid: false, saml: false },
    });
  });

  test("drops SAML without the SAML licence", async () => {
    vi.mocked(getIsSamlSsoEnabled).mockResolvedValue(false);

    expect((await getSsoAvailability()).providers.saml).toBe(false);
  });

  test("drops SAML when it is licensed but not configured", async () => {
    mocks.configured.saml = false;

    expect((await getSsoAvailability()).providers.saml).toBe(false);
  });

  test("drops a provider that is not configured on this instance", async () => {
    mocks.configured.azuread = false;

    const { providers } = await getSsoAvailability();

    expect(providers.azuread).toBe(false);
    expect(providers.google).toBe(true);
  });
});

describe("hasUsableSsoProvider", () => {
  test("is true with a single configured provider", async () => {
    mocks.configured = { google: false, github: false, azuread: false, openid: true, saml: false };

    expect(hasUsableSsoProvider(await getSsoAvailability(), false)).toBe(true);
  });

  test.each([true, false])("follows the SAML connection when only SAML is offered: %s", async (exists) => {
    mocks.configured = { google: false, github: false, azuread: false, openid: false, saml: true };

    expect(hasUsableSsoProvider(await getSsoAvailability(), exists)).toBe(exists);
  });

  test("is false when SSO is licensed but no provider is configured", async () => {
    mocks.configured = { google: false, github: false, azuread: false, openid: false, saml: false };

    expect(hasUsableSsoProvider(await getSsoAvailability(), false)).toBe(false);
  });

  test("is false when providers are configured but SSO is not licensed", async () => {
    vi.mocked(getIsSsoEnabled).mockResolvedValue(false);

    expect(hasUsableSsoProvider(await getSsoAvailability(), false)).toBe(false);
  });
});

describe("toSsoFormProps", () => {
  test("maps each provider onto the prop the login and signup forms read", () => {
    expect(
      toSsoFormProps({
        isSsoEnabled: true,
        providers: { google: true, github: false, azuread: true, openid: false, saml: true },
      })
    ).toEqual({
      isSsoEnabled: true,
      googleOAuthEnabled: true,
      githubOAuthEnabled: false,
      azureOAuthEnabled: true,
      oidcOAuthEnabled: false,
      samlSsoEnabled: true,
    });
  });
});
