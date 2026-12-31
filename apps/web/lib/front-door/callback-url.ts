import { WEBAPP_URL } from "@/lib/constants";
import { getValidatedCallbackUrl } from "@/lib/utils/url";

/**
 * What the front of the application does with a `callbackUrl` query parameter on an API request, before
 * any route runs. Proxy (`handleAuth` in proxy.ts) does it in a single-process container; the API server
 * calls this for the routes it answers itself. Keep the two the same.
 *
 * - A value that is not a safe URL of this instance is refused with 400.
 * - A browser that already has a session is sent to the URL without the route running, so a link that
 *   signs in (SSO recovery, for one) cannot replace an existing session.
 * - Otherwise the route runs.
 *
 * `requestOrigin` is the origin the client used. A redirect to that origin is written as a path, as
 * Next.js writes a redirect from Proxy.
 */
export const getCallbackUrlResponse = async (
  url: URL,
  requestOrigin: string | null,
  hasSession: () => Promise<boolean>
): Promise<Response | null> => {
  const callbackUrl = url.searchParams.get("callbackUrl");
  if (!callbackUrl) return null;

  const validated = getValidatedCallbackUrl(callbackUrl, WEBAPP_URL);
  if (validated === null) {
    return Response.json(
      { error: "Invalid callback URL" },
      { status: 400, headers: { vary: "Accept-Encoding" } }
    );
  }
  if (!(await hasSession())) return null;

  const target = new URL(validated);
  const location =
    target.origin === requestOrigin ? `${target.pathname}${target.search}${target.hash}` : target.href;
  // The target as the body, as bytes: a string body would add a content type Next.js does not send.
  return new Response(new TextEncoder().encode(location), { status: 307, headers: { location } });
};
