import "server-only";
import type { CimdOptions } from "@better-auth/cimd";
import { logger } from "@formbricks/logger";
import { getAllowedCimdClientIds, isCimdClientIdAllowed } from "./mcp-cimd-client-policy";
import { describeUrlForLog } from "./mcp-exact-allowlist";

type TFetchClientMetadataResource = CimdOptions["fetchClientMetadataResource"];

/**
 * Options for the `@better-auth/cimd` plugin that lets MCP clients identify with a Client ID Metadata
 * Document instead of registering through DCR (ENG-2395). Extracted from auth.ts, like
 * `getMcpOauthProviderOptions`, so tests can run the plugin with the production policy and an in-process
 * transport. Production passes the Node transport from `@better-auth/cimd/node`; no other transport may
 * be used for a fetch of client-supplied URLs, because resolving the host once, refusing every
 * non-public address, pinning the connection and refusing redirects cannot be done by wrapping `fetch`
 * (the plugin's own warning on `CimdOptions.fetchClientMetadataResource`).
 *
 * What the plugin enforces on its own, verified against 1.7.30 and pinned by mcp-cimd.test.ts: an https
 * `client_id` with a path and no credentials, fragment or dot segment, on a public host; a 5 s timeout; a
 * 5 KB body cap; a JSON content type; a `client_id` equal to the document's URL; no symmetric client
 * authentication; no back-channel logout; PKCE; per-client, per-origin and global fetch budgets; and a
 * bounded in-memory cache that honours `Cache-Control`.
 */
export const getMcpCimdOptions = (
  fetchClientMetadataResource: TFetchClientMetadataResource
): CimdOptions => ({
  fetchClientMetadataResource,
  // MCP 2026-07-28 pins the CIMD draft that makes `client_name` and `redirect_uris` mandatory.
  metadataProfile: "mcp-2026-07-28",
  // The default binds only `post_logout_redirect_uris`: a document could then list any `redirect_uris`
  // and receive the authorization code anywhere (draft-ietf-oauth-client-id-metadata-document §10.2).
  // Loopback and private-use-scheme redirects stay exempt, which local clients need.
  originBoundFields: ["redirect_uris", "post_logout_redirect_uris"],
  // The decision that keeps this from reopening ENG-3086. Runs before the fetch.
  isMetadataDocumentUrlAllowed: (clientIdUrl) => {
    const allowed = isCimdClientIdAllowed(clientIdUrl, getAllowedCimdClientIds());
    if (!allowed) {
      // Origin and path only: the URL came from an unauthenticated request, and a query can hold a secret.
      logger.warn(
        { clientId: describeUrlForLog(clientIdUrl) },
        "Refused an MCP client_id document that is not on the CIMD allowlist"
      );
    }
    return allowed;
  },
  // Pinned rather than left to the plugin default so a change of that default cannot move how long a
  // vendor's edit to its redirect URIs or name takes to reach us. The document's own `Cache-Control`
  // shortens it (claude.ai sends max-age=300), never lengthens it.
  metadataRevalidationInterval: "60m",
  // `metadataStaleIfError` stays unset: when a vendor's document cannot be refreshed, authorization fails
  // closed instead of running on stale metadata.
  onClientCreated: ({ client }) => {
    logger.info(
      { clientId: describeUrlForLog(client.clientId) },
      "MCP client registered from a Client ID Metadata Document"
    );
  },
  onClientRefreshed: ({ client, previousClient }) => {
    const redirectsChanged =
      JSON.stringify(client.redirectUris ?? []) !== JSON.stringify(previousClient.redirectUris ?? []);
    if (redirectsChanged) {
      logger.info(
        { clientId: describeUrlForLog(client.clientId) },
        "An MCP client's Client ID Metadata Document changed its redirect URIs"
      );
    }
  },
});
