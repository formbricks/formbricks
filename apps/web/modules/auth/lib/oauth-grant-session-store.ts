import { APIError } from "better-auth/api";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";
import { getActiveSessionByToken } from "./proxy-session";

/**
 * The routes that turn a session into a credential or grant that outlives it: `authorize` mints an
 * authorization code when a consent already covers the request, `consent` records the approval and mints
 * one, `continue` resumes a pending authorization after sign-in or organization selection, and
 * `update-consent` widens the scopes a stored consent covers, so the next `authorize` skips the consent
 * screen. A code exchanges for tokens that survive every revocation of the session. `delete-consent` only
 * removes a grant and the `get-consent*` routes only read, so they stay on the cache.
 */
const OAUTH_GRANT_PATHS: ReadonlySet<string> = new Set([
  "/oauth2/authorize",
  "/oauth2/consent",
  "/oauth2/continue",
  "/oauth2/update-consent",
]);

// The matcher below must read a cookie name the way Better Auth's parsers do. `better-auth-trust-device-gate.ts`
// carries an older copy that does not (ENG-7559); fix both together when that ticket is picked up.

/** `<name>` and its chunks `<name>.0`, `<name>.1`, …: Better Auth splits a large cookie cache value. */
const isCookieNamedOrChunkOf = (cookieName: string, name: string): boolean =>
  name === cookieName ||
  (name.startsWith(`${cookieName}.`) && /^\d+$/.test(name.slice(cookieName.length + 1)));

/**
 * The readers (better-call's and Better Auth's `parseCookies`) trim whitespace around the cookie name, so
 * `session_data =jwt` is the cache cookie to them. Match the same way: trim the name, and ignore a segment
 * with no `=`, which neither parser reads. `String.trim` removes a superset of what they do, which only
 * over-strips.
 */
const cookieNameOf = (pair: string): string | null => {
  const eq = pair.indexOf("=");
  return eq === -1 ? null : pair.slice(0, eq).trim();
};

/** The `Cookie` header without the segments `matches` selects by name. Keeps segments with no `=`. */
const withoutCookies = (cookieHeader: string, matches: (name: string) => boolean): string =>
  cookieHeader
    .split(";")
    .filter((pair) => {
      const name = cookieNameOf(pair);
      return name === null || !matches(name);
    })
    .join(";")
    .trim();

const withoutCookieAndChunks = (cookieHeader: string, cookieName: string): string =>
  withoutCookies(cookieHeader, (name) => isCookieNamedOrChunkOf(cookieName, name));

/**
 * Better Auth `before` hook (GHSA-fvxx-76fc-893x): the OAuth provider resolves the browser's session with
 * `getSessionFromCtx`, which trusts a valid `session_data` cookie (`session.cookieCache`, 5 minutes)
 * without reading Redis or Postgres. A session revoked in both stores could therefore still mint an
 * authorization code. Better Auth 1.7.29 re-reads the store on its own sensitive routes
 * (`sensitiveSessionMiddleware`, two-factor, admin, device authorization, phone number), but not on these.
 *
 * Dropping the cache cookie from the request makes every later `getSessionFromCtx` on it, the endpoint's
 * and our own consent hooks', fall through to the session store, which is authoritative: the session token
 * cookie alone still identifies the session, and the response re-issues the cache for a live one. Other
 * routes keep the cache, so the cost is one store read on three routes a person reaches a handful of times
 * per authorization.
 *
 * "The session store" is Redis first, though: Better Auth's `findSession` serves a session from Redis
 * whenever the entry is there, and only a revoked-before marker refuses it. When a revocation's Redis step
 * fails after the rows are gone (Better Auth 1.7.28+ throws then; earlier versions swallowed it), the
 * cached session would still mint a grant here for up to a day (ENG-7687). So these routes also require
 * the session's Postgres row, the check `getSession` makes on every request (`isSessionLive`): without a
 * live row the session cookie is dropped too, and Better Auth answers as for a signed-out browser. The
 * token is read with Better Auth's own `getSignedCookie`, so a header written by hand (whitespace around
 * the name, a quoted value, a duplicate) can't show this hook one token and Better Auth another.
 *
 * It edits `ctx.headers` in place instead of returning a context patch: Better Auth applies a patch only
 * after the whole hook has run, and our consent hooks read the session first and park it on the shared
 * context, where the endpoint would reuse the cached one. This must run before them. `ctx.headers` is the
 * request's own copy, not the caller's `Headers`.
 */
export const oauthGrantReadsSessionStoreBeforeHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (!OAUTH_GRANT_PATHS.has(ctx.path)) return;

  // The cookies' real names carry Better Auth's configured prefix (`__Secure-` over https).
  const cacheCookieName = ctx.context.authCookies.sessionData.name;
  const tokenCookieName = ctx.context.authCookies.sessionToken.name;

  const tokenWithoutRow = await signedTokenWithoutRow(ctx, tokenCookieName);

  if (!ctx.headers) {
    // Better Auth then reads the cookie from `ctx.request`, which this hook must not edit. Every caller in
    // the app goes through HTTP or passes `headers`; refuse rather than let a request-only call keep the
    // cache or a session without its row.
    const requestCookie = ctx.request?.headers.get("cookie");
    if (requestCookie && withoutCookieAndChunks(requestCookie, cacheCookieName) !== requestCookie.trim()) {
      throw new APIError("BAD_REQUEST", { message: "Session cache cookie is not accepted on this route" });
    }
    if (tokenWithoutRow) throw sessionNoLongerValid();
    return;
  }

  const cookieHeader = ctx.headers.get("cookie");
  if (!cookieHeader) return;

  let stripped = withoutCookieAndChunks(cookieHeader, cacheCookieName);
  // Every segment Better Auth would read as the token, whatever the spacing, goes.
  if (tokenWithoutRow) stripped = withoutCookies(stripped, (name) => name === tokenCookieName);
  if (stripped !== cookieHeader.trim()) ctx.headers.set("cookie", stripped);
};

/**
 * Refuses a session an earlier step already resolved on the context unless its row is live: it is what
 * Better Auth would use. One without a token can't be checked, so it is refused too. Then reads the session
 * token exactly as Better Auth will, from `ctx.headers` or, without them, `ctx.request`, and says whether it
 * names a session without a live row. When that is the context session, whose row went between the two
 * reads, dropping the cookie would leave the context session for the endpoint to use, so it refuses.
 */
const signedTokenWithoutRow = async (ctx: AuthHookContext, tokenCookieName: string): Promise<boolean> => {
  const contextSession = ctx.context.session;
  const contextToken = contextSession?.session?.token;
  if (contextSession && !(contextToken && (await hasLiveRow(contextToken)))) throw sessionNoLongerValid();

  const token = await ctx.getSignedCookie(tokenCookieName, ctx.context.secret);
  const withoutRow = typeof token === "string" && token !== "" && !(await hasLiveRow(token));
  if (withoutRow && token === contextToken) throw sessionNoLongerValid();
  return withoutRow;
};

const sessionNoLongerValid = (): APIError =>
  new APIError("UNAUTHORIZED", { message: "Session is no longer valid" });

/** Whether the session's Postgres row is live: present, unexpired, and its user active. */
const hasLiveRow = async (token: string): Promise<boolean> => (await getActiveSessionByToken(token)) !== null;
