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
 * An exact redirect URI an operator lets anonymous MCP client registration claim (ENG-3471). On top of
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

const isValidDcrRedirectUri = (value: string): boolean => {
  if (!isValidMcpOauthJwksUrl(value) || value.includes("#") || value.includes("*")) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !isLoopbackHostname(url.hostname);
};

const ZDcrRedirectUri = z.url().refine(isValidDcrRedirectUri, {
  message:
    "MCP_DCR_ALLOWED_REDIRECT_URIS entries must be exact, non-loopback https URLs without credentials, a fragment or a wildcard",
});

/** Comma-separated list; blank, and empty entries from a stray comma, count as unset. */
export const ZDcrRedirectUriList = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return entries.length > 0 ? entries : undefined;
}, z.array(ZDcrRedirectUri).optional());
