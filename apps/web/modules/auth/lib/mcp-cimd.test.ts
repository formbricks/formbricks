import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MIN_DOCUMENT_FRESHNESS_SECONDS } from "./mcp-cimd-freshness";
import {
  CHATGPT_DOCUMENT,
  CHATGPT_DOCUMENT_URL,
  CLAUDE_CODE_DOCUMENT,
  CLAUDE_CODE_DOCUMENT_URL,
  CLAUDE_DOCUMENT,
  CLAUDE_DOCUMENT_URL,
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
import { getAuthIssuerUrl, getMcpResourceUrl } from "./oauth-urls";

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@formbricks/logger", () => ({ logger: mockLogger }));
vi.mock("./mcp-grant-token-claim", () => ({ mcpGrantAccessTokenClaims: vi.fn(async () => ({})) }));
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
 * Client ID Metadata Documents (ENG-2395) against the REAL oauth-provider and cimd plugins on a memory
 * adapter: only the network is replaced. What is asserted is what the plugin does with the production
 * options, because the safety of this surface is the combination of the plugin's own checks and ours.
 */

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VSCODE_CALLBACK = "https://vscode.dev/redirect";

type TAuth = ReturnType<typeof createAuthInstance>;

const authorizeUrl = (clientId: string, redirectUri: string) =>
  `${BASE_URL}/api/auth/oauth2/authorize?${new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: "surveys:read offline_access",
    state: "test-state",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: getMcpResourceUrl(),
  }).toString()}`;

/** `/authorize` for an anonymous caller: an accepted client bounces to the login page, nothing else does. */
const authorizeAnonymously = async (auth: TAuth, clientId: string, redirectUri: string) => {
  const response = await auth.handler(
    new Request(authorizeUrl(clientId, redirectUri), { redirect: "manual" })
  );
  const location = response.headers.get("location");
  const body = location
    ? null
    : ((await response.json().catch(() => null)) as Record<string, unknown> | null);
  return { status: response.status, location, body };
};

const reachesLogin = (result: { location: string | null }): boolean => {
  if (!result.location) return false;
  const url = new URL(result.location, BASE_URL);
  return url.pathname === "/auth/login" && !url.searchParams.has("error");
};

const storedClients = async (auth: TAuth) =>
  await (await auth.$context).adapter.findMany<Record<string, unknown>>({ model: "oauthClient" });

const createPkcePair = async () => {
  const verifier = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: Buffer.from(digest).toString("base64url") };
};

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
    ["another origin", ["https://evil.example.com/cb"]],
    ["another subdomain", ["https://auth.claude.ai/cb"]],
    ["http on the same host", ["http://claude.ai/api/mcp/auth_callback"]],
    ["a good and a bad URI together", [CLAUDE_CALLBACK, "https://evil.example.com/cb"]],
  ])("redirect_uris on %s are refused, even though the client_id is trusted", async (_name, redirectUris) => {
    const { result, auth } = await authorizeWith({ ...CLAUDE_DOCUMENT, redirect_uris: redirectUris });

    expect(reachesLogin(result)).toBe(false);
    expect(await storedClients(auth)).toEqual([]);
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

  test("client metadata for fields the plugin does not own is stripped, not stored", async () => {
    const { auth } = await authorizeWith({
      ...CLAUDE_DOCUMENT,
      skip_consent: true,
      disabled: false,
      user_id: "someone",
    });

    const [client] = await storedClients(auth);
    expect(client?.skipConsent ?? false).toBe(false);
    expect(client?.userId ?? null).toBeNull();
  });
});

