import "server-only";
import { ACCOUNT_DELETED_PATH } from "@/modules/account/constants";
import { cookieNameOf } from "./cookie-name";
import {
  ACCOUNT_DELETION_PATHS,
  PASSWORD_RESET_PATH,
  type TCommittedAuthChange,
} from "./post-commit-outcome";

/** The attributes Better Auth sets a cookie with (`authCookies.*.attributes`); the expiry must match them. */
export interface TCookieAttributes {
  path?: string;
  domain?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: string | boolean;
  partitioned?: boolean;
}

/** A Better Auth cookie: its real name (prefix included) and its attributes, from Better Auth's context. */
export interface TAuthCookie {
  name: string;
  attributes: TCookieAttributes;
}

/** The auth cookies a signed-in browser carries. */
export interface TSessionCookies {
  sessionToken: TAuthCookie;
  sessionData: TAuthCookie;
  dontRememberToken: TAuthCookie;
}

/** `SameSite=…` as Better Auth writes it: `true` means `Strict`, a string is capitalized, `false` omits it. */
const sameSiteAttribute = (sameSite: string | boolean | undefined): string | null => {
  if (sameSite === true) return "SameSite=Strict";
  if (typeof sameSite !== "string" || !sameSite) return null;
  return `SameSite=${sameSite[0].toUpperCase()}${sameSite.slice(1)}`;
};

/**
 * Whether the expiry needs `Secure`: when the cookie had it, and wherever better-call's `resolveCookie`
 * forces it (a partitioned cookie, `SameSite=None`, a `__Secure-`/`__Host-` name). A browser ignores an
 * expiry for such a cookie without it.
 */
const requiresSecure = (name: string, attributes: TCookieAttributes): boolean =>
  attributes.secure === true ||
  attributes.partitioned === true ||
  (typeof attributes.sameSite === "string" && attributes.sameSite.toLowerCase() === "none") ||
  name.startsWith("__Secure-") ||
  name.startsWith("__Host-");

/**
 * The `Set-Cookie` value that expires `name`, with the attributes it was set with. It carries `Expires` as well
 * as `Max-Age=0`: when a route has also set cookies through Next's `cookies()` (Better Auth's `nextCookies`),
 * Next re-serializes the response's cookies and drops a zero `Max-Age`, which would leave an empty session
 * cookie instead of an expired one.
 */
const expiryOf = (name: string, attributes: TCookieAttributes): string =>
  [
    `${name}=`,
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    `Path=${attributes.path ?? "/"}`,
    attributes.domain ? `Domain=${attributes.domain}` : null,
    attributes.httpOnly === false ? null : "HttpOnly",
    sameSiteAttribute(attributes.sameSite),
    requiresSecure(name, attributes) ? "Secure" : null,
    attributes.partitioned ? "Partitioned" : null,
  ]
    .filter(Boolean)
    .join("; ");

/**
 * `Set-Cookie` values that expire every session cookie the request carried, as Better Auth's
 * `deleteSessionCookie` would have: the token, the cache cookie and its chunks (`<name>.0`, `<name>.1`, …),
 * and the remember flag. The token and the cache cookie are always expired.
 */
export const expiredSessionCookies = (request: Request, cookies: TSessionCookies): string[] =>
  expiredSessionCookiesFor(request.headers.get("cookie"), cookies);

/** `expiredSessionCookies` for a request known only by its `Cookie` header (a route handler's `headers()`). */
export const expiredSessionCookiesFor = (cookieHeader: string | null, cookies: TSessionCookies): string[] => {
  const { sessionToken, sessionData, dontRememberToken } = cookies;
  const attributesOf = (name: string): TCookieAttributes | null => {
    if (name === sessionToken.name) return sessionToken.attributes;
    if (name === dontRememberToken.name) return dontRememberToken.attributes;
    const isChunk =
      name.startsWith(`${sessionData.name}.`) && /^\d+$/.test(name.slice(sessionData.name.length + 1));
    return name === sessionData.name || isChunk ? sessionData.attributes : null;
  };

  const names = new Set([sessionToken.name, sessionData.name]);
  for (const pair of (cookieHeader ?? "").split(";")) {
    const name = cookieNameOf(pair);
    if (name !== null && attributesOf(name) !== null) names.add(name);
  }
  return [...names].map((name) => expiryOf(name, attributesOf(name) as TCookieAttributes));
};

