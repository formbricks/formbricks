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
 * Trust is not delegated further. The plugin is configured to bind `redirect_uris` to the document's own
 * origin (mcp-cimd-options.ts), so even a listed document cannot send an authorization code to a host its
 * vendor does not control. Loopback and private-use redirects stay allowed, which is how local clients
 * (Claude Code, VS Code) receive their code.
 *
 * The documents below were read from the vendors on 2026-12-16 and each registers through the real plugin
 * (the fixtures in mcp-cimd-test-utils.ts keep a copy). Cursor (`https://cursor.com/oauth/mcp-client.json`) and
 * Grok (`https://grok.com/oauth/mcp-client.json`) publish documents too, but each lists a redirect on
 * another origin (Cursor's names grok.com and www.cursor.com; Grok's names console.x.ai), which origin
 * binding refuses. They are not listed, and an operator cannot add them.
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
] as const;

/** The allowlist this process enforces. Built once; env does not change at runtime. */
export const getAllowedCimdClientIds = createExactAllowlist({
  builtIn: HOSTED_MCP_CLIENT_ID_DOCUMENTS,
  readOperatorEntries: () => env.MCP_CIMD_ALLOWED_CLIENT_IDS,
  logField: "clientIds",
  logMessage: "MCP_CIMD_ALLOWED_CLIENT_IDS adds client_id documents that MCP clients may identify with",
});

/** Whether the plugin may fetch the document at this `client_id`. */
export const isCimdClientIdAllowed = (
  clientId: string,
  allowed: ReadonlySet<string> = getAllowedCimdClientIds()
): boolean => allowed.has(clientId);
