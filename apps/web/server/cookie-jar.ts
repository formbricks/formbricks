import type { TRequestCookie, TRequestCookieOptions, TRequestCookies } from "@/lib/request-scope/cookies";

/**
 * The cookies of one request in the API server: what the client sent, and what the handler set. It
 * behaves as the cookie store of a Next.js route handler does, because code that runs under both must
 * not be able to tell them apart: the last of two cookies with one name counts, a cookie set by the
 * handler is readable at once, and each one is written as its own `Set-Cookie` header in the same form.
 */

const decodeValue = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const parseCookieHeader = (header: string | null): Map<string, string> => {
  const cookies = new Map<string, string>();
  for (const pair of (header ?? "").split(/; */)) {
    if (!pair) continue;
    const separator = pair.indexOf("=");
    // A pair without `=` is a flag: Next.js reads it as the name with the value "true".
    if (separator === -1) cookies.set(pair, "true");
    else cookies.set(pair.slice(0, separator), decodeValue(pair.slice(separator + 1)));
  }
  return cookies;
};

type TSetCookie = TRequestCookieOptions & TRequestCookie;

const toExpiresDate = (expires: Date | number): Date =>
  expires instanceof Date ? expires : new Date(expires);

const SAME_SITE = new Set(["strict", "lax", "none"]);
const PRIORITY = new Set(["low", "medium", "high"]);

export const serializeSetCookie = (cookie: TSetCookie): string => {
  const maxAge = typeof cookie.maxAge === "number" ? cookie.maxAge : undefined;
  // Like Next.js: a max age also sets the matching expiry, for clients that only read `Expires`.
  const expires = maxAge === undefined ? cookie.expires : Date.now() + maxAge * 1000;
  const sameSite = typeof cookie.sameSite === "string" ? cookie.sameSite.toLowerCase() : undefined;
  const priority = cookie.priority?.toLowerCase();

  const attributes = [
    `Path=${cookie.path ?? "/"}`,
    expires !== undefined && `Expires=${toExpiresDate(expires).toUTCString()}`,
    maxAge !== undefined && `Max-Age=${maxAge}`,
    cookie.domain && `Domain=${cookie.domain}`,
    cookie.secure && "Secure",
    cookie.httpOnly && "HttpOnly",
    sameSite !== undefined && SAME_SITE.has(sameSite) && `SameSite=${sameSite}`,
    cookie.partitioned && "Partitioned",
    priority !== undefined && PRIORITY.has(priority) && `Priority=${priority}`,
  ].filter((attribute): attribute is string => typeof attribute === "string");

  return [`${cookie.name}=${encodeURIComponent(cookie.value)}`, ...attributes].join("; ");
};

export type TCookieJar = TRequestCookies & {
  /** One `Set-Cookie` value per cookie the handler set or deleted, in the order of their first write. */
  getSetCookieHeaders: () => string[];
};

export const createCookieJar = (cookieHeader: string | null): TCookieJar => {
  const current = parseCookieHeader(cookieHeader);
  const written = new Map<string, TSetCookie>();

  const set: TCookieJar["set"] = (name, value, options) => {
    const cookie = { ...options, name, value };
    written.set(name, cookie);
    current.set(name, value);
  };

  return {
    get: (name) => {
      const value = current.get(name);
      return value === undefined ? undefined : { name, value };
    },
    getAll: () => [...current].map(([name, value]) => ({ name, value })),
    has: (name) => current.has(name),
    set,
    delete: (name) => {
      written.set(name, { name, value: "", expires: new Date(0) });
      current.delete(name);
    },
    getSetCookieHeaders: () => [...written.values()].map(serializeSetCookie),
  };
};
