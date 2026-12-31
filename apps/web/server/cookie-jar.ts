import { RequestCookies, ResponseCookies } from "@edge-runtime/cookies";
import type { TRequestCookies } from "@/lib/request-scope/cookies";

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

  const store = new ResponseCookies(new Headers());
  for (const cookie of new RequestCookies(requestHeaders).getAll()) store.set(cookie);
  const written = new Set<string>();

  return {
    get: (name) => store.get(name),
    getAll: () => store.getAll(),
    has: (name) => store.has(name),
    set: (name, value, options) => {
      store.set(name, value, options);
      written.add(name);
    },
    delete: (name) => {
      store.delete(name);
      written.add(name);
    },
    applyTo: (responseHeaders) => {
      if (written.size === 0) return;
      const responseCookies = new ResponseCookies(responseHeaders);
      const own = responseCookies.getAll();
      for (const cookie of store.getAll()) {
        if (written.has(cookie.name)) responseCookies.set(cookie);
      }
      for (const cookie of own) responseCookies.set(cookie);
    },
  };
};
