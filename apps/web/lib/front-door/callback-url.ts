import { WEBAPP_URL } from "@/lib/constants";
import { getValidatedCallbackUrl } from "@/lib/utils/url";

export const INVALID_CALLBACK_URL_BODY = { error: "Invalid callback URL" } as const;

export type TCallbackUrlDecision =
  | { kind: "continue" }
  /** Not a safe URL of this instance: refused with 400 and `INVALID_CALLBACK_URL_BODY`. */
  | { kind: "invalid" }
  /** The browser already has a session: sent to the URL, and the page or route does not run. */
  | { kind: "redirect"; url: string };

/**
 * What the front of the application does with a `callbackUrl` query parameter before a page or a route
 * runs. The one gate for both fronts: Proxy, and the API server for the requests it answers itself.
 *
 * A signed-in browser is redirected without the route running, so a link that signs in (SSO recovery,
 * for one) cannot replace an existing session. The session is looked up only for a valid URL.
 */
export const decideCallbackUrl = async (
  callbackUrl: string | null,
  hasSession: () => Promise<boolean>
): Promise<TCallbackUrlDecision> => {
  if (!callbackUrl) return { kind: "continue" };
  const url = getValidatedCallbackUrl(callbackUrl, WEBAPP_URL);
  if (url === null) return { kind: "invalid" };
  return (await hasSession()) ? { kind: "redirect", url } : { kind: "continue" };
};

/**
 * The decision as the response the API server writes, matching what Next.js sends for Proxy's.
 * `listenOrigin` is the address the server listens on: Next.js writes a redirect to that origin as a
 * path, and any other in full.
 */
export const getCallbackUrlResponse = async (
  url: URL,
  listenOrigin: string,
  hasSession: () => Promise<boolean>
): Promise<Response | null> => {
  const decision = await decideCallbackUrl(url.searchParams.get("callbackUrl"), hasSession);
  if (decision.kind === "continue") return null;
  if (decision.kind === "invalid") {
    return Response.json(INVALID_CALLBACK_URL_BODY, { status: 400, headers: { vary: "Accept-Encoding" } });
  }
  const target = new URL(decision.url);
  const location =
    target.origin === listenOrigin ? `${target.pathname}${target.search}${target.hash}` : target.href;
  // The target as the body, as bytes: a string body would add a content type Next.js does not send.
  return new Response(new TextEncoder().encode(location), { status: 307, headers: { location } });
};