/** A control character or a backslash: URL parsing strips or rewrites these, so a path holding one is refused. */
// oxlint-disable-next-line no-control-regex -- control characters are exactly what this matches
const UNSAFE_PATH_CHARACTER = /[\\\u0000-\u001f\u007f]/;

/** A fixed origin to resolve against, so the check never depends on the host the request reached us on. */
const PLACEHOLDER_ORIGIN = "https://placeholder.invalid";

/**
 * The `callbackURL` as a path on this site to send the browser to, or `null` when it would leave it. Only a
 * path-absolute value (`/…`, not `//…`) with no control character or backslash is considered; it is
 * resolved against a fixed placeholder origin, must stay there, and must not normalize to a `//` path
 * (dot segments like `/.//evil.test` do). What is sent is the normalized, percent-encoded
 * `pathname + search + hash`, so it is ASCII-safe for the header and needs no further normalizing by the
 * browser. Better Auth's `originCheck` on the route refuses most bad values first; this doesn't depend on it.
 */
const sameSitePath = (value: string | null): string | null => {
  if (!value?.startsWith("/") || value.startsWith("//") || UNSAFE_PATH_CHARACTER.test(value)) return null;
  try {
    const target = new URL(value, PLACEHOLDER_ORIGIN);
    if (target.origin !== PLACEHOLDER_ORIGIN || target.pathname.startsWith("//")) return null;
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
};

/**
 * What a deletion request answers when the user was deleted but Better Auth then failed it, because its
 * session-cache cleanup threw after the write (1.7.28+). The account is gone, so the browser must not
 * look signed in to it: the session cookies are expired, and the answer is the one a clean deletion gives.
 *
 * - `POST /delete-user` (the delete dialog): Better Auth's success body, so the dialog signs out and
 *   redirects as it does after any deletion.
 * - `GET /delete-user/callback` (the emailed link): a redirect to the link's same-site `callbackURL`, or
 *   to the account-deleted page. The `Location` is relative, so the browser stays on the host it used.
 */
export const deletedAccountResponse = (
  request: Request,
  path: string,
  cookies: TSessionCookies
): Response => {
  // It sets or expires cookies, so nothing may cache it.
  const headers = new Headers({ "Cache-Control": "no-store" });
  for (const cookie of expiredSessionCookies(request, cookies)) headers.append("Set-Cookie", cookie);

  if (path === "/delete-user/callback") {
    const callback = sameSitePath(new URL(request.url).searchParams.get("callbackURL"));
    headers.set("Location", callback ?? ACCOUNT_DELETED_PATH);
    return new Response(null, { status: 302, headers });
  }

  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ success: true, message: "User deleted" }), { status: 200, headers });
};

/** Whether a request to `path` made the change Better Auth then failed to finish. */
export const isCommittedChangeOn = (
  committed: TCommittedAuthChange | undefined,
  path: string
): committed is TCommittedAuthChange =>
  committed !== undefined &&
  (committed.kind === "password-reset" ? path === PASSWORD_RESET_PATH : ACCOUNT_DELETION_PATHS.has(path));

/**
 * What the native `POST /reset-password` answers when the password changed but Better Auth then failed the
 * request. Better Auth's success body, plus whether every other device is signed out.
 */
export const resetPasswordResponse = (otherSessionsSignedOut: boolean): Response =>
  Response.json(otherSessionsSignedOut ? { status: true } : { status: true, otherSessionsSignedOut: false }, {
    headers: { "Cache-Control": "no-store" },
  });
