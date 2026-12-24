import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  CLAUDE_CALLBACK,
  authorizeAnonymously,
  authorizeError,
  connect,
  reachesLogin,
  storedClients,
  tokenRequest,
} from "./mcp-cimd-flow-test-utils";
import { CLAUDE_DOCUMENT, CLAUDE_DOCUMENT_URL, createDocumentTransport } from "./mcp-cimd-test-utils";
import {
  BASE_URL,
  LOOPBACK_REGISTRATION,
  REGISTER_PATH,
  createAuthInstance,
  createAuthTables,
  registrationRequest,
  throughRoute,
} from "./mcp-oauth-dcr-test-utils";

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: {
    WEBAPP_URL: "http://localhost:3000",
    BETTER_AUTH_URL: undefined,
    NEXTAUTH_URL: undefined,
    PUBLIC_URL: undefined,
    MCP_DCR_ALLOWED_REDIRECT_URIS: undefined,
    MCP_CIMD_ALLOWED_CLIENT_IDS: undefined,
    MCP_CIMD_ENABLED: undefined as string | undefined,
  },
}));
vi.mock("@formbricks/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./mcp-grant-token-claim", () => ({ mcpGrantAccessTokenClaims: vi.fn(() => Promise.resolve({})) }));
vi.mock("@/lib/env", () => ({ env: mockEnv }));

/**
 * `MCP_CIMD_ENABLED` (ENG-2395): an instance that can't reach the vendors' documents turns CIMD off and
 * keeps clients on DCR. Against the real oauth-provider and cimd plugins on a memory adapter.
 */

beforeEach(() => {
  mockEnv.MCP_CIMD_ENABLED = undefined;
});

const readMetadata = async (auth: ReturnType<typeof createAuthInstance>) =>
  (await (
    await auth.handler(new Request(`${BASE_URL}/api/auth/.well-known/oauth-authorization-server`))
  ).json()) as Record<string, unknown>;

describe("MCP_CIMD_ENABLED", () => {
  test.each([undefined, "1"])("leaves CIMD on when it is %j", async (value) => {
    mockEnv.MCP_CIMD_ENABLED = value;
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    expect((await readMetadata(auth)).client_id_metadata_document_supported).toBe(true);
    expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(true);
  });

  test("stops advertising CIMD and keeps DCR, so clients register instead", async () => {
    mockEnv.MCP_CIMD_ENABLED = "0";
    const auth = createAuthInstance({
      cimdTransport: createDocumentTransport({}).fetchClientMetadataResource,
    });

    const metadata = await readMetadata(auth);
    expect(metadata.client_id_metadata_document_supported).toBeUndefined();
    expect(metadata.registration_endpoint).toBe(`${BASE_URL}${REGISTER_PATH}`);
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");

    const registration = await throughRoute(auth, registrationRequest(REGISTER_PATH, LOOPBACK_REGISTRATION));
    expect(registration.status).toBe(201);
  });

  test("refuses a document client_id without fetching it", async () => {
    mockEnv.MCP_CIMD_ENABLED = "0";
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    const result = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(authorizeError(result)).toBe("invalid_client");
    expect(transport.calls).toEqual([]);
  });

  test("ends a CIMD client stored while CIMD was on, without fetching its document", async () => {
    const db = createAuthTables();
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const enabled = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource, db });
    expect(reachesLogin(await authorizeAnonymously(enabled, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(
      true
    );
    expect(await storedClients(enabled)).toHaveLength(1);
    const fetchesWhileOn = transport.calls.length;

    mockEnv.MCP_CIMD_ENABLED = "0";
    const disabled = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource, db });

    expect(authorizeError(await authorizeAnonymously(disabled, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(
      "invalid_client"
    );
    expect(transport.calls).toHaveLength(fetchesWhileOn);
  });

  test("refuses the refresh token of a connection made through a document once it is off", async () => {
    const db = createAuthTables();
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const enabled = createAuthInstance({
      withEmailPassword: true,
      cimdTransport: transport.fetchClientMetadataResource,
      db,
    });
    const { token } = await connect(enabled, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    expect(token.status, JSON.stringify(token.body)).toBe(200);

    mockEnv.MCP_CIMD_ENABLED = "0";
    const disabled = createAuthInstance({
      withEmailPassword: true,
      cimdTransport: transport.fetchClientMetadataResource,
      db,
    });
    const refreshed = await tokenRequest(disabled, {
      grant_type: "refresh_token",
      refresh_token: token.body.refresh_token ?? "",
      client_id: CLAUDE_DOCUMENT_URL,
    });

    expect(refreshed.status).toBe(400);
    expect(refreshed.body.error).toBe("invalid_client");
    expect(refreshed.body.access_token).toBeUndefined();
  });

  test("suspends rather than revokes: turned on again, the same refresh token works", async () => {
    const db = createAuthTables();
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const instance = () =>
      createAuthInstance({
        withEmailPassword: true,
        cimdTransport: transport.fetchClientMetadataResource,
        db,
      });
    const { token } = await connect(instance(), CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    const refresh = {
      grant_type: "refresh_token",
      refresh_token: token.body.refresh_token ?? "",
      client_id: CLAUDE_DOCUMENT_URL,
    };

    mockEnv.MCP_CIMD_ENABLED = "0";
    expect((await tokenRequest(instance(), refresh)).status).toBe(400);

    mockEnv.MCP_CIMD_ENABLED = "1";
    const revived = await tokenRequest(instance(), refresh);
    expect(revived.status, JSON.stringify(revived.body)).toBe(200);
    expect(revived.body.access_token).toBeTruthy();
  });
});
