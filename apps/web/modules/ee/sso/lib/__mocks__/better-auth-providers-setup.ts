import { afterEach, beforeEach, vi } from "vitest";

// captureSsoIdentity is request-scoped (server-only AsyncLocalStorage); stub it so the mappers run in
// isolation and we can assert the identity each provider captures.
const { captureSsoIdentity } = vi.hoisted(() => ({ captureSsoIdentity: vi.fn() }));
vi.mock("../sso-request-context", () => ({ captureSsoIdentity }));

// The module warns at import time when a pseudo-tenant is configured (ENG-2750); capture it.
const { loggerWarn } = vi.hoisted(() => ({ loggerWarn: vi.fn() }));
vi.mock("@formbricks/logger", () => ({ logger: { warn: loggerWarn } }));

// The pinned SSO callback URL is built from `getAuthIssuerUrl()`, which resolves it from `AUTH_URL` in
// `@/lib/constants`. Pinning it here rather than in the constants mock below is deliberate and it still
// works: that mock spreads `importActual("@/lib/constants")`, and the real constants module derives
// `AUTH_URL` from `@/lib/env` — which is mocked here. So this steers the callback URL transitively.
// Spread the real env so the rest of `@/lib/constants` still validates.
vi.mock("@/lib/env", async () => {
  const actual = await vi.importActual<{ env: Record<string, unknown> }>("@/lib/env");
  return { env: { ...actual.env, BETTER_AUTH_URL: "https://app.formbricks.test" } };
});

// The module computes ssoSocialProviders / ssoGenericOAuthConfig at IMPORT time from `@/lib/constants`,
// so each scenario re-mocks the constants and re-imports. We spread the REAL module so the two hardcoded
// SAML literals (SAML_TENANT/SAML_PRODUCT) keep their real values — they are not env-derived toggles and
// can't be overridden through the mock anyway — and override only the env-driven flags/credentials.
export interface MockConstants {
  ENTERPRISE_LICENSE_KEY?: string;
  GITHUB_OAUTH_ENABLED: boolean;
  GITHUB_ID?: string;
  GITHUB_SECRET?: string;
  GOOGLE_OAUTH_ENABLED: boolean;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  AZURE_OAUTH_ENABLED: boolean;
  AZUREAD_CLIENT_ID?: string;
  AZUREAD_CLIENT_SECRET?: string;
  AZUREAD_TENANT_ID?: string;
  OIDC_OAUTH_ENABLED: boolean;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_ISSUER?: string;
  SAML_OAUTH_ENABLED: boolean;
  WEBAPP_URL: string;
}

// Deterministic defaults for the env-derived toggles/credentials (so the suite doesn't depend on the
// runner's .env): everything off, no license, a known WEBAPP_URL. Spread OVER the real constants per
// test so non-overridden values (e.g. the hardcoded SAML_TENANT/SAML_PRODUCT) keep their real values.
const BASE: MockConstants = {
  ENTERPRISE_LICENSE_KEY: undefined,
  GITHUB_OAUTH_ENABLED: false,
  GITHUB_ID: undefined,
  GITHUB_SECRET: undefined,
  GOOGLE_OAUTH_ENABLED: false,
  GOOGLE_CLIENT_ID: undefined,
  GOOGLE_CLIENT_SECRET: undefined,
  AZURE_OAUTH_ENABLED: false,
  AZUREAD_CLIENT_ID: undefined,
  AZUREAD_CLIENT_SECRET: undefined,
  AZUREAD_TENANT_ID: undefined,
  OIDC_OAUTH_ENABLED: false,
  OIDC_CLIENT_ID: undefined,
  OIDC_CLIENT_SECRET: undefined,
  OIDC_ISSUER: undefined,
  SAML_OAUTH_ENABLED: false,
  WEBAPP_URL: "https://app.formbricks.test",
};

export const loadProviders = async (overrides: Partial<MockConstants> = {}) => {
  vi.resetModules();
  vi.doMock("@/lib/constants", async () => {
    const actual = await vi.importActual<Record<string, unknown>>("@/lib/constants");
    return { ...actual, ...BASE, ...overrides };
  });
  return import("../better-auth-providers");
};

// Social-provider entries are a union (config | factory); at runtime they're the config object.
interface SocialEntry {
  clientId: string;
  clientSecret: string;
  mapProfileToUser: unknown;
  overrideUserInfoOnSignIn: boolean;
}
export const asSocial = (providers: unknown) => providers as Record<string, SocialEntry | undefined>;

// Invoke a `mapProfileToUser` mapper without dragging in Better Auth's per-provider profile types.
export const callMapper = (
  mapper: unknown,
  profile: Record<string, unknown>
): { email?: string; name?: string } =>
  (mapper as (p: Record<string, unknown>) => { email?: string; name?: string })(profile);

beforeEach(() => {
  captureSsoIdentity.mockClear();
  loggerWarn.mockClear();
});

afterEach(() => {
  vi.doUnmock("@/lib/constants");
});

export { captureSsoIdentity, loggerWarn };
