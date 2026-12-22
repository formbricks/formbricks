import "./__mocks__/mcp-oauth-dcr-setup";
import { describe, expect, test } from "vitest";
import { prepareDcrRequest } from "./mcp-dcr-application-type";
import {
  BASE_URL,
  LOOPBACK_REGISTRATION,
  REGISTER_PATH,
  createAuthInstance,
  registrationRequest,
  throughRoute,
} from "./mcp-oauth-dcr-test-utils";
import { getAuthIssuerUrl, getMcpResourceUrl } from "./oauth-urls";

/**
 * The DCR redirect-URI allowlist (ENG-3086) against the REAL plugin, which is the only place its two
 * load-bearing assumptions can be checked. The allowlist is a pre-handler gate keyed on the request
 * path, so it is only complete while upstream agrees with it about (a) which paths reach
 * `/oauth2/register` and (b) which bodies that endpoint will parse. Either could change under a
 * version bump, and either changing silently reopens the hole — a path upstream routes but the gate
 * does not match is a bypass, not a 404. So both are asserted here rather than reasoned about, the
 * same discipline as the `application_type` pair in `mcp-oauth-dcr.test.ts`.
 */
describe("DCR redirect-URI allowlist vs. the real plugin (ENG-3086)", () => {
  /** The pentest report's payload, byte for byte (ENG-3086). */
  const REPORTED_REGISTRATION = JSON.stringify({
    client_name: "SecurityResearchVerify1",
    redirect_uris: ["https://attacker-controlled-test.example.org/cb"],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });

  test("upstream alone registers the reported attacker client", async () => {
    const response = await createAuthInstance().handler(
      registrationRequest(REGISTER_PATH, REPORTED_REGISTRATION)
    );
    const body = (await response.json()) as { client_id?: string };

    // The vulnerability itself: an anonymous caller, an attacker-controlled https redirect, a
    // client_id back. This is what the gate below has to be measured against.
    expect(response.status).toBe(201);
    expect(body.client_id).toBeTruthy();
  });

  test("the gate rejects that same registration before upstream sees it", async () => {
    const response = await throughRoute(
      createAuthInstance(),
      registrationRequest(REGISTER_PATH, REPORTED_REGISTRATION)
    );
    const body = (await response.json()) as { error?: string };

    expect(response.status).toBe(400);
    expect(body.error).toBe("invalid_redirect_uri");
  });

  test("a loopback MCP registration still reaches upstream and registers", async () => {
    const response = await throughRoute(
      createAuthInstance(),
      registrationRequest(REGISTER_PATH, LOOPBACK_REGISTRATION)
    );
    const body = (await response.json()) as { client_id?: string };

    // Through the gate AND through the application_type inference — the shape a real MCP client sends.
    expect(response.status).toBe(201);
    expect(body.client_id).toBeTruthy();
  });

  // Paths the gate matches. `..` and a query string are the two that would slip past a naive
  // pathname comparison, so they are pinned as matched rather than left to the router.
  test.each([REGISTER_PATH, `${REGISTER_PATH}?x=1`, "/api/auth/x/../oauth2/register"])(
    "the gate matches %s",
    async (path) => {
      const response = await throughRoute(
        createAuthInstance(),
        registrationRequest(path, REPORTED_REGISTRATION)
      );

      expect(response.status).toBe(400);
    }
  );

  // …and the mirror image: every near-miss spelling the gate does NOT match must be a path upstream
  // does not route either. A 201 here would mean the allowlist can be walked around by rewriting the
  // URL, which is the failure mode a pre-handler gate has and a plugin-level hook would not.
  test.each([
    `${REGISTER_PATH}/`,
    "/api/auth/oauth2/REGISTER",
    "/api/auth/oauth2/regis%74er",
    "/api/auth//oauth2/register",
    `${REGISTER_PATH}.`,
    `${REGISTER_PATH};x`,
    `${REGISTER_PATH}%20`,
  ])("upstream does not route %s, which the gate deliberately ignores", async (path) => {
    // Returned as the very same object: the gate does not read this request at all, let alone judge it.
    const probe = registrationRequest(path, REPORTED_REGISTRATION);
    expect(await prepareDcrRequest(probe)).toBe(probe);

    const response = await createAuthInstance().handler(registrationRequest(path, REPORTED_REGISTRATION));

    expect(response.status).toBe(404);
  });

  // The other half of the same question: the gate reads the body as JSON, so a content type upstream
  // would parse some other way would be a bypass. Upstream accepts application/json only.
  test("upstream refuses a form-encoded registration outright", async () => {
    const response = await createAuthInstance().handler(
      registrationRequest(
        REGISTER_PATH,
        `redirect_uris[]=${encodeURIComponent("https://attacker-controlled-test.example.org/cb")}`,
        "application/x-www-form-urlencoded"
      )
    );

    expect(response.status).toBe(415);
  });
});

/**
 * ENG-3471. Hosted MCP connectors (claude.ai, ChatGPT) connect from the vendor's cloud and register a
 * fixed `https` callback on the vendor's own origin. The ENG-3086 gate allows those exact URIs — the
 * bodies below are the shapes the vendors actually send — and this suite proves the rest of the chain
 * works once it does: upstream accepts them as public `web` clients, and the flow reaches a token.
 *
 * It also pins the upstream behaviour the whole design rests on. The gate only decides what may be
 * REGISTERED; what may be REDIRECTED TO is decided by Better Auth at `/authorize`. If that ever matched
 * an https redirect URI loosely (prefix, path, query), registering `https://claude.ai/api/mcp/auth_callback`
 * would let an attacker send codes to any page on claude.ai. So the exact match is asserted here.
 */
