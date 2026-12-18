import type { CimdOptions } from "@better-auth/cimd";

type TFetchClientMetadataResource = CimdOptions["fetchClientMetadataResource"];

/**
 * How long a fetched Client ID Metadata Document is reused at least, whatever its `Cache-Control` says
 * (ENG-2395). Every listed client_id can be sent to `/authorize` by anyone, so a document the plugin
 * may not cache (vscode.dev sends `no-store`) would cost one fetch per anonymous request, and about 30 a
 * minute would hold that origin's fetch budget and refuse real sign-ins. With this floor a document is
 * fetched at most once per window per replica, however many requests name it. The lifetime the wrapper
 * actually generates is a little longer: see `DOCUMENT_FRESHNESS_FLOOR_SECONDS`. The CIMD draft allows
 * fetching "less often than requested by the cache headers" for this (draft-03 §6.2). Five minutes is
 * the max-age claude.ai and chatgpt.com send.
 */
export const MIN_DOCUMENT_FRESHNESS_SECONDS = 300;

/**
 * The plugin's deadline for the whole fetch, body read included (`FETCH_TIMEOUT_MS` in @better-auth/cimd
 * 1.7.30, not exported). The wrapper stamps `Date` when the headers arrive, but the plugin computes the
 * entry's expiry only after it has read and validated the body, which can take until this deadline
 * (assuming its abort timer fires on time). `mcp-cimd-fetch.test.ts` checks the plugin against this value.
 */
export const PLUGIN_FETCH_DEADLINE_SECONDS = 5;

/**
 * The lifetime the wrapper requires and generates: the floor, plus the longest body read, plus one second
 * because `Date` has one-second granularity. What is left when the plugin caches the entry is then at least
 * `MIN_DOCUMENT_FRESHNESS_SECONDS`.
 */
export const DOCUMENT_FRESHNESS_FLOOR_SECONDS =
  MIN_DOCUMENT_FRESHNESS_SECONDS + PLUGIN_FETCH_DEADLINE_SECONDS + 1;
const FLOOR_CACHE_CONTROL = `max-age=${DOCUMENT_FRESHNESS_FLOOR_SECONDS}`;

/** Cache-Control parsed exactly as the plugin parses it (`parseCacheControl` in @better-auth/cimd). */
const parseCacheControl = (value: string | null) => {
  const directives = new Map<string, string | true>();
  const duplicates = new Set<string>();
  for (const rawDirective of value?.split(",") ?? []) {
    const [rawName, ...rawValue] = rawDirective.trim().split("=");
    const name = rawName?.toLowerCase();
    if (!name) continue;
    if (directives.has(name)) duplicates.add(name);
    const joinedValue = rawValue.join("=").trim();
    directives.set(name, joinedValue ? joinedValue.replace(/^"|"$/g, "") : true);
  }
  return { directives, duplicates };
};

/** As the plugin's `parseNonNegativeSeconds`. */
const parseSeconds = (value: string | true | null | undefined): number | null => {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) ? seconds : null;
};

/** The response's age as the plugin counts it: the larger of `Age` and the time since `Date`. */
const currentAgeSeconds = (headers: Headers): number => {
  const date = Date.parse(headers.get("date") ?? "");
  const sinceDate = Number.isFinite(date) ? Math.max(0, (Date.now() - date) / 1_000) : 0;
  return Math.max(sinceDate, parseSeconds(headers.get("age")) ?? 0);
};

/**
 * What an `Expires` header leaves of the response's lifetime, in seconds, as the plugin counts it:
 * `Expires` minus `Date` (or now, without a valid one) minus the current age. `null` when `Expires` is not a
 * date, in which case the plugin falls back to its own revalidation interval.
 */
const expiresLifetimeSeconds = (headers: Headers, expires: string): number | null => {
  const expiresAt = Date.parse(expires);
  if (!Number.isFinite(expiresAt)) return null;
  const date = Date.parse(headers.get("date") ?? "");
  const responseDate = Number.isFinite(date) ? date : Date.now();
  return (expiresAt - responseDate) / 1_000 - currentAgeSeconds(headers);
};

const variesByEverything = (headers: Headers): boolean =>
  (headers.get("vary") ?? "").split(",").some((field) => field.trim() === "*");

/**
 * Whether the plugin's `computeExpiresAt` keeps these headers fresh for at least the floor on its own. A 304
 * counts only with its own max-age: the plugin fills every header a 304 leaves out (`Cache-Control`,
 * `Expires`) from the stored 200, which the wrapper never sees, so anything else could shorten the entry.
 */
const isFreshForFloor = (headers: Headers, isRevalidation: boolean): boolean => {
  if (variesByEverything(headers)) return false;
  const { directives, duplicates } = parseCacheControl(headers.get("cache-control"));
  if (directives.has("no-store") || directives.has("private") || directives.has("no-cache")) return false;
  const applicable = directives.has("s-maxage") ? "s-maxage" : "max-age";
  if (!directives.has(applicable)) {
    if (isRevalidation) return false;
    // A 200 without max-age: Expires decides, else the plugin's `metadataRevalidationInterval` (60 minutes).
    const expires = headers.get("expires");
    const lifetime = expires === null ? null : expiresLifetimeSeconds(headers, expires);
    return lifetime === null || lifetime >= DOCUMENT_FRESHNESS_FLOOR_SECONDS;
  }
  const maxAge = duplicates.has(applicable) ? null : parseSeconds(directives.get(applicable));
  if (maxAge === null) return false;
  return maxAge - currentAgeSeconds(headers) >= DOCUMENT_FRESHNESS_FLOOR_SECONDS;
};

/**
 * Wraps the CIMD transport so a document response (200, or a 304 that revalidates one) stays fresh for at
 * least `MIN_DOCUMENT_FRESHNESS_SECONDS`. It only rewrites caching headers: the body, status and every
 * check the plugin makes on them are untouched, and error responses are never made cacheable.
 */
export const withMinimumDocumentFreshness =
  (fetchClientMetadataResource: TFetchClientMetadataResource): TFetchClientMetadataResource =>
  async (input, init) => {
    const response = await fetchClientMetadataResource(input, init);
    // A redirected response is refused by the plugin; rebuilding it would hide `redirected`.
    if ((response.status !== 200 && response.status !== 304) || response.redirected) return response;
    const fresh = isFreshForFloor(response.headers, response.status === 304);
    if (fresh && response.status === 200) return response;

    // On a 304 the plugin takes every caching header the 304 leaves out from the stored 200, so `Date` and
    // `Age` are pinned rather than dropped: an old stored `Date` would otherwise expire the entry at once. A
    // stored `Expires` or `Vary` can still be inherited; with max-age set the plugin ignores `Expires`, and a
    // stored `Vary: *` would never have been cached.
    const headers = new Headers(response.headers);
    const now = new Date().toUTCString();
    if (fresh) {
      if (!headers.has("date")) headers.set("date", now);
      if (!headers.has("age")) headers.set("age", "0");
    } else {
      headers.set("cache-control", FLOOR_CACHE_CONTROL);
      headers.set("date", now);
      headers.set("age", "0");
      headers.delete("expires");
      headers.delete("vary");
    }
    // A 304 has no body, and a Response with status 304 refuses one.
    const body = response.status === 304 ? null : response.body;
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  };
