import "server-only";
import { ACCOUNT_DELETED_PATH } from "@/modules/account/constants";
import type { TCommittedAuthChange } from "./post-commit-outcome";

/** The auth cookies a signed-in browser carries; their real names come from Better Auth's context. */
export interface TSessionCookieNames {
  sessionToken: string;
  sessionData: string;
  dontRememberToken: string;
}

/** A cookie's name as Better Auth's parsers read it: trimmed, and none for a segment without `=`. */
const cookieNameOf = (pair: string): string | null => {
  const eq = pair.indexOf("=");
  return eq === -1 ? null : pair.slice(0, eq).trim();
};

/** A cookie Better Auth would expire on sign-out: the session cookies, and the cache cookie's chunks. */
const isSessionCookie = (names: TSessionCookieNames, name: string): boolean =>
  name === names.sessionToken ||
  name === names.dontRememberToken ||
  name === names.sessionData ||
  (name.startsWith(`${names.sessionData}.`) && /^\d+$/.test(name.slice(names.sessionData.length + 1)));

/**
 * `Set-Cookie` values that expire every session cookie the request carried, as Better Auth's
 * `deleteSessionCookie` would have: the token, the cache cookie and its chunks, and the remember flag.
 */
export const expiredSessionCookies = (request: Request, names: TSessionCookieNames): string[] => {
  const present = (request.headers.get("cookie") ?? "")
    .split(";")
    .map(cookieNameOf)
    .filter((name): name is string => name !== null && isSessionCookie(names, name));
  return [...new Set([names.sessionToken, names.sessionData, ...present])].map(
    (name) =>
      `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${name.startsWith("__Secure-") ? "; Secure" : ""}`
  );
};

/** A same-site path to send the browser to, or `null` for anything that could leave the site. */
const sameSitePath = (value: string | null): string | null =>
  value?.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") ? value : null;

/**
 * What a deletion request answers when the user was deleted but Better Auth then failed it, because its
 * session-cache cleanup threw after the commit (1.7.28+). The account is gone, so the browser must not
 * look signed in to it: the session cookies are expired, and the answer is the one a clean deletion gives.
 *
 * - `POST /delete-user` (the delete dialog): Better Auth's success body, so the dialog signs out and
 *   redirects as it does after any deletion.
 * - `GET /delete-user/callback` (the emailed link): a redirect to the link's same-site `callbackURL`, or
 *   to the account-deleted page.
 */
export const deletedAccountResponse = (
  request: Request,
  path: string,
  names: TSessionCookieNames
): Response => {
  const headers = new Headers();
  for (const cookie of expiredSessionCookies(request, names)) headers.append("Set-Cookie", cookie);

  if (path === "/delete-user/callback") {
    const callback = sameSitePath(new URL(request.url).searchParams.get("callbackURL"));
    headers.set("Location", new URL(callback ?? ACCOUNT_DELETED_PATH, request.url).toString());
    return new Response(null, { status: 302, headers });
  }

  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ success: true, message: "User deleted" }), { status: 200, headers });
};

/** The routes whose committed change this module answers for, by the change they commit. */
const PATHS_BY_CHANGE: Record<TCommittedAuthChange["kind"], ReadonlySet<string>> = {
  "account-deletion": new Set(["/delete-user", "/delete-user/callback"]),
  "password-reset": new Set(["/reset-password"]),
};

/** Whether a request to `path` committed the change Better Auth then failed to finish. */
export const isCommittedChangeOn = (
  committed: TCommittedAuthChange | undefined,
  path: string
): committed is TCommittedAuthChange => committed !== undefined && PATHS_BY_CHANGE[committed.kind].has(path);

/**
 * What the native `POST /reset-password` answers when the password changed but Better Auth then failed the
 * request. Better Auth's success body, plus whether every other device is signed out.
 */
export const resetPasswordResponse = (otherSessionsSignedOut: boolean): Response =>
  Response.json(otherSessionsSignedOut ? { status: true } : { status: true, otherSessionsSignedOut: false });
