/*
 * Fixtures for the CIMD suites (ENG-2395): the client documents as the vendors served them on 2026-12-16,
 * and an in-process transport that serves them. The plugin under test is the real one; only the network
 * is replaced, because the production transport (correctly) refuses any host that is not public.
 */

export const CLAUDE_DOCUMENT_URL = "https://claude.ai/oauth/mcp-oauth-client-metadata";
export const CLAUDE_CODE_DOCUMENT_URL = "https://claude.ai/oauth/claude-code-client-metadata";
export const CHATGPT_DOCUMENT_URL = "https://chatgpt.com/oauth/client.json";
export const VSCODE_DOCUMENT_URL = "https://vscode.dev/oauth/client-metadata.json";
export const CURSOR_DOCUMENT_URL = "https://cursor.com/oauth/mcp-client.json";
export const GROK_DOCUMENT_URL = "https://grok.com/oauth/mcp-client.json";
/** Listed through the `MCP_CIMD_ALLOWED_CLIENT_IDS` mock of the suites, not built in. */
export const OPERATOR_DOCUMENT_URL = "https://client.example.com/oauth/client-metadata.json";

export const CLAUDE_DOCUMENT = {
  client_id: CLAUDE_DOCUMENT_URL,
  client_name: "Claude",
  client_uri: "https://claude.ai",
  redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
  grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

export const CLAUDE_CODE_DOCUMENT = {
  client_id: CLAUDE_CODE_DOCUMENT_URL,
  client_name: "Claude Code",
  client_uri: "https://claude.ai",
  redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

export const CHATGPT_DOCUMENT = {
  client_id: CHATGPT_DOCUMENT_URL,
  client_uri: "https://chatgpt.com/",
  redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  client_name: "ChatGPT",
  logo_uri: "https://persistent.oaistatic.com/sonic/misc/openai-logo.png",
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
  response_types: ["code"],
  token_endpoint_auth_signing_alg: "RS256",
  jwks_uri: "https://chatgpt.com/oauth/jwks.json",
};

export const VSCODE_DOCUMENT = {
  client_name: "Visual Studio Code",
  logo_uri: "https://code.visualstudio.com/assets/branding/code-stable.png",
  grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  application_type: "native",
  client_id: VSCODE_DOCUMENT_URL,
  client_uri: "https://vscode.dev/product",
  redirect_uris: ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"],
};

/** As cursor.com served it on 2026-12-21 (its `client_ip_ranges_uri` kept, which the plugin ignores). */
export const CURSOR_DOCUMENT = {
  client_id: CURSOR_DOCUMENT_URL,
  client_name: "Cursor",
  client_uri: "https://cursor.com",
  logo_uri: "https://ptht05hbb1ssoooe.public.blob.vercel-storage.com/assets/uploads/cursorlogomcpv3.svg",
  redirect_uris: [
    "https://www.cursor.com/agents/mcp/oauth/callback",
    "https://www.cursor.com/bot/mcp/oauth/callback",
    "https://grok.com/connectors-oauth-exchange-code/",
    "http://localhost:8787/callback",
    "http://127.0.0.1:8787/callback",
  ],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  client_ip_ranges_uri: "https://cursor.com/oauth/mcp-client-ip-ranges.json",
};

/** As grok.com served it on 2026-12-21. */
export const GROK_DOCUMENT = {
  client_id: GROK_DOCUMENT_URL,
  client_name: "Grok",
  client_uri: "https://grok.com",
  logo_uri: "https://grok.com/icon-512x512.png",
  redirect_uris: [
    "https://grok.com/connectors-oauth-exchange-code/",
    "https://console.x.ai/connectors-oauth-exchange-code/",
    "http://localhost:8787/callback",
    "http://127.0.0.1:8787/callback",
  ],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

/** What a document server answers for one URL. */
export type TDocumentRoute = (request: {
  url: string;
  headers: Headers;
  signal: AbortSignal | null | undefined;
}) => Response | Promise<Response>;

const requestUrl = (input: RequestInfo | URL): string => {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
};

const isDocumentRoute = (route: TDocumentRoute | object): route is TDocumentRoute =>
  typeof route === "function";

export const jsonResponse = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...Object.fromEntries(new Headers(init.headers)) },
  });

/**
 * An in-process stand-in for the CIMD transport. `calls` records every URL the plugin asked for, in order,
 * so a test can assert that a refused client never caused a fetch at all.
 */
export const createDocumentTransport = (routes: Record<string, TDocumentRoute | object>) => {
  const calls: string[] = [];
  const fetchClientMetadataResource = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const url = requestUrl(input);
    calls.push(url);
    const route = routes[url];
    if (!route) return new Response("not found", { status: 404 });
    if (isDocumentRoute(route)) {
      return route({ url, headers: new Headers(init?.headers), signal: init?.signal });
    }
    return jsonResponse(route);
  };
  return { calls, fetchClientMetadataResource };
};
