import "server-only";
import { OIDC_DISPLAY_NAME } from "@/lib/constants";
import { type TSsoIdentityProvider, normalizeSsoProvider } from "./provider-normalization";

/**
 * What the login page calls each provider ("Continue with Microsoft"), for copy that tells a user which
 * one to use. Exhaustive over `TSsoIdentityProvider`, so a new provider fails typecheck here rather than
 * reaching a user as its raw id. These are product names and stay untranslated, as on the buttons.
 */
const SSO_PROVIDER_DISPLAY_NAMES = {
  google: "Google",
  github: "GitHub",
  azuread: "Microsoft",
  openid: "OpenID",
  saml: "SAML SSO",
} as const satisfies Record<TSsoIdentityProvider, string>;

export const getSsoProviderDisplayName = (provider: TSsoIdentityProvider): string =>
  // An operator-named OIDC provider is shown under that name on the login button, so it must be here too.
  provider === "openid" && OIDC_DISPLAY_NAME ? OIDC_DISPLAY_NAME : SSO_PROVIDER_DISPLAY_NAMES[provider];

/**
 * The display name of a provider read back as a plain string, as a stored SSO recovery intent holds it
 * (ENG-7420). An id that names no SSO provider can't come out of a recovery; it gets a generic name rather
 * than reaching a user as a raw id.
 */
export const getSsoProviderDisplayNameFromId = (provider: string): string => {
  const normalized = normalizeSsoProvider(provider);
  return normalized ? getSsoProviderDisplayName(normalized) : "SSO";
};

/**
 * The display names of several providers, in their order and de-duplicated by name: an operator can call
 * their OIDC provider "Microsoft" alongside Azure AD, and naming it twice would read as a mistake.
 */
export const getSsoProviderDisplayNames = (providers: readonly TSsoIdentityProvider[]): string[] => [
  ...new Set(providers.map(getSsoProviderDisplayName)),
];
