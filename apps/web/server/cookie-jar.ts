import { RequestCookies, ResponseCookies } from "@edge-runtime/cookies";
import type { TRequestCookie, TRequestCookies } from "@/lib/request-scope/cookies";

/**
 * The cookies of one request in the API server: what the client sent, and what the handler set. Code
 * that runs under both servers must not be able to tell this from the cookie store of a Next.js route
 * handler, so it is built on the library Next.js builds its own on (`@edge-runtime/cookies`, the
 * version Next.js bundles) and follows the same steps: reads see the request's cookies with this
 * request's writes on top, and the writes are merged into the response the way Next.js merges them.
 */
/** What reading a request's cookies needs. */
export type TCookieReader = Pick<TRequestCookies, "get">;

export type TCookieJar = TRequestCookies & {
  /**
   * Add what the handler wrote to the response's headers. As in Next.js, a cookie the response sets
   * itself wins over a write of the same name, and once there is any write every `Set-Cookie` of the
   * response is written again in the library's form. Without a write the headers are left alone.
   */
  applyTo: (responseHeaders: Headers) => void;
};

export const createCookieJar = (cookieHeader: string | null): TCookieJar => {
  const requestHeaders = new Headers();
  if (cookieHeader !== null) requestHeaders.set("cookie", cookieHeader);

  // What a read sees. Seeded once from the request, in one pass: seeding a `ResponseCookies` instead
  // rewrites every `Set-Cookie` header on each insert, which is quadratic in the number of cookies
  // and would let one request with a full `Cookie` header hold the event loop.
  const visible = new Map<string, TRequestCookie>();
  for (const cookie of new RequestCookies(requestHeaders).getAll()) visible.set(cookie.name, cookie);
  // Only what the handler wrote, in the library's form.
  const written = new ResponseCookies(new Headers());

  const record = (name: string): void => {
    const cookie = written.get(name);
    if (cookie) visible.set(name, cookie);
  };

  return {
    get: (name) => visible.get(name),
    getAll: () => [...visible.values()],
    has: (name) => visible.has(name),
    set: (name, value, options) => {
      written.set(name, value, options);
      record(name);
    },
    // As in Next.js, a deleted cookie stays readable as an empty, expired one.
    delete: (name) => {
      written.delete(name);
      record(name);
    },
    applyTo: (responseHeaders) => {
      // In the order Next.js sends them: a cookie the request already had keeps its place.
      const writes = [...visible.keys()].flatMap((name) => written.get(name) ?? []);
      if (writes.length === 0) return;
      const responseCookies = new ResponseCookies(responseHeaders);
      const own = responseCookies.getAll();
      for (const cookie of writes) responseCookies.set(cookie);
      for (const cookie of own) responseCookies.set(cookie);
    },
  };
};