describe("how the document is fetched", () => {
  const authorizeWithResponse = async (response: Response | (() => Response)) => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () => (typeof response === "function" ? response() : response),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
    const result = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    return { result, auth };
  };

  test("a 404 is refused", async () => {
    expect(reachesLogin((await authorizeWithResponse(new Response("nope", { status: 404 }))).result)).toBe(
      false
    );
  });

  test("a redirect is never followed: a 302 is an error, not a second fetch", async () => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example.com/doc.json" } }),
      "https://evil.example.com/doc.json": CLAUDE_DOCUMENT,
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    const result = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(reachesLogin(result)).toBe(false);
    expect(transport.calls).toEqual([CLAUDE_DOCUMENT_URL]);
  });

  test.each([
    ["text/html", "text/html"],
    ["text/plain", "text/plain"],
    ["no content type", ""],
  ])("refuses %s even when the body is valid JSON", async (_name, contentType) => {
    const response = new Response(JSON.stringify(CLAUDE_DOCUMENT), {
      status: 200,
      headers: contentType ? { "content-type": contentType } : {},
    });
    // A bare string body gets `text/plain`; an explicit empty header needs a stream.
    const { result } = await authorizeWithResponse(
      contentType
        ? response
        : new Response(new Blob([JSON.stringify(CLAUDE_DOCUMENT)]).stream(), { status: 200 })
    );

    expect(reachesLogin(result)).toBe(false);
  });

  test("refuses a body over 5 KB, declared or streamed", async () => {
    const padded = { ...CLAUDE_DOCUMENT, software_version: "x".repeat(6000) };
    const declared = await authorizeWithResponse(
      jsonResponse(padded, { headers: { "content-length": String(JSON.stringify(padded).length) } })
    );
    expect(reachesLogin(declared.result)).toBe(false);

    // No content-length: the plugin has to stop reading by itself. The body is the valid document padded
    // with JSON whitespace, so only the size can refuse it; the same padding under 5 KB is accepted.
    const streamPaddedDocument = (paddingBytes: number) => {
      const body = `{${" ".repeat(paddingBytes)}${JSON.stringify(CLAUDE_DOCUMENT).slice(1)}`;
      const bytes = new TextEncoder().encode(body);
      return new Response(
        new ReadableStream({
          start(controller) {
            for (let offset = 0; offset < bytes.length; offset += 512) {
              controller.enqueue(bytes.slice(offset, offset + 512));
            }
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };
    expect(reachesLogin((await authorizeWithResponse(streamPaddedDocument(6000))).result)).toBe(false);
    expect(reachesLogin((await authorizeWithResponse(streamPaddedDocument(4000))).result)).toBe(true);
  });

  test("refuses a body that is not JSON, or JSON that is not an object", async () => {
    for (const body of ["{not json", "[]", "null", '"text"', ""]) {
      const { result } = await authorizeWithResponse(jsonResponse(body));
      expect(reachesLogin(result), body).toBe(false);
    }
  });

  test("gives up on a document that never arrives, by aborting the request at 5 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      let aborted = false;
      const transport = createDocumentTransport({
        // Never answers: like the real transport, only the plugin's abort signal ends the request.
        [CLAUDE_DOCUMENT_URL]: ({ signal }) =>
          new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("aborted by the plugin's deadline"));
            });
          }),
      });
      const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

      let settled = false;
      const pending = authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(4_900);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(aborted).toBe(true);
      expect(settled).toBe(true);
      expect(reachesLogin(await pending)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a slow body that stalls mid-stream is cut off at the same deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const transport = createDocumentTransport({
        [CLAUDE_DOCUMENT_URL]: () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"client_id":'));
                // never enqueues the rest and never closes
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          ),
      });
      const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

      const pending = authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
      await vi.advanceTimersByTimeAsync(6_000);
      const result = await pending;

      expect(reachesLogin(result)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("caching and revalidation", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a second authorization inside the freshness window does not fetch again", async () => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () =>
        jsonResponse(CLAUDE_DOCUMENT, { headers: { "cache-control": "public, max-age=300" } }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    vi.setSystemTime(new Date("2026-12-16T12:04:00Z"));
    const second = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(reachesLogin(second)).toBe(true);
    expect(transport.calls).toHaveLength(1);
  });

  test("after max-age the plugin revalidates with the validators and keeps the client on a 304", async () => {
    const seen: Array<string | null> = [];
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: ({ headers }) => {
        seen.push(headers.get("if-none-match"));
        return headers.get("if-none-match")
          ? new Response(null, { status: 304, headers: { etag: '"v1"' } })
          : jsonResponse(CLAUDE_DOCUMENT, { headers: { "cache-control": "max-age=300", etag: '"v1"' } });
      },
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    vi.setSystemTime(new Date("2026-12-16T12:10:00Z"));
    const second = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(seen).toEqual([null, '"v1"']);
    expect(reachesLogin(second)).toBe(true);
  });

  test("a document that changes its redirect URIs is picked up on revalidation", async () => {
    let document: object = CLAUDE_DOCUMENT;
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () => jsonResponse(document, { headers: { "cache-control": "max-age=300" } }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
    await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    document = { ...CLAUDE_DOCUMENT, redirect_uris: ["https://claude.ai/api/mcp/other_callback"] };
    vi.setSystemTime(new Date("2026-12-16T12:10:00Z"));

    // The removed callback stops working once the document is re-read, and the new one starts to.
    expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(false);
    expect(
      reachesLogin(
        await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, "https://claude.ai/api/mcp/other_callback")
      )
    ).toBe(true);
    expect(mockLogger.info).toHaveBeenCalledWith(
      { clientId: CLAUDE_DOCUMENT_URL },
      "An MCP client's Client ID Metadata Document changed its redirect URIs"
    );
  });

  test("a no-store document is still reused for five minutes, then read again", async () => {
    const transport = createDocumentTransport({
      [VSCODE_DOCUMENT_URL]: () =>
        jsonResponse(VSCODE_DOCUMENT, { headers: { "cache-control": "no-store,no-cache,max-age=0" } }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK);
    vi.setSystemTime(new Date("2026-12-16T12:04:59Z"));
    await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK);
    expect(transport.calls).toHaveLength(1);

    vi.setSystemTime(new Date("2026-12-16T12:05:01Z"));
    await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK);
    expect(transport.calls).toHaveLength(2);
  });

  test.each([
    ["a shorter max-age", {}, { "cache-control": "max-age=60" }],
    [
      "no max-age, over a stored past Expires",
      { expires: "Wed, 16 Dec 2026 11:00:00 GMT" },
      { "cache-control": "public" },
    ],
    ["no Cache-Control and an Age near the stored max-age", {}, { age: "3590" }],
  ])(
    "a 304 with %s after a long-lived 200 still keeps the document for five minutes",
    async (_case, okHeaders: Record<string, string>, notModifiedHeaders: Record<string, string>) => {
      // The 200 is fresh for an hour and passed through as sent; the plugin fills any caching header a later
      // 304 leaves out from it.
      let revalidated = false;
      const transport = createDocumentTransport({
        [CLAUDE_DOCUMENT_URL]: ({ headers }) => {
          if (headers.get("if-none-match") === '"v1"') {
            revalidated = true;
            return new Response(null, {
              status: 304,
              headers: { ...notModifiedHeaders, etag: '"v1"' },
            });
          }
          return jsonResponse(CLAUDE_DOCUMENT, {
            headers: {
              "cache-control": "max-age=3600",
              etag: '"v1"',
              date: new Date().toUTCString(),
              ...okHeaders,
            },
          });
        },
      });
      const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
      await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

      vi.setSystemTime(new Date("2026-12-16T13:01:00Z"));
      await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
      expect(revalidated).toBe(true);
      for (let second = 1; second <= 20; second++) {
        vi.setSystemTime(new Date(Date.UTC(2026, 11, 16, 13, 1, second)));
        expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(
          true
        );
      }

      expect(transport.calls).toHaveLength(2);
    }
  );

  test("anonymous requests naming a listed no-store document can't spend its origin's fetch budget", async () => {
    const transport = createDocumentTransport({
      [VSCODE_DOCUMENT_URL]: () =>
        jsonResponse(VSCODE_DOCUMENT, { headers: { "cache-control": "no-store,no-cache,max-age=0" } }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    // More than the plugin's 30 fetches a minute per origin, all inside one minute.
    for (let i = 0; i < 40; i++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 16, 12, 0, 0, i * 1_000)));
      await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK);
    }

    expect(transport.calls).toHaveLength(1);
    expect(reachesLogin(await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK))).toBe(true);
  });

  test("a vendor outage fails closed: nothing is served from a stale copy", async () => {
    let up = true;
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () =>
        up
          ? jsonResponse(CLAUDE_DOCUMENT, { headers: { "cache-control": "max-age=60" } })
          : new Response("down", { status: 503 }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
    await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    up = false;
    vi.setSystemTime(new Date("2026-12-16T12:30:00Z"));

    expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(false);
  });

  test("a failing document is not hammered: the plugin paces retries per client", async () => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () => new Response("x", { status: 500 }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    for (let i = 0; i < 5; i++) await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(transport.calls).toHaveLength(1);
  });
});

