import "server-only";
import { type CimdOptions, createCimdClientDiscovery } from "@better-auth/cimd";
import { extendOAuthProvider } from "@better-auth/oauth-provider";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { logger } from "@formbricks/logger";
import { env } from "@/lib/env";
import { isCimdClientIdAllowed, isCimdRedirectUriAllowed } from "./mcp-cimd-client-policy";
import { withMinimumDocumentFreshness } from "./mcp-cimd-freshness";
import { describeUrlForLog } from "./mcp-exact-allowlist";

type TFetchClientMetadataResource = CimdOptions["fetchClientMetadataResource"];

/**
 * Options for the `@better-auth/cimd` client discovery that lets MCP clients identify with a Client ID
 * Metadata Document instead of registering through DCR (ENG-2395). Used only by `createMcpCimdPlugin`
 * below, which tests compose with an in-process transport. Production passes the Node transport from
 * `@better-auth/cimd/node`; no other transport may be used for a fetch of client-supplied URLs, because resolving the host once, refusing every
 * non-public address, pinning the connection and refusing redirects cannot be done by wrapping `fetch`
 * (the plugin's own warning on `CimdOptions.fetchClientMetadataResource`).
 *
 * What the plugin enforces on its own, verified against 1.7.30 and pinned by mcp-cimd-*.test.ts: an https
 * `client_id` with a path and no credentials, fragment or dot segment, on a public host; a 5 s timeout; a
 * 5 KB body cap; a JSON content type; a `client_id` equal to the document's URL; no symmetric client
 * authentication; no back-channel logout; PKCE; per-client, per-origin and global fetch budgets; and a
 * bounded in-memory cache that honours `Cache-Control`.
 */
