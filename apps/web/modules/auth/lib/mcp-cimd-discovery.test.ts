import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  CLAUDE_CALLBACK,
  authorizeAnonymously,
  authorizeError,
  reachesLogin,
  storedClients,
} from "./mcp-cimd-flow-test-utils";
import {
  CHATGPT_DOCUMENT,
  CHATGPT_DOCUMENT_URL,
  CLAUDE_CODE_DOCUMENT,
  CLAUDE_CODE_DOCUMENT_URL,
  CLAUDE_DOCUMENT,
  CLAUDE_DOCUMENT_URL,
  CURSOR_DOCUMENT,
  CURSOR_DOCUMENT_URL,
  GROK_DOCUMENT,
  GROK_DOCUMENT_URL,
  OPERATOR_DOCUMENT_URL,
  VSCODE_DOCUMENT,
  VSCODE_DOCUMENT_URL,
  createDocumentTransport,
  jsonResponse,
} from "./mcp-cimd-test-utils";
import {
  BASE_URL,
  LOOPBACK_REGISTRATION,
  REGISTER_PATH,
  createAuthInstance,
  registrationRequest,
  throughRoute,
} from "./mcp-oauth-dcr-test-utils";

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@formbricks/logger", () => ({ logger: mockLogger }));
vi.mock("./mcp-grant-token-claim", () => ({ mcpGrantAccessTokenClaims: vi.fn(() => Promise.resolve({})) }));
vi.mock("@/lib/env", () => ({
  env: {
    WEBAPP_URL: "http://localhost:3000",
    BETTER_AUTH_URL: undefined,
    NEXTAUTH_URL: undefined,
    PUBLIC_URL: undefined,
    MCP_DCR_ALLOWED_REDIRECT_URIS: undefined,
    MCP_CIMD_ALLOWED_CLIENT_IDS: ["https://client.example.com/oauth/client-metadata.json"],
  },
}));

/**
 * Discovery, the allowlist and what a document may say.
 *
 * Client ID Metadata Documents (ENG-2395) against the REAL oauth-provider and cimd plugins on a memory
 * adapter: only the network is replaced. What is asserted is what the plugin does with the production
 * options, because the safety of this surface is the combination of the plugin's own checks and ours.
 */

beforeEach(() => {
  mockLogger.info.mockClear();
  mockLogger.warn.mockClear();
});

describe("authorization-server metadata", () => {
  test("advertises CIMD and `none`, which is what makes Claude choose it, and keeps DCR", async () => {
    const auth = createAuthInstance({
      cimdTransport: createDocumentTransport({}).fetchClientMetadataResource,
    });

    const response = await auth.handler(
      new Request(`${BASE_URL}/api/auth/.well-known/oauth-authorization-server`)
    );
    const metadata = (await response.json()) as Record<string, unknown>;

    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
    expect(metadata.registration_endpoint).toBe(`${BASE_URL}/api/auth/oauth2/register`);
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
    expect(metadata.authorization_response_iss_parameter_supported).toBe(true);
  });

  test("without the plugin the flag is absent, so the assertion above is the plugin's doing", async () => {
    const response = await createAuthInstance().handler(
      new Request(`${BASE_URL}/api/auth/.well-known/oauth-authorization-server`)
    );
    const metadata = (await response.json()) as Record<string, unknown>;

    expect(metadata.client_id_metadata_document_supported).toBeUndefined();
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
  });
});

