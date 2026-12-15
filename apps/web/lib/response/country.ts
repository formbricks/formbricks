import { normalizeCountryCode } from "@formbricks/types/responses";

/**
 * The country a new response records, for the public client ingest routes.
 *
 * A country the host set explicitly wins: a link survey's `?country=`, or `country` handed to
 * `setEmbeddedData` / `track({ hiddenFields })`, which the renderer sends as `meta.country`. The
 * survey owner knows something the CDN only guesses from the IP, and without this a self-hosted
 * instance with no CDN in front could never record a country at all.
 *
 * Without one, the CDN header: `CF-IPCountry` (Cloudflare), then `CloudFront-Viewer-Country` (AWS
 * CloudFront). Formbricks runs no GeoIP lookup of its own, so with neither the country stays unset.
 *
 * Only an assigned two-letter code is kept, from either source. Without a CDN in front, a respondent
 * can send those headers themselves, and the country reaches exports, filters and workflows (ADR
 * 0089); Cloudflare's own `XX` (unknown) and `T1` (Tor) are no country either.
 */
export const resolveResponseCountry = (clientCountry: unknown, requestHeaders: Headers): string | undefined =>
  normalizeCountryCode(clientCountry) ??
  normalizeCountryCode(requestHeaders.get("CF-IPCountry")) ??
  normalizeCountryCode(requestHeaders.get("CloudFront-Viewer-Country"));

/**
 * A response's `meta` as a management route stores it: a `country` the caller set kept only as an
 * assigned two-letter code, any other value dropped, the rest unchanged. The client routes resolve
 * theirs with {@link resolveResponseCountry}.
 */
export const keepCountryCode = <TMeta extends { country?: string }>(
  meta: TMeta | undefined
): TMeta | undefined => {
  if (meta?.country === undefined) return meta;
  const { country, ...rest } = meta;
  const code = normalizeCountryCode(country);
  return (code === undefined ? rest : { ...rest, country: code }) as TMeta;
};
