import "server-only";
import { logger } from "@formbricks/logger";
import { getRequestHeaders } from "@/lib/request-scope";
import { loggableError } from "@/lib/utils/loggable-error";
import { auth } from "@/modules/auth/lib/auth";
import { getActiveSessionByToken } from "@/modules/auth/lib/proxy-session";
import { getSessionTokenFromCookieHeader } from "@/modules/auth/lib/session-cookie";

/** The cookie a `Set-Cookie` value sets: its name and raw value, before any attribute. */
const parseSetCookie = (setCookie: string): { name: string; value: string } | null => {
  const pair = setCookie.split(";", 1)[0];
  const eq = pair.indexOf("=");
  if (eq === -1) return null;
  return { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim() };
};

/**
 * The session token in the session cookie Better Auth set, or `null` when it set none. Turning 2FA on
 * or off replaces the caller's session, and this is the only place the new token appears: the endpoints'
 * bodies carry the old one or none. When the cookie is set more than once, the last one is the session
 * the browser keeps.
 *
 * The cookie is signed (`<token>.<signature>`, URL-encoded). The signature is not checked here: the value
 * comes from Better Auth in this process, not from the request, and it only picks which session to spare.
 */
const readNewSessionToken = async (setCookieHeaders: Headers): Promise<string | null> => {
  const { authCookies } = await auth.$context;
  const sessionCookieName = authCookies.sessionToken.name;
  // The last one wins, as in the browser: a hook that refreshed the old session can set it first.
  const value = setCookieHeaders
    .getSetCookie()
    .map(parseSetCookie)
    .findLast((cookie) => cookie?.name === sessionCookieName)?.value;
  if (!value) return null;
  const signed = decodeURIComponent(value);
  const dot = signed.lastIndexOf(".");
  return dot > 0 ? signed.slice(0, dot) : null;
};

/**
 * The session to keep when a 2FA change signs the user's other sessions out: the one Better Auth minted for
 * this browser, or, when it minted none, this request's own session if it is still live and the user's.
 *
 * Better Auth replaces the session only when the session's cached user says 2FA is off (`verifyTOTP`). A
 * session cached before a pre-6.3 removal still says it is on, though the database says off, so the
 * confirmation that turns it back on mints no session; without this fallback the caller would be signed
 * out with the rest. `null` when neither exists or they can't be read: then every session goes.
 */
export const readSessionTokenToKeep = async (
  userId: string,
  setCookieHeaders: Headers
): Promise<string | null> => {
  // The change has committed by now: a failed read must not skip the sign-out and the mail that follow, so
  // it keeps nothing, and every session goes.
  try {
    const minted = await readNewSessionToken(setCookieHeaders);
    if (minted) return minted;
    // The signed cookie the request came with, checked against the live session row, as proxy checks it.
    const current = getSessionTokenFromCookieHeader((await getRequestHeaders()).get("cookie"));
    const live = await getActiveSessionByToken(current);
    return live?.userId === userId ? current : null;
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId },
      "Could not read the session to keep after a 2FA change"
    );
    return null;
  }
};

/**
 * Copy the cookies Better Auth set onto the route's response, so the replaced session reaches the browser.
 * The `nextCookies` plugin also mirrors them into Next's cookie store; Next merges the two by cookie name
 * with the response's own winning, so each cookie is sent once.
 */
export const withSetCookies = (response: Response, setCookieHeaders: Headers): Response => {
  for (const setCookie of setCookieHeaders.getSetCookie()) {
    response.headers.append("Set-Cookie", setCookie);
  }
  return response;
};
