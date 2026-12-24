import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  CLAUDE_CALLBACK,
  type TAuth,
  authorizeAnonymously,
  connect,
  createPkcePair,
  reachesLogin,
  storedClients,
  tokenRequest,
} from "./mcp-cimd-flow-test-utils";
import { DOCUMENT_FRESHNESS_FLOOR_SECONDS } from "./mcp-cimd-freshness";
import {
  CLAUDE_CODE_DOCUMENT,
  CLAUDE_CODE_DOCUMENT_URL,
  CLAUDE_DOCUMENT,
  CLAUDE_DOCUMENT_URL,
  createDocumentTransport,
  jsonResponse,
} from "./mcp-cimd-test-utils";
import {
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
 * The OAuth lifecycle of a CIMD client, and DCR alongside it.
 *
 * Client ID Metadata Documents (ENG-2395) against the REAL oauth-provider and cimd plugins on a memory
 * adapter: only the network is replaced. What is asserted is what the plugin does with the production
 * options, because the safety of this surface is the combination of the plugin's own checks and ours.
 */

beforeEach(() => {
  mockLogger.info.mockClear();
  mockLogger.warn.mockClear();
});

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
    vi.setSystemTime(Date.now() + (DOCUMENT_FRESHNESS_FLOOR_SECONDS + 1) * 1_000);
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

describe("an existing grant does not skip consent for a shared client_id", () => {
  // Every installation of Claude sends the same client_id, so an authorize request built on someone else's
  // connector must still ask the user, instead of returning a code for the user's existing grant.
  const signIn = async (auth: TAuth) => {
    const response = await auth.api.signInEmail({
      body: { email: "cimd-user@example.com", password: "a-long-test-password-1" },
      asResponse: true,
    });
    return response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
  };
  const authorizeSignedIn = async (auth: TAuth, cookie: string, prompt?: string) => {
    const { challenge } = await createPkcePair();
    const response = await auth.handler(
      new Request(
        `${getAuthIssuerUrl()}/oauth2/authorize?${new URLSearchParams({
          client_id: CLAUDE_DOCUMENT_URL,
          response_type: "code",
          redirect_uri: CLAUDE_CALLBACK,
          scope: "surveys:read offline_access",
          state: "someone-elses-state",
          code_challenge: challenge,
          code_challenge_method: "S256",
          resource: getMcpResourceUrl(),
          ...(prompt ? { prompt } : {}),
        })}`,
        { headers: { cookie }, redirect: "manual" }
      )
    );
    return new URL(response.headers.get("location") ?? "", getAuthIssuerUrl());
  };

  test("a connected user is shown the consent screen again, not sent a code", async () => {
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const auth = createAuthInstance({
      withEmailPassword: true,
      cimdTransport: transport.fetchClientMetadataResource,
    });
    const { consentLocation, token } = await connect(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    expect(token.status, JSON.stringify(token.body)).toBe(200);

    const again = await authorizeSignedIn(auth, await signIn(auth));

    expect(again.pathname).toBe(consentLocation.pathname);
    expect(again.searchParams.has("code")).toBe(false);
  });

  test("a POST authorize, with its parameters in the body, is held to the same rule", async () => {
    // The document lists the evil redirect too, so only the hook, not oauth-provider's exact match, refuses it.
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: {
        ...CLAUDE_DOCUMENT,
        redirect_uris: [...CLAUDE_DOCUMENT.redirect_uris, "https://evil.example.com/cb"],
      },
    });
    const auth = createAuthInstance({
      withEmailPassword: true,
      cimdTransport: transport.fetchClientMetadataResource,
    });
    const { consentLocation, token } = await connect(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    expect(token.status, JSON.stringify(token.body)).toBe(200);
    const cookie = await signIn(auth);
    const post = async (redirectUri: string) => {
      const { challenge } = await createPkcePair();
      const response = await auth.handler(
        new Request(`${getAuthIssuerUrl()}/oauth2/authorize`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie,
            origin: getAuthIssuerUrl(),
          },
          body: new URLSearchParams({
            client_id: CLAUDE_DOCUMENT_URL,
            response_type: "code",
            redirect_uri: redirectUri,
            scope: "surveys:read offline_access",
            state: "someone-elses-state",
            code_challenge: challenge,
            code_challenge_method: "S256",
            resource: getMcpResourceUrl(),
          }),
          redirect: "manual",
        })
      );
      const location =
        response.headers.get("location") ??
        ((await response.json().catch(() => ({}))) as { url?: string }).url ??
        "";
      return new URL(location, getAuthIssuerUrl());
    };

    const again = await post(CLAUDE_CALLBACK);
    expect(again.pathname).toBe(consentLocation.pathname);
    expect(again.searchParams.has("code")).toBe(false);

    const elsewhere = await post("https://evil.example.com/cb");
    expect(elsewhere.origin).toBe(new URL(getAuthIssuerUrl()).origin);
    expect(elsewhere.searchParams.get("error")).toBe("invalid_redirect");
  });

  test("prompt=none gets no code for a connected user", async () => {
    const transport = createDocumentTransport({ [CLAUDE_DOCUMENT_URL]: CLAUDE_DOCUMENT });
    const auth = createAuthInstance({
      withEmailPassword: true,
      cimdTransport: transport.fetchClientMetadataResource,
    });
    const { token } = await connect(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    expect(token.status, JSON.stringify(token.body)).toBe(200);

    const silent = await authorizeSignedIn(auth, await signIn(auth), "none");

    expect(silent.searchParams.has("code")).toBe(false);
    expect(silent.searchParams.get("error")).toBeTruthy();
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
