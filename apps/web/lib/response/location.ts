import { type TResponseCoordinates, normalizeCoordinates } from "@formbricks/types/responses";

/**
 * The latitude and longitude a new response records, for the public client ingest routes. The same
 * rule as {@link import("./country").resolveResponseCountry}, for a pair instead of a code.
 *
 * A pair the host set explicitly wins: a link survey's `?latitude=` and `?longitude=`, or both handed
 * to `setEmbeddedData` / `track({ hiddenFields })`, which the renderer sends as `meta.latitude` and
 * `meta.longitude`. The survey owner may know better than an IP guess, and without this a self-hosted
 * instance with no CDN in front could never record a location at all.
 *
 * Without one, the CDN headers: `CF-IPLatitude`/`CF-IPLongitude` (Cloudflare, sent only when the zone
 * adds visitor location headers), then `CloudFront-Viewer-Latitude`/`-Longitude` (AWS CloudFront, sent
 * only when the origin request policy includes them). Formbricks runs no GeoIP lookup of its own, so
 * with neither the pair stays unset. Each source counts only as a whole, valid pair
 * (`normalizeCoordinates`), so the two halves never come from different places.
 */
export const resolveResponseLocation = (
  clientLatitude: unknown,
  clientLongitude: unknown,
  requestHeaders: Headers
): TResponseCoordinates | undefined =>
  normalizeCoordinates(clientLatitude, clientLongitude) ??
  normalizeCoordinates(requestHeaders.get("CF-IPLatitude"), requestHeaders.get("CF-IPLongitude")) ??
  normalizeCoordinates(
    requestHeaders.get("CloudFront-Viewer-Latitude"),
    requestHeaders.get("CloudFront-Viewer-Longitude")
  );