/**
 * Sign up, authorize, consent and exchange the code with PKCE: the whole flow a CIMD client runs. Returns
 * the token response and the callback the code was delivered to, for the assertions of each test.
 */
const connect = async (auth: TAuth, clientId: string, redirectUri: string) => {
  const signUp = await auth.api.signUpEmail({
    body: { email: "cimd-user@example.com", password: "a-long-test-password-1", name: "User" },
    asResponse: true,
  });
  const cookie = signUp.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const { verifier, challenge } = await createPkcePair();
  const resource = getMcpResourceUrl();

  const authorize = await auth.handler(
    new Request(
      `${BASE_URL}/api/auth/oauth2/authorize?${new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: "surveys:read offline_access",
        state: "cimd-state",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource,
      })}`,
      { headers: { cookie }, redirect: "manual" }
    )
  );
  const consentLocation = new URL(authorize.headers.get("location") ?? "", BASE_URL);

  const consent = await auth.handler(
    new Request(`${BASE_URL}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: BASE_URL },
      body: JSON.stringify({ accept: true, oauth_query: consentLocation.search.slice(1) }),
    })
  );
  const { url: callbackUrl } = (await consent.json()) as { url: string };
  const callback = new URL(callbackUrl);

  const token = await tokenRequest(auth, {
    grant_type: "authorization_code",
    code: callback.searchParams.get("code") ?? "",
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource,
  });
  return { consentLocation, callback, token };
};

const tokenRequest = async (auth: TAuth, body: Record<string, string>) => {
  const response = await auth.handler(
    new Request(`${BASE_URL}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    })
  );
  return {
    status: response.status,
    body: (await response.json()) as { access_token?: string; refresh_token?: string; error?: string },
  };
};

