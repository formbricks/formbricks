import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, setShouldSkipSessionRefresh } from "better-auth/api";
import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import { getRequestCookies, getRequestHeaders } from "@/lib/request-scope";

/**
 * Better Auth's `nextCookies` plugin, on the request scope in place of `next/headers`, so that it does
 * the same thing under Next.js and in the API server (ADR 0131). `nextCookies` reaches for
 * `next/headers` itself, which has no request to read outside Next.js: there it silently writes no
 * cookie at all.
 *
 * What it does, as `nextCookies` does (better-auth 1.7 `integrations/next-js`):
 * - A call made in code (`auth.api.*`), not through the HTTP handler, has no response of its own to
 *   carry `Set-Cookie`. The cookies it sets are written to the request's cookies instead.
 * - A session read while a Server Component renders must not refresh the session: the render cannot
 *   write the refreshed cookie, and the database and the browser would disagree.
 *
 * It must stay the last plugin, so it sees the cookies every other plugin's hooks set.
 */

const isOutsideRequest = (error: unknown): boolean =>
  error instanceof Error && error.message.includes("outside a request scope");

type TRouterFlagged = { _flag?: unknown };
const isHttpHandlerCall = (context: object): boolean => (context as TRouterFlagged)._flag === "router";

export const requestScopeCookies = (): BetterAuthPlugin => ({
  id: "request-scope-cookies",
  hooks: {
    before: [
      {
        matcher: (context) => context.path === "/get-session",
        handler: createAuthMiddleware(async (context) => {
          if (isHttpHandlerCall(context)) return;
          let headers: Headers;
          try {
            headers = await getRequestHeaders();
          } catch {
            return;
          }
          // A Server Component render sends `RSC: 1` and no `next-action`.
          if (headers.get("RSC") === "1" && !headers.get("next-action"))
            await setShouldSkipSessionRefresh(true);
        }),
      },
    ],
    after: [
      {
        matcher: () => true,
        handler: createAuthMiddleware(async (context) => {
          if (isHttpHandlerCall(context)) return;
          const responseHeaders = context.context.responseHeaders;
          if (!(responseHeaders instanceof Headers)) return;
          const setCookie = responseHeaders.get("set-cookie");
          if (!setCookie) return;

          let cookies: Awaited<ReturnType<typeof getRequestCookies>>;
          try {
            cookies = await getRequestCookies();
          } catch (error) {
            // A job or start-up code: there is no response to carry a cookie.
            if (isOutsideRequest(error)) return;
            throw error;
          }
          for (const [name, cookie] of parseSetCookieHeader(setCookie)) {
            if (!name) continue;
            try {
              cookies.set(name, cookie.value, toCookieOptions(cookie));
            } catch {
              // A Server Component render cannot write cookies; the read still succeeds.
            }
          }
        }),
      },
    ],
  },
});
