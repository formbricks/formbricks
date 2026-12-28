import { z } from "zod";
import { isHttpUrl } from "./shared";

const isValidMcpOauthJwksUrl = (value: string): boolean => {
  if (!isHttpUrl(value)) {
    return false;
  }

  const url = new URL(value);
  return url.hostname.length > 0 && url.username === "" && url.password === "" && url.hash === "";
};

export const ZMcpOauthJwksUrl = z.url().refine(isValidMcpOauthJwksUrl, {
  message: "MCP_OAUTH_JWKS_URL must be a valid http(s) URL without credentials or a fragment",
});

/**
 * An exact https URL an operator adds to an MCP allowlist: the redirect URI an anonymous MCP client
 * registration may claim (ENG-3471) or a trusted client_id document (ENG-2395). On top of
 * the JWKS URL rules (a host, no credentials): https only, because a registered callback is where
 * authorization codes are delivered; no fragment at all, not even an empty `#` (RFC 6749 §3.1.2); no
 * `*`, so nobody configures a wildcard expecting it to match — the allowlist compares exact strings;
 * and not a loopback host, because Better Auth refuses loopback redirects for the `web` clients these
 * register as, so such an entry could never be used.
 */
const isLoopbackHostname = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "[::1]" ||
  hostname.startsWith("127.");

const isExactPublicHttpsUrl = (value: string): boolean => {
  if (!isValidMcpOauthJwksUrl(value) || value.includes("#") || value.includes("*")) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !isLoopbackHostname(url.hostname);
};

/**
 * A comma-separated env list of exact https URLs, each checked by `isValid` with `message` on failure.
 * Blank, and empty entries from a stray comma, count as unset. Shared by the lists that hold exact URLs an
 * operator adds to a built-in MCP allowlist, so each differs only in what an entry must satisfy.
 */
const exactUrlList = (isValid: (value: string) => boolean, message: string) =>
  z.preprocess(
    (value) => {
      if (typeof value !== "string") return value;
      const entries = value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      return entries.length > 0 ? entries : undefined;
    },
    z.array(z.url().refine(isValid, { message })).optional()
  );

export const ZDcrRedirectUriList = exactUrlList(
  isExactPublicHttpsUrl,
  "MCP_DCR_ALLOWED_REDIRECT_URIS entries must be exact, non-loopback https URLs without credentials, a fragment or a wildcard"
);

/**
 * An exact Client ID Metadata Document URL an operator trusts (ENG-2395). It is compared to the `client_id`
 * a client presents as a plain string, so it has to be the canonical form `new URL()` produces: an entry
 * with an upper-case host, a default port or a dot segment would never match and silently do nothing. The
 * plugin additionally refuses a `client_id` without a path, so a bare origin is rejected here too.
 */
const isValidCimdClientId = (value: string): boolean => {
  if (!isExactPublicHttpsUrl(value)) return false;
  const url = new URL(value);
  return url.href === value && url.pathname !== "/";
};

export const ZCimdClientIdList = exactUrlList(
  isValidCimdClientId,
  "MCP_CIMD_ALLOWED_CLIENT_IDS entries must be exact, canonical, non-loopback https URLs with a path and no credentials, fragment or wildcard"
);