describe("hosted MCP connector registration vs. the real plugin (ENG-3471)", () => {
  const CLAUDE_AI = "https://claude.ai/api/mcp/auth_callback";
  const CLAUDE_COM = "https://claude.com/api/mcp/auth_callback";
  const CHATGPT = "https://chatgpt.com/connector_platform_oauth_redirect";

  // claude.ai lists both callbacks in one body and sends no application_type.
  const CLAUDE_REGISTRATION = JSON.stringify({
    client_name: "Claude",
    redirect_uris: [CLAUDE_AI, CLAUDE_COM],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });

  const CHATGPT_REGISTRATION = JSON.stringify({
    client_name: "ChatGPT",
    redirect_uris: [CHATGPT],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });

  // `vitestSetup.ts` stubs node:crypto's createHash, so PKCE is computed with WebCrypto.
  const createPkcePair = async () => {
    const verifier = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: Buffer.from(digest).toString("base64url") };
  };

  test.each([
    ["claude.ai", CLAUDE_REGISTRATION],
    ["ChatGPT", CHATGPT_REGISTRATION],
  ])("a %s registration passes the gate and registers as a public web client", async (_client, body) => {
    const response = await throughRoute(createAuthInstance(), registrationRequest(REGISTER_PATH, body));
    const registered = (await response.json()) as {
      client_id?: string;
      token_endpoint_auth_method?: string;
      redirect_uris?: string[];
    };

    expect(response.status).toBe(201);
    expect(registered.client_id).toBeTruthy();
    expect(registered.token_endpoint_auth_method).toBe("none");
    expect(registered.redirect_uris).toEqual((JSON.parse(body) as { redirect_uris: string[] }).redirect_uris);
  });

  test("a lookalike of a hosted callback is still refused by the gate", async () => {
    const response = await throughRoute(
      createAuthInstance(),
      registrationRequest(
        REGISTER_PATH,
        JSON.stringify({ ...JSON.parse(CLAUDE_REGISTRATION), redirect_uris: [`${CLAUDE_AI}/`] })
      )
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "invalid_redirect_uri" });
  });

  test("a registered claude.ai client completes consent → code → token for the MCP resource", async () => {
    const auth = createAuthInstance({ withEmailPassword: true });
    const registration = await throughRoute(auth, registrationRequest(REGISTER_PATH, CLAUDE_REGISTRATION));
    const { client_id: clientId } = (await registration.json()) as { client_id: string };

    const signUp = await auth.api.signUpEmail({
      body: { email: "connector-user@example.com", password: "a-long-test-password-1", name: "User" },
      asResponse: true,
    });
    const cookie = signUp.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    const { verifier, challenge } = await createPkcePair();
    const resource = getMcpResourceUrl();
    const query = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: CLAUDE_AI,
      scope: "surveys:read offline_access",
      state: "claude-state",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource,
    });
    const authorize = await auth.handler(
      new Request(`${BASE_URL}/api/auth/oauth2/authorize?${query.toString()}`, {
        headers: { cookie },
        redirect: "manual",
      })
    );
    const consentLocation = new URL(authorize.headers.get("location") ?? "", BASE_URL);
    // Consent is never skipped for a dynamically registered client.
    expect(consentLocation.pathname).toBe("/account/authorize");

    const consent = await auth.handler(
      new Request(`${BASE_URL}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin: BASE_URL },
        body: JSON.stringify({ accept: true, oauth_query: consentLocation.search.slice(1) }),
      })
    );
    const { url: callbackUrl } = (await consent.json()) as { url: string };
    const callback = new URL(callbackUrl);

    expect(`${callback.origin}${callback.pathname}`).toBe(CLAUDE_AI);
    expect(callback.searchParams.get("state")).toBe("claude-state");
    // RFC 9207: ChatGPT only uses its stable callback when the AS returns `iss`.
    expect(callback.searchParams.get("iss")).toBe(getAuthIssuerUrl());

    const token = await auth.handler(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: callback.searchParams.get("code") ?? "",
          redirect_uri: CLAUDE_AI,
          client_id: clientId,
          code_verifier: verifier,
          resource,
        }),
      })
    );
    const tokens = (await token.json()) as { access_token: string; refresh_token?: string };

    expect(token.status).toBe(200);
    expect(tokens.refresh_token).toBeTruthy();
    const claims = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString()) as {
      aud: string | string[];
    };
    expect([claims.aud].flat()).toContain(resource);
  });

  test.each([`${CLAUDE_AI}?next=https://evil.example.com`, `${CLAUDE_AI}/`, "https://claude.ai/other"])(
    "upstream refuses to redirect a registered claude.ai client to %s",
    async (redirectUri) => {
      const auth = createAuthInstance();
      const registration = await throughRoute(auth, registrationRequest(REGISTER_PATH, CLAUDE_REGISTRATION));
      const { client_id: clientId } = (await registration.json()) as { client_id: string };
      const { challenge } = await createPkcePair();

      const authorize = await auth.handler(
        new Request(
          `${BASE_URL}/api/auth/oauth2/authorize?${new URLSearchParams({
            client_id: clientId,
            response_type: "code",
            redirect_uri: redirectUri,
            scope: "surveys:read",
            state: "s",
            code_challenge: challenge,
            code_challenge_method: "S256",
          }).toString()}`,
          { redirect: "manual" }
        )
      );
      const location = authorize.headers.get("location") ?? "";

      // Upstream answers on its own error page and never sends the browser to the unregistered URI.
      expect(location).not.toContain("claude.ai");
      expect(location).toContain("invalid_redirect");
    }
  );
});