const getMcpCimdOptions = (fetchClientMetadataResource: TFetchClientMetadataResource): CimdOptions => ({
  // A floor on how long a document is reused, so a listed `no-store` document can't be fetched once per
  // anonymous request (mcp-cimd-freshness.ts). It changes caching headers only.
  fetchClientMetadataResource: withMinimumDocumentFreshness(fetchClientMetadataResource),
  // MCP 2026-07-28 pins the CIMD draft that makes `client_name` and `redirect_uris` mandatory.
  metadataProfile: "mcp-2026-07-28",
  // `redirect_uris` are bound at `/authorize` instead (`checkSharedClientAuthorization`), where reviewed
  // exceptions per client_id are possible: Cursor's and Grok's documents list callbacks on another origin.
  // A document's other redirects then still register, but `/authorize` refuses them.
  originBoundFields: ["post_logout_redirect_uris"],
  // Defence in depth: `createMcpCimdPlugin` already keeps an unlisted client_id away from the plugin, so
  // this never refuses in practice. The plugin runs it after its own URL checks and before the fetch.
  isMetadataDocumentUrlAllowed: (clientIdUrl) => isCimdClientIdAllowed(clientIdUrl),
  // Pinned rather than left to the plugin default so a change of that default cannot move how long a
  // vendor's edit to its redirect URIs or name takes to reach us. The document's own `Cache-Control`
  // shortens it (claude.ai sends max-age=300), never lengthens it, down to the five-minute floor.
  metadataRevalidationInterval: "60m",
  // `metadataStaleIfError` stays unset: once a document is due and cannot be refreshed, authorization fails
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The `/authorize` parameters of a listed document client, checked and rewritten: the redirect must pass
 * {@link isCimdRedirectUriAllowed}, and `prompt=consent` is added ({@link requireConsentForSharedClientId}).
 * oauth-provider reads them from the query, or from the body of a POST, so the hook passes both. `null`
 * when they are not a listed client's, or need no change. oauth-provider resolves a `request_uri` (PAR) only
 * after the hooks run; none is configured, so it refuses one. Configuring a `requestUriResolver` would let its
 * parameters bypass this check: it would need the same check on what it resolves.
 */
export const checkSharedClientAuthorization = (
  params: unknown
):
  | { kind: "refuse"; clientId: string; redirectUri: string }
  | { kind: "rewrite"; params: Record<string, unknown> }
  | null => {
  if (!isRecord(params)) return null;
  const clientId = params.client_id;
  if (typeof clientId !== "string" || !isCimdClientIdAllowed(clientId)) return null;
  const redirectUri = typeof params.redirect_uri === "string" ? params.redirect_uri : "";
  if (!isCimdRedirectUriAllowed(clientId, redirectUri)) return { kind: "refuse", clientId, redirectUri };
  const rewritten = requireConsentForSharedClientId(params);
  return rewritten ? { kind: "rewrite", params: rewritten } : null;
};

/**
 * The `/authorize` query with `prompt=consent` added when its client_id is a listed document URL, or null
 * when nothing changes. Every installation of a CIMD client sends the same client_id, and oauth-provider
 * issues a code without asking when the user already consented to that client_id, its scopes and its
 * resource. So without this, an authorize link built on someone else's Claude connector would hand the code
 * for this user's existing grant to that connector, silently, under `prompt=none` too. Under DCR each
 * installation had its own client_id and asked. `prompt=none` with `consent` is an invalid prompt, which
 * oauth-provider refuses, so a silent request gets no code either. (MCP security best practices, "Confused
 * deputy": consent per client, not per shared client_id.)
 */
export const requireConsentForSharedClientId = (
  query: Record<string, unknown> | undefined
): Record<string, unknown> | null => {
  const clientId = query?.client_id;
  if (typeof clientId !== "string" || !isCimdClientIdAllowed(clientId)) return null;
  const prompts = typeof query?.prompt === "string" ? query.prompt.split(" ").filter(Boolean) : [];
  if (prompts.includes("consent")) return null;
  return { ...query, prompt: [...prompts, "consent"].join(" ") };
};

/**
 * The `@better-auth/cimd` plugin with the allowlist in front of it (ENG-2395). The plugin's own
 * `isMetadataDocumentUrlAllowed` runs only after the resolver has taken a slot of its fetch budgets (120
 * fetches a minute in all, 30 per origin, 16 at once and 4 per origin at once), so on its own an
 * anonymous caller sending unlisted client_ids to `/authorize` could spend those budgets and leave Claude
 * and ChatGPT refused with `temporarily_unavailable`. Here the client discovery claims a client_id only
 * when it is listed, so an unlisted one, stored or not, is an unknown client to oauth-provider
 * (`invalid_client`) and never reaches the resolver. A listed one is fetched at most once per freshness
 * window (mcp-cimd-freshness.ts), so it can't spend the budget either. Otherwise what `cimd()` does
 * (one discovery, contributed to oauthProvider), without its `version` field.
 */
export const createMcpCimdPlugin = (
  fetchClientMetadataResource: TFetchClientMetadataResource
): BetterAuthPlugin => {
  const discovery = createCimdClientDiscovery(getMcpCimdOptions(fetchClientMetadataResource));
  const allowlistedDiscovery = {
    ...discovery,
    matches: (clientId: string) => {
      if (!discovery.matches(clientId)) return false;
      if (isCimdClientIdAllowed(clientId)) return true;
      // Origin and path only: the URL came from an unauthenticated request, and a query can hold a secret.
      logger.warn(
        { clientId: describeUrlForLog(clientId) },
        "Refused an MCP client_id document that is not on the CIMD allowlist"
      );
      return false;
    },
  };
  return {
    id: "cimd",
    init(ctx) {
      extendOAuthProvider(ctx, { clientDiscovery: allowlistedDiscovery });
    },
    hooks: {
      before: [
        {
          // Not on the authorize call the consent endpoint makes itself after Allow (the request is then
          // the consent POST): that call has dropped `consent` from the prompt, and adding it back would
          // show the consent screen again, for ever.
          matcher: (ctx) =>
            ctx.path === "/oauth2/authorize" &&
            !(ctx.request && new URL(ctx.request.url).pathname.endsWith("/oauth2/consent")),
          // The check is synchronous, but createAuthMiddleware takes a Promise-returning handler: `.then`
          // gives it one, and turns the thrown redirect into a rejection exactly as an async function would.
          handler: createAuthMiddleware((ctx) =>
            Promise.resolve().then(() => {
              const context: Record<string, unknown> = {};
              for (const [source, params] of [
                ["query", ctx.query],
                ["body", ctx.body],
              ] as const) {
                const checked = checkSharedClientAuthorization(params);
                if (!checked) continue;
                if (checked.kind === "refuse") {
                  // Origin and path only: both came from an unauthenticated request.
                  logger.warn(
                    {
                      clientId: describeUrlForLog(checked.clientId),
                      redirectUri: describeUrlForLog(checked.redirectUri),
                    },
                    "Refused an MCP client_id document's redirect that is not on its origin or reviewed list"
                  );
                  // To this server's error page, never to the refused redirect.
                  throw ctx.redirect(
                    `${ctx.context.baseURL}/error?${new URLSearchParams({
                      error: "invalid_redirect",
                      error_description: "redirect_uri is not allowed for this client_id",
                    })}`
                  );
                }
                context[source] = checked.params;
              }
              return Object.keys(context).length > 0 ? { context } : undefined;
            })
          ),
        },
      ],
    },
  };
};

/**
 * The CIMD plugin, or none when `MCP_CIMD_ENABLED=0`. Off, the authorization server neither advertises
 * `client_id_metadata_document_supported` nor fetches any document, so clients register through DCR, for
 * a self-hosted instance that can't reach the vendors' documents directly (no proxy support in the
 * transport). A CIMD client stored while it was on then resolves to no client (oauth-provider looks a
 * stored discovered client up through its discovery), so its sign-in and refresh fail closed and the
 * user connects again through DCR.
 */
export const getMcpCimdPlugins = (
  fetchClientMetadataResource: TFetchClientMetadataResource
): BetterAuthPlugin[] =>
  env.MCP_CIMD_ENABLED === "0" ? [] : [createMcpCimdPlugin(fetchClientMetadataResource)];