describe("consent → token with PKCE and the MCP audience", () => {
  test.each([
    ["Claude", CLAUDE_DOCUMENT_URL, CLAUDE_DOCUMENT, CLAUDE_CALLBACK],
    [
      "Claude Code (ephemeral loopback port)",
      CLAUDE_CODE_DOCUMENT_URL,
      CLAUDE_CODE_DOCUMENT,
      "http://127.0.0.1:53912/callback",
    ],
  ])("%s completes the whole flow", async (_name, clientId, document, redirectUri) => {
    const transport = createDocumentTransport({ [clientId]: document });
    const auth = createAuthInstance({
      withEmailPassword: true,
      cimdTransport: transport.fetchClientMetadataResource,
    });

    const { consentLocation, callback, token } = await connect(auth, clientId, redirectUri);

    // Consent is never skipped for a CIMD client either.
    expect(consentLocation.pathname).toBe("/account/authorize");
    expect(consentLocation.searchParams.get("client_id")).toBe(clientId);
    expect(callback.searchParams.get("state")).toBe("cimd-state");
    expect(callback.searchParams.get("iss")).toBe(getAuthIssuerUrl());
    expect(callback.origin).toBe(new URL(redirectUri).origin);
    expect(token.status, JSON.stringify(token.body)).toBe(200);
    expect(token.body.refresh_token).toBeTruthy();
    const claims = JSON.parse(
      Buffer.from((token.body.access_token ?? "").split(".")[1], "base64url").toString()
    ) as { aud: string | string[]; azp?: string };
    expect([claims.aud].flat()).toContain(getMcpResourceUrl());
    expect(claims.azp).toBe(clientId);

    expect(transport.calls.every((url) => url === clientId)).toBe(true);
  });

  test("a refresh token rotates, and the spent one is refused", async () => {
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const auth = createAuthInstance({
      withEmailPassword: true,
      cimdTransport: transport.fetchClientMetadataResource,
    });
    const { token } = await connect(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    const first = token.body.refresh_token ?? "";
    const refresh = (refreshToken: string) =>
      tokenRequest(auth, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: CLAUDE_DOCUMENT_URL,
        resource: getMcpResourceUrl(),
      });

    const rotated = await refresh(first);
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    expect(rotated.body.refresh_token).toBeTruthy();
    expect(rotated.body.refresh_token).not.toBe(first);

    expect((await refresh(first)).status).toBe(400);
  });

  test("a refresh re-reads the document, and fails closed while the vendor is down", async () => {
    // The refresh comes after the five-minute floor, so it takes the same resolve path as any expired
    // document: it re-reads the document, and with the vendor down it fails closed.
    let published = true;
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () =>
        published
          ? jsonResponse(CLAUDE_DOCUMENT, { headers: { "cache-control": "no-store" } })
          : new Response("down", { status: 503 }),
    });
    const auth = createAuthInstance({
      withEmailPassword: true,
      cimdTransport: transport.fetchClientMetadataResource,
    });
    const { token } = await connect(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    const callsBeforeRefresh = transport.calls.length;

    published = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + (MIN_DOCUMENT_FRESHNESS_SECONDS + 1) * 1_000);
    try {
      const refreshed = await tokenRequest(auth, {
        grant_type: "refresh_token",
        refresh_token: token.body.refresh_token ?? "",
        client_id: CLAUDE_DOCUMENT_URL,
        resource: getMcpResourceUrl(),
      });

      expect(transport.calls.length).toBeGreaterThan(callsBeforeRefresh);
      expect(refreshed.status).toBe(400);
      expect(refreshed.body.access_token).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("DCR is unchanged with CIMD installed", () => {
  const register = (auth: TAuth, body: string) =>
    throughRoute(auth, registrationRequest(REGISTER_PATH, body));

  test("a loopback registration still works", async () => {
    const auth = createAuthInstance({
      cimdTransport: createDocumentTransport({}).fetchClientMetadataResource,
    });

    const response = await register(auth, LOOPBACK_REGISTRATION);

    expect(response.status).toBe(201);
  });

  test("an arbitrary https redirect is still refused by the DCR gate", async () => {
    const auth = createAuthInstance({
      cimdTransport: createDocumentTransport({}).fetchClientMetadataResource,
    });

    const response = await register(
      auth,
      JSON.stringify({
        client_name: "Attacker",
        redirect_uris: ["https://attacker.example.org/cb"],
        token_endpoint_auth_method: "none",
      })
    );

    expect(response.status).toBe(400);
  });

  test("a DCR client cannot be taken over by a CIMD client_id, and vice versa", async () => {
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
    const registration = await register(auth, LOOPBACK_REGISTRATION);
    const { client_id: dcrClientId } = (await registration.json()) as { client_id: string };

    // A random DCR id is not a URL, so the plugin does not treat it as a document.
    expect(
      reachesLogin(await authorizeAnonymously(auth, dcrClientId, "http://127.0.0.1:33418/callback"))
    ).toBe(true);
    expect(transport.calls).toEqual([]);
    expect((await storedClients(auth)).every((client) => client.clientDiscoveryId == null)).toBe(true);
  });
});