describe("the vendors' real documents", () => {
  test.each([
    ["Claude", CLAUDE_DOCUMENT_URL, CLAUDE_DOCUMENT, CLAUDE_CALLBACK],
    [
      "ChatGPT",
      CHATGPT_DOCUMENT_URL,
      CHATGPT_DOCUMENT,
      "https://chatgpt.com/connector_platform_oauth_redirect",
    ],
    ["VS Code (https redirect)", VSCODE_DOCUMENT_URL, VSCODE_DOCUMENT, "https://vscode.dev/redirect"],
    ["VS Code (loopback redirect)", VSCODE_DOCUMENT_URL, VSCODE_DOCUMENT, "http://127.0.0.1:33418/"],
    [
      "Cursor (agents)",
      CURSOR_DOCUMENT_URL,
      CURSOR_DOCUMENT,
      "https://www.cursor.com/agents/mcp/oauth/callback",
    ],
    ["Cursor (bot)", CURSOR_DOCUMENT_URL, CURSOR_DOCUMENT, "https://www.cursor.com/bot/mcp/oauth/callback"],
    ["Cursor (loopback)", CURSOR_DOCUMENT_URL, CURSOR_DOCUMENT, "http://127.0.0.1:8787/callback"],
    ["Grok", GROK_DOCUMENT_URL, GROK_DOCUMENT, "https://grok.com/connectors-oauth-exchange-code/"],
    [
      "Grok (console.x.ai)",
      GROK_DOCUMENT_URL,
      GROK_DOCUMENT,
      "https://console.x.ai/connectors-oauth-exchange-code/",
    ],
    ["Grok (loopback)", GROK_DOCUMENT_URL, GROK_DOCUMENT, "http://localhost:8787/callback"],
  ])("%s is accepted and stored as a CIMD client", async (_name, clientId, document, redirectUri) => {
    const transport = createDocumentTransport({ [clientId]: document });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    const result = await authorizeAnonymously(auth, clientId, redirectUri);

    expect(reachesLogin(result), JSON.stringify(result)).toBe(true);
    expect(transport.calls).toEqual([clientId]);
    const [client] = await storedClients(auth);
    expect(client).toMatchObject({ clientId, clientDiscoveryId: "cimd", disabled: false });
    // Provenance the rest of the codebase can rely on: not owned by any user, never skips consent.
    expect(client.userId ?? null).toBeNull();
    expect(client.skipConsent ?? false).toBe(false);
    // The same default scope set a DCR client gets, so write tools stay reachable after consent.
    expect(client.scopes).toEqual(
      expect.arrayContaining(["surveys:read", "surveys:write", "offline_access"])
    );
  });

  test("Claude Code's port-less loopback document accepts the ephemeral port it actually binds", async () => {
    const transport = createDocumentTransport({ [CLAUDE_CODE_DOCUMENT_URL]: CLAUDE_CODE_DOCUMENT });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    for (const redirectUri of ["http://localhost:53912/callback", "http://127.0.0.1:53912/callback"]) {
      expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_CODE_DOCUMENT_URL, redirectUri))).toBe(
        true
      );
    }
    // Port-agnostic only for loopback, and only for a registered path.
    for (const redirectUri of [
      "http://localhost:53912/other",
      "http://127.0.0.1:53912/callback/extra",
      "https://localhost:53912/callback",
      "http://evil.example.com:53912/callback",
    ]) {
      expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_CODE_DOCUMENT_URL, redirectUri))).toBe(
        false
      );
    }
  });

  test("VS Code's loopback redirect also matches on another port", async () => {
    const transport = createDocumentTransport({ [VSCODE_DOCUMENT_URL]: VSCODE_DOCUMENT });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    expect(
      reachesLogin(await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, "http://127.0.0.1:44444/"))
    ).toBe(true);
  });

  test.each([
    `${CLAUDE_CALLBACK}/`,
    `${CLAUDE_CALLBACK}?next=https://evil.example.com`,
    "https://claude.ai/other",
    "https://claude.com/api/mcp/auth_callback",
    "https://evil.example.com/cb",
  ])("a registered claude.ai document is never redirected to %s", async (redirectUri) => {
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    const result = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, redirectUri);

    expect(reachesLogin(result)).toBe(false);
    expect(result.location ?? "").not.toContain("evil.example.com");
  });
});

