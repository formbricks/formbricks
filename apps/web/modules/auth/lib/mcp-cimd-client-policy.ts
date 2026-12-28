import "server-only";
import { env } from "@/lib/env";
import { createExactAllowlist } from "./mcp-exact-allowlist";

/**
 * Which `client_id` documents the Client ID Metadata Document (CIMD) plugin may fetch (ENG-2395).
 *
 * CIMD proves who hosts a client's document, not that the client is trustworthy: with no policy, anyone
 * who owns a domain could host a document, name it "Claude" and drive a consent-phishing flow against a
 * Formbricks user, which is exactly the capability ENG-3086 and ENG-3253 closed for anonymous DCR. So the
 * plugin only fetches a document this list names. The check runs before any outbound request, so an
 * unlisted `client_id` costs the server nothing and cannot be used to make it connect anywhere.
 *
 * Entries are exact `client_id` URLs, never hosts: `https://claude.ai/oauth/mcp-oauth-client-metadata`
 * trusts that one document, not whatever else claude.ai serves. Matched as plain strings against the
 * `client_id` the client presents, like the DCR callback list, so a different path, query, port or letter
 * case is a different client and is refused.
 *
 * Trust is not delegated further. `/authorize` accepts an `https` redirect only on the document's own origin
 * or on the reviewed list below ({@link isCimdRedirectUriAllowed}), so even a listed document cannot send an
 * authorization code to a host its vendor does not control. Loopback and private-use redirects stay
 * allowed, which is how local clients (Claude Code, VS Code, Cursor) receive their code.
 *
 * The documents below were read from the vendors (Cursor and Grok on 2026-12-21, the others on 2026-12-16)
 * and each registers through the real plugin (the fixtures in mcp-cimd-test-utils.ts keep a copy).
 *
 * ENG-8047 (organization-approved apps) replaces this list with a policy an organization admin owns.
 */
export const HOSTED_MCP_CLIENT_ID_DOCUMENTS = [
  // claude.ai, Claude Desktop and mobile custom connectors.
  "https://claude.ai/oauth/mcp-oauth-client-metadata",
  // Claude Code: loopback redirects without a port, matched against its ephemeral port (RFC 8252 §7.3).
  "https://claude.ai/oauth/claude-code-client-metadata",
  // ChatGPT connectors: authenticates at the token endpoint with `private_key_jwt`, keys at chatgpt.com.
  "https://chatgpt.com/oauth/client.json",
  // VS Code: a loopback redirect and https://vscode.dev/redirect. That page is a relay: it forwards the code
  // to a target VS Code put in `state`, which an attacker starting the flow controls. Checked live on
  // 2026-12-16: it answers 400 "Unsupported redirect target" for any other host and forwards only to
  // loopback, `vscode://` and Microsoft's own editors (vscode.dev, insiders.vscode.dev, github.dev), none
  // of which hands the code to the attacker. If that relay ever widens, this entry reopens ENG-3086.
  "https://vscode.dev/oauth/client-metadata.json",
  // Cursor: loopback redirects for the editor, and its cloud agents' callbacks on www.cursor.com. Its document
  // also lists grok.com's callback, which is xAI's, not Cursor's, so a code for Cursor is not sent there.
  "https://cursor.com/oauth/mcp-client.json",
  // Grok: its callback on grok.com, the xAI console's on console.x.ai, and loopback redirects.
  "https://grok.com/oauth/mcp-client.json",
] as const;

/**
 * The `https` redirects on another origin than their document that a built-in client may use, matched as
 * exact strings, per document, and only on a host the document's own vendor runs. Each was read from the vendor's document on 2026-12-21 and checked live: it
 * is the vendor's own callback page, answering with a redirect to its canonical path or a 403, not a relay
 * that forwards the code to a target in the request. A Map, so a client_id such as `__proto__` finds nothing.
 */
export const CROSS_ORIGIN_CIMD_REDIRECT_URIS: ReadonlyMap<string, readonly string[]> = new Map([
  [
    "https://cursor.com/oauth/mcp-client.json",
    ["https://www.cursor.com/agents/mcp/oauth/callback", "https://www.cursor.com/bot/mcp/oauth/callback"],
  ],
  ["https://grok.com/oauth/mcp-client.json", ["https://console.x.ai/connectors-oauth-exchange-code/"]],
]);

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The allowlist this process enforces. Built once; env does not change at runtime. */
export const getAllowedCimdClientIds = createExactAllowlist({
  builtIn: HOSTED_MCP_CLIENT_ID_DOCUMENTS,
  readOperatorEntries: () => env.MCP_CIMD_ALLOWED_CLIENT_IDS,
  logField: "clientIds",
  logMessage: "MCP_CIMD_ALLOWED_CLIENT_IDS adds client_id documents that MCP clients may identify with",
});

/**
 * Whether `/authorize` may send a listed document client's code to this redirect. Loopback redirects (any
 * port, http or https) and private-use schemes reach the user's own device; their shape and the exact match
 * against the document are checked by the plugin and oauth-provider. Any other redirect must be `https` on
 * the client_id's origin, or on {@link CROSS_ORIGIN_CIMD_REDIRECT_URIS} for that client_id. This is the
 * origin binding draft-ietf-oauth-client-id-metadata-document §10.2 allows, with reviewed exceptions, which
 * the plugin's own `originBoundFields` can't express per client.
 */
export const isCimdRedirectUriAllowed = (clientId: string, redirectUri: string): boolean => {
  let redirect: URL;
  let client: URL;
  try {
    redirect = new URL(redirectUri);
    client = new URL(clientId);
  } catch {
    return false;
  }
  if (redirect.protocol !== "http:" && redirect.protocol !== "https:") return true;
  if (LOOPBACK_HOSTNAMES.has(redirect.hostname)) return true;
  if (redirect.protocol === "https:" && redirect.origin === client.origin) return true;
  return CROSS_ORIGIN_CIMD_REDIRECT_URIS.get(clientId)?.includes(redirectUri) ?? false;
};

/** Whether the plugin may fetch the document at this `client_id`. */
export const isCimdClientIdAllowed = (
  clientId: string,
  allowed: ReadonlySet<string> = getAllowedCimdClientIds()
): boolean => allowed.has(clientId);
