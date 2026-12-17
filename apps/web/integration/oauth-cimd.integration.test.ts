import { type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { REDIRECT_URI, handle } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { getMcpResourceUrl } from "@/modules/auth/lib/oauth-urls";

/**
 * ENG-2395 against the real `auth` instance and real Postgres, with the production transport. No case
 * reaches the network: an unlisted client_id, non-public hosts included, is refused by the allowlist
 * before the plugin sees it (the plugin's own public-host check runs only once a fetch is under way).
 */
const ALLOWLIST_REFUSAL = "Refused an MCP client_id document that is not on the CIMD allowlist";
/** Public and resolvable, so only the allowlist stands between this and a real fetch. */
const UNLISTED_CLIENT_ID = "https://example.com/oauth/client-metadata.json";

const authorizeAnonymously = (clientId: string) =>
  handle(
    `/oauth2/authorize?${new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: REDIRECT_URI,
      scope: "surveys:read",
      state: "s",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: getMcpResourceUrl(),
    })}`
  );

/** The OAuth error the authorize endpoint answered with, from its redirect or its JSON body. */
const oauthError = async (response: Response): Promise<string | null> => {
  const location = response.headers.get("location");
  if (location) return new URL(location, "http://localhost").searchParams.get("error");
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? null;
};

describe("Client ID Metadata Documents on the real auth instance (ENG-2395)", () => {
  let warn: MockInstance<typeof logger.warn>;

  beforeEach(async () => {
    await resetDb();
    warn = vi.spyOn(logger, "warn");
  });
  afterEach(() => {
    warn.mockRestore();
  });

  test("the authorization-server metadata advertises CIMD, `none` and still DCR", async () => {
    const metadata = (await (await handle("/.well-known/oauth-authorization-server")).json()) as Record<
      string,
      unknown
    >;

    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
    expect(String(metadata.registration_endpoint)).toMatch(/\/api\/auth\/oauth2\/register$/);
  });

  test("an unlisted public client_id is refused by the allowlist, before any fetch", async () => {
    const response = await authorizeAnonymously(UNLISTED_CLIENT_ID);

    expect(await oauthError(response)).toBe("invalid_client");
    expect(warn).toHaveBeenCalledWith({ clientId: UNLISTED_CLIENT_ID }, ALLOWLIST_REFUSAL);
    expect(await prisma.oauthClient.count()).toBe(0);
  });

  test("a stored CIMD client whose URL is no longer listed is refused too", async () => {
    // What an operator's removed MCP_CIMD_ALLOWED_CLIENT_IDS entry leaves behind: the row stays, and the
    // allowlist is consulted again when the client is next resolved (a restart empties the cache).
    await prisma.oauthClient.create({
      data: {
        clientId: UNLISTED_CLIENT_ID,
        clientDiscoveryId: "cimd",
        name: "Formerly listed",
        redirectUris: [REDIRECT_URI],
        scopes: ["surveys:read"],
        tokenEndpointAuthMethod: "none",
        public: true,
      },
    });

    const response = await authorizeAnonymously(UNLISTED_CLIENT_ID);

    expect(await oauthError(response)).toBe("invalid_client");
    expect(warn).toHaveBeenCalledWith({ clientId: UNLISTED_CLIENT_ID }, ALLOWLIST_REFUSAL);
  });

  test.each([
    "https://127.0.0.1/client.json",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/client.json",
  ])("refuses %s at the allowlist without creating a client", async (clientId) => {
    const response = await authorizeAnonymously(clientId);

    expect(await oauthError(response)).toBe("invalid_client");
    expect(warn).toHaveBeenCalledWith({ clientId }, ALLOWLIST_REFUSAL);
    expect(await prisma.oauthClient.count()).toBe(0);
  });

  test("an http client_id is not a metadata document, so it is an unknown client", async () => {
    const response = await authorizeAnonymously("http://claude.ai/oauth/mcp-oauth-client-metadata");

    expect(await oauthError(response)).toBe("invalid_client");
    expect(warn).not.toHaveBeenCalledWith(expect.anything(), ALLOWLIST_REFUSAL);
    expect(await prisma.oauthClient.count()).toBe(0);
  });
});
