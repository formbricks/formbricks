import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { REDIRECT_URI, handle } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { getMcpResourceUrl } from "@/modules/auth/lib/oauth-urls";

/**
 * ENG-2395 against the real `auth` instance and real Postgres, with the production transport. No case
 * reaches the network: an unlisted client_id is refused before any fetch.
 */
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

describe("Client ID Metadata Documents on the real auth instance (ENG-2395)", () => {
  beforeEach(async () => {
    await resetDb();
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

  test.each([
    "https://evil.example.invalid/client.json",
    "https://127.0.0.1/client.json",
    "https://169.254.169.254/latest/meta-data",
    "http://claude.ai/oauth/mcp-oauth-client-metadata",
  ])("refuses %s without creating a client", async (clientId) => {
    const response = await authorizeAnonymously(clientId);

    expect(response.headers.get("location") ?? "").not.toContain("/auth/login");
    expect(await prisma.oauthClient.count()).toBe(0);
  });
});