describe("who may use CIMD", () => {
  test.each([
    ["an unlisted host", "https://evil.example.com/client.json"],
    ["a listed host, another path", "https://claude.ai/oauth/other-client-metadata"],
    ["the listed URL with a query", `${CLAUDE_DOCUMENT_URL}?x=1`],
    ["the listed URL with a trailing slash", `${CLAUDE_DOCUMENT_URL}/`],
    ["the listed URL, upper-cased host", "https://CLAUDE.AI/oauth/mcp-oauth-client-metadata"],
    ["the listed URL, explicit port", "https://claude.ai:443/oauth/mcp-oauth-client-metadata"],
    ["a lookalike host", "https://claude.ai.evil.example.com/oauth/mcp-oauth-client-metadata"],
    [
      "userinfo in front of a listed host",
      "https://claude.ai@evil.example.com/oauth/mcp-oauth-client-metadata",
    ],
  ])("refuses %s without fetching anything", async (_name, clientId) => {
    const transport = createDocumentTransport({
      [clientId]: { ...CLAUDE_DOCUMENT, client_id: clientId },
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    const result = await authorizeAnonymously(auth, clientId, CLAUDE_CALLBACK);

    expect(reachesLogin(result), JSON.stringify(result)).toBe(false);
    expect(transport.calls).toEqual([]);
    expect(await storedClients(auth)).toEqual([]);
  });

  test("an operator-listed document is trusted", async () => {
    const document = {
      client_id: OPERATOR_DOCUMENT_URL,
      client_name: "Example client",
      redirect_uris: ["https://client.example.com/oauth/callback"],
      token_endpoint_auth_method: "none",
    };
    const transport = createDocumentTransport({ [OPERATOR_DOCUMENT_URL]: document });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    const result = await authorizeAnonymously(
      auth,
      OPERATOR_DOCUMENT_URL,
      "https://client.example.com/oauth/callback"
    );

    expect(reachesLogin(result), JSON.stringify(result)).toBe(true);
  });

  test("refused client_ids spend none of the fetch budget a listed client needs", async () => {
    // The plugin's budgets (120 fetches a minute in all) are taken before its own fetch policy runs, so
    // without the gate in front of it an anonymous caller could use them up with unlisted URLs and keep
    // Claude from resolving.
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    for (let i = 0; i < 130; i++) {
      await authorizeAnonymously(auth, `https://attacker-${i}.example.com/client.json`, CLAUDE_CALLBACK);
    }
    const claude = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(reachesLogin(claude), JSON.stringify(claude)).toBe(true);
    expect(transport.calls).toEqual([CLAUDE_DOCUMENT_URL]);
  });

  test("logs a refusal with origin and path only, never the query", async () => {
    const auth = createAuthInstance({
      cimdTransport: createDocumentTransport({}).fetchClientMetadataResource,
    });

    await authorizeAnonymously(
      auth,
      "https://evil.example.com/client.json?token=secret-value",
      CLAUDE_CALLBACK
    );

    const logged = JSON.stringify(mockLogger.warn.mock.calls);
    expect(logged).toContain("https://evil.example.com/client.json");
    expect(logged).not.toContain("secret-value");
  });

  test("a CIMD client_id never reaches the DCR code path: registering one is not possible", async () => {
    const auth = createAuthInstance({
      cimdTransport: createDocumentTransport({}).fetchClientMetadataResource,
    });

    const response = await throughRoute(
      auth,
      registrationRequest(
        REGISTER_PATH,
        JSON.stringify({ client_id: CLAUDE_DOCUMENT_URL, ...JSON.parse(LOOPBACK_REGISTRATION) })
      )
    );
    const body = (await response.json()) as { client_id?: string };

    // Whatever the registration does with the field, the client it creates is not the vendor's URL.
    expect(body.client_id).not.toBe(CLAUDE_DOCUMENT_URL);
    expect((await storedClients(auth)).map((client) => client.clientId)).not.toContain(CLAUDE_DOCUMENT_URL);
  });
});

describe("what a document may say", () => {
  const authorizeWith = async (
    document: unknown,
    options: { redirectUri?: string; response?: Response } = {}
  ) => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () => options.response ?? jsonResponse(document),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
    const result = await authorizeAnonymously(
      auth,
      CLAUDE_DOCUMENT_URL,
      options.redirectUri ?? CLAUDE_CALLBACK
    );
    return { result, transport, auth };
  };

  test("a document whose client_id is another URL is refused", async () => {
    const { result, auth } = await authorizeWith({
      ...CLAUDE_DOCUMENT,
      client_id: "https://claude.ai/other",
    });

    expect(reachesLogin(result)).toBe(false);
    expect(await storedClients(auth)).toEqual([]);
  });

  test("a document without a client_id is refused", async () => {
    const { client_id: _omitted, ...document } = CLAUDE_DOCUMENT;

    expect(reachesLogin((await authorizeWith(document)).result)).toBe(false);
  });

  test.each([
    ["another origin", "https://evil.example.com/cb"],
    ["another subdomain", "https://auth.claude.ai/cb"],
    ["http on the same host", "http://claude.ai/api/mcp/auth_callback"],
    ["another listed vendor's reviewed callback", "https://console.x.ai/connectors-oauth-exchange-code/"],
  ])(
    "a redirect on %s is refused at /authorize, even when the document lists it",
    async (_name, redirectUri) => {
      const { result } = await authorizeWith(
        { ...CLAUDE_DOCUMENT, redirect_uris: [CLAUDE_CALLBACK, redirectUri] },
        { redirectUri }
      );

      expect(authorizeError(result)).toBe("invalid_redirect");
      expect(new URL(result.location ?? "", BASE_URL).origin).toBe(new URL(BASE_URL).origin);
    }
  );

  test("the document's own-origin redirect still works next to one it may not use", async () => {
    const { result } = await authorizeWith({
      ...CLAUDE_DOCUMENT,
      redirect_uris: [CLAUDE_CALLBACK, "https://evil.example.com/cb"],
    });

    expect(reachesLogin(result), JSON.stringify(result)).toBe(true);
  });

  test("a reviewed cross-origin callback is scoped to its own client_id", async () => {
    // Cursor's own document lists grok.com's callback, and console.x.ai is reviewed for Grok only: neither is
    // a host Cursor runs.
    const transport = createDocumentTransport({
      [CURSOR_DOCUMENT_URL]: {
        ...CURSOR_DOCUMENT,
        redirect_uris: [
          ...CURSOR_DOCUMENT.redirect_uris,
          "https://console.x.ai/connectors-oauth-exchange-code/",
        ],
      },
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    for (const redirectUri of [
      "https://grok.com/connectors-oauth-exchange-code/",
      "https://console.x.ai/connectors-oauth-exchange-code/",
    ]) {
      expect(authorizeError(await authorizeAnonymously(auth, CURSOR_DOCUMENT_URL, redirectUri))).toBe(
        "invalid_redirect"
      );
    }
  });

  test("post_logout_redirect_uris on another origin are refused", async () => {
    const { result } = await authorizeWith({
      ...CLAUDE_DOCUMENT,
      post_logout_redirect_uris: ["https://evil.example.com/logout"],
    });

    expect(reachesLogin(result)).toBe(false);
  });

  test("a trusted document may still list loopback and private-use redirects", async () => {
    const { result } = await authorizeWith(
      {
        ...CLAUDE_DOCUMENT,
        redirect_uris: [CLAUDE_CALLBACK, "http://127.0.0.1:8123/cb", "com.example.app:/cb"],
      },
      { redirectUri: "http://127.0.0.1:8123/cb" }
    );

    expect(reachesLogin(result), JSON.stringify(result)).toBe(true);
  });

  test.each([
    ["a shared secret", { token_endpoint_auth_method: "client_secret_basic" }],
    ["a symmetric JWT secret", { token_endpoint_auth_method: "client_secret_jwt" }],
    ["private_key_jwt without keys", { token_endpoint_auth_method: "private_key_jwt" }],
    ["a back-channel logout target", { backchannel_logout_uri: "https://claude.ai/logout" }],
    ["a client_secret", { client_secret: "s3cret" }],
    ["no client_name (MCP profile)", { client_name: "" }],
    ["no redirect_uris (MCP profile)", { redirect_uris: undefined }],
  ])("refuses a document with %s", async (_name, override) => {
    const { result, auth } = await authorizeWith({ ...CLAUDE_DOCUMENT, ...override });

    expect(reachesLogin(result)).toBe(false);
    expect(await storedClients(auth)).toEqual([]);
  });

  test("a document cannot opt out of PKCE", async () => {
    const { result } = await authorizeWith({ ...CLAUDE_DOCUMENT, require_pkce: false });

    expect(reachesLogin(result)).toBe(false);
  });

  test.each([
    ["skip_consent", { skip_consent: true }],
    ["disabled", { disabled: false }],
    ["user_id", { user_id: "someone" }],
  ])(
    "a document that sets the server-owned field %s is refused, and nothing is stored",
    async (field, extra) => {
      const { result, auth } = await authorizeWith({ ...CLAUDE_DOCUMENT, ...extra });

      expect(reachesLogin(result)).toBe(false);
      expect(result.body).toMatchObject({
        error: "invalid_client",
        error_description: `metadata document MUST NOT contain "${field}"`,
      });
      expect(await storedClients(auth)).toEqual([]);
    }
  );
});
