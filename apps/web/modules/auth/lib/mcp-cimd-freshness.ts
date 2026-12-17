import type { CimdOptions } from "@better-auth/cimd";

type TFetchClientMetadataResource = CimdOptions["fetchClientMetadataResource"];

/**
 * How long a fetched Client ID Metadata Document is reused at least, whatever its `Cache-Control` says
 * (ENG-2395). Every listed client_id can be sent to `/authorize` by anyone, so a document the plugin
 * may not cache (vscode.dev sends `no-store`) would cost one fetch per anonymous request, and about 30 a
 * minute would hold that origin's fetch budget and refuse real sign-ins. With this floor a document is
 * fetched at most once per window per replica, however many requests name it. The CIMD draft allows
 * fetching "less often than requested by the cache headers" for this (draft-03 §6.2). Five minutes is
 * what claude.ai and chatgpt.com already send, so their documents are left as they are.
 */
export const MIN_DOCUMENT_FRESHNESS_SECONDS = 300;

type TDirectives = Map<string, string | undefined>;

/** Cache-Control directives by lowercase name, or `null` when one is repeated (the plugin then refuses to cache). */
const parseCacheControl = (value: string | null): TDirectives | null => {
  const directives: TDirectives = new Map();
  for (const part of value?.split(",") ?? []) {
    const [rawName, ...rest] = part.split("=");
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    if (directives.has(name)) return null;
    directives.set(name, rest.length > 0 ? rest.join("=").trim().replace(/^"|"$/g, "") : undefined);
  }
  return directives;
};

const parseSeconds = (value: string | null | undefined): number | null =>
  value && /^\d+$/.test(value) ? Number(value) : null;

/** The response's age as the plugin counts it: the larger of `Age` and the time since `Date`. */
const currentAgeSeconds = (headers: Headers): number => {
  const date = Date.parse(headers.get("date") ?? "");
  const sinceDate = Number.isFinite(date) ? Math.max(0, (Date.now() - date) / 1_000) : 0;
  return Math.max(sinceDate, parseSeconds(headers.get("age")) ?? 0);
};

const variesByEverything = (headers: Headers): boolean =>
  (headers.get("vary") ?? "").split(",").some((field) => field.trim() === "*");

/** Whether the plugin would keep this response fresh for at least the floor without our help. */
const isFreshForFloor = (headers: Headers): boolean => {
  if (variesByEverything(headers)) return false;
  const directives = parseCacheControl(headers.get("cache-control"));
  if (!directives) return false;
  if (directives.has("no-store") || directives.has("no-cache") || directives.has("private")) return false;
  const lifetime = directives.has("s-maxage") ? directives.get("s-maxage") : directives.get("max-age");
  // No max-age: an Expires date decides, else the plugin's own `metadataRevalidationInterval` (60 minutes).
  if (!directives.has("s-maxage") && !directives.has("max-age")) return headers.get("expires") === null;
  const maxAge = parseSeconds(lifetime);
  if (maxAge === null) return false;
  return maxAge - currentAgeSeconds(headers) >= MIN_DOCUMENT_FRESHNESS_SECONDS;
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
    if (isFreshForFloor(response.headers)) return response;

    const headers = new Headers(response.headers);
    headers.set("cache-control", `max-age=${MIN_DOCUMENT_FRESHNESS_SECONDS}`);
    // Each of these can shorten the lifetime the plugin computes from max-age.
    headers.delete("age");
    headers.delete("date");
    headers.delete("expires");
    headers.delete("vary");
    // A 304 has no body, and a Response with status 304 refuses one.
    const body = response.status === 304 ? null : response.body;
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  };
