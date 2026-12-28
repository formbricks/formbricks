import { BASE_URL, createAuthInstance } from "./mcp-oauth-dcr-test-utils";
import { getMcpResourceUrl } from "./oauth-urls";

/*
 * OAuth helpers for the CIMD suites (ENG-2395): drive `/authorize`, consent and `/token` against an auth
 * instance from `createAuthInstance`, the way a CIMD client would.
 */

export const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
export const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
export const VSCODE_CALLBACK = "https://vscode.dev/redirect";

export type TAuth = ReturnType<typeof createAuthInstance>;

export const authorizeUrl = (clientId: string, redirectUri: string) =>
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
export const authorizeAnonymously = async (auth: TAuth, clientId: string, redirectUri: string) => {
  const response = await auth.handler(
    new Request(authorizeUrl(clientId, redirectUri), { redirect: "manual" })
  );
  const location = response.headers.get("location");
  const body = location
    ? null
    : ((await response.json().catch(() => null)) as Record<string, unknown> | null);
  return { status: response.status, location, body };
};

export const reachesLogin = (result: { location: string | null }): boolean => {
  if (!result.location) return false;
  const url = new URL(result.location, BASE_URL);
  return url.pathname === "/auth/login" && !url.searchParams.has("error");
};

/** The OAuth error a refused `/authorize` redirects to, or null when it was not refused that way. */
export const authorizeError = (result: { location: string | null }): string | null => {
  if (!result.location) return null;
  const url = new URL(result.location, BASE_URL);
  return url.pathname === "/api/auth/error" ? url.searchParams.get("error") : null;
};

export const storedClients = async (auth: TAuth) =>
  await (await auth.$context).adapter.findMany<Record<string, unknown>>({ model: "oauthClient" });

export const createPkcePair = async () => {
  const verifier = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: Buffer.from(digest).toString("base64url") };
};

/**
 * Sign up, authorize, consent and exchange the code with PKCE: the whole flow a CIMD client runs. Returns
 * the token response and the callback the code was delivered to, for the assertions of each test.
 */
export const connect = async (auth: TAuth, clientId: string, redirectUri: string) => {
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

export const tokenRequest = async (auth: TAuth, body: Record<string, string>) => {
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
