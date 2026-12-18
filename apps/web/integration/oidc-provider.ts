import { type CryptoKey, type JWK, SignJWT, exportJWK, generateKeyPair } from "jose";
import { randomUUID } from "node:crypto";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A real OpenID provider on a loopback port, for driving SSO sign-ins through the Better Auth route
 * (ENG-2445). Not a stub of Better Auth: it serves discovery, a JWKS, an authorization endpoint, a token
 * endpoint and userinfo, issues single-use authorization codes, checks the PKCE verifier, the client
 * secret and the `redirect_uri` on the exchange, and signs RS256 id_tokens that carry the caller's
 * `nonce`. Better Auth verifies those tokens against the JWKS exactly as it would a production IdP's.
 *
 * Nothing leaves the machine: the server listens on 127.0.0.1 only.
 */

export interface TOidcSubject {
  sub: string;
  email: string;
  name: string;
}

/** How the next token exchange answers. Anything but `valid` must make the sign-in fail. */
export type TTokenResponseMode = "valid" | "foreign-signature";

interface TPendingCode {
  subject: TOidcSubject;
  redirectUri: string;
  codeChallenge: string;
  nonce: string | undefined;
}

export interface TOidcProvider {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The person who signs in at the next authorization request. */
  setSubject: (subject: TOidcSubject) => void;
  setTokenResponseMode: (mode: TTokenResponseMode) => void;
  /** Every `redirect_uri` the provider received since the last reset, per endpoint, in order. */
  redirectUris: () => { authorize: string[]; token: string[] };
  /** How many authorization codes were exchanged for tokens since the last reset. */
  exchangedCodes: () => number;
  /** Forgets every code, token and count, and answers token exchanges validly again. */
  reset: () => void;
  close: () => Promise<void>;
}

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
};

const s256 = async (verifier: string): Promise<string> =>
  Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString(
    "base64url"
  );

/** The client credentials from either `client_secret_basic` or `client_secret_post`. */
const clientCredentials = (request: IncomingMessage, form: URLSearchParams) => {
  const basic = /^Basic (.+)$/i.exec(request.headers.authorization ?? "");
  if (basic) {
    const [id, secret] = Buffer.from(basic[1], "base64").toString("utf8").split(":").map(decodeURIComponent);
    return { id, secret };
  }
  return { id: form.get("client_id") ?? undefined, secret: form.get("client_secret") ?? undefined };
};

export const startOidcProvider = async (): Promise<TOidcProvider> => {
  const clientId = "formbricks-integration";
  const clientSecret = `secret-${randomUUID()}`;
  const keyId = randomUUID();
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  // Signs with a key the JWKS never publishes: a token Better Auth must refuse.
  const { privateKey: foreignKey } = await generateKeyPair("RS256");
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid: keyId, alg: "RS256", use: "sig" };

  const codes = new Map<string, TPendingCode>();
  const accessTokens = new Map<string, TOidcSubject>();
  const redirectUris = { authorize: [] as string[], token: [] as string[] };
  let subject: TOidcSubject | undefined;
  let tokenResponseMode: TTokenResponseMode = "valid";
  let exchanged = 0;
  let issuer = "";

  const signIdToken = (key: CryptoKey, claims: TOidcSubject, nonce: string | undefined) =>
    new SignJWT({
      email: claims.email,
      email_verified: true,
      name: claims.name,
      ...(nonce && { nonce }),
    })
      .setProtectedHeader({ alg: "RS256", kid: keyId })
      .setIssuer(issuer)
      .setSubject(claims.sub)
      .setAudience(clientId)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key);

  const authorize = (url: URL, response: ServerResponse): void => {
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    redirectUris.authorize.push(redirectUri);
    if (url.searchParams.get("client_id") !== clientId || !redirectUri || !subject) {
      sendJson(response, 400, { error: "invalid_request" });
      return;
    }
    if (url.searchParams.get("code_challenge_method") !== "S256") {
      sendJson(response, 400, { error: "invalid_request", error_description: "PKCE S256 required" });
      return;
    }
    const code = randomUUID();
    codes.set(code, {
      subject,
      redirectUri,
      codeChallenge: url.searchParams.get("code_challenge") ?? "",
      nonce: url.searchParams.get("nonce") ?? undefined,
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    // RFC 9207: Better Auth compares this against the discovered issuer when it is present.
    back.searchParams.set("iss", issuer);
    response.writeHead(302, { location: back.toString() });
    response.end();
  };

  const token = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const form = new URLSearchParams(await readBody(request));
    const code = form.get("code") ?? "";
    const pending = codes.get(code);
    // Single use, as RFC 6749 §4.1.2 requires.
    codes.delete(code);
    redirectUris.token.push(form.get("redirect_uri") ?? "");
    const client = clientCredentials(request, form);
    if (
      !pending ||
      client.id !== clientId ||
      client.secret !== clientSecret ||
      form.get("grant_type") !== "authorization_code" ||
      form.get("redirect_uri") !== pending.redirectUri ||
      (await s256(form.get("code_verifier") ?? "")) !== pending.codeChallenge
    ) {
      sendJson(response, 400, { error: "invalid_grant" });
      return;
    }
    exchanged += 1;
    const accessToken = randomUUID();
    accessTokens.set(accessToken, pending.subject);
    const signingKey = tokenResponseMode === "valid" ? privateKey : foreignKey;
    sendJson(response, 200, {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 300,
      scope: "openid email profile",
      id_token: await signIdToken(signingKey, pending.subject, pending.nonce),
    });
  };

  const userinfo = (request: IncomingMessage, response: ServerResponse): void => {
    const bearer = /^Bearer (.+)$/i.exec(request.headers.authorization ?? "")?.[1];
    const claims = bearer ? accessTokens.get(bearer) : undefined;
    if (!claims) {
      sendJson(response, 401, { error: "invalid_token" });
      return;
    }
    sendJson(response, 200, { ...claims, email_verified: true });
  };

  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", issuer);
    const route = `${request.method} ${url.pathname}`;
    const handle = async () => {
      switch (route) {
        case "GET /.well-known/openid-configuration":
          return sendJson(response, 200, {
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            userinfo_endpoint: `${issuer}/userinfo`,
            jwks_uri: `${issuer}/jwks`,
            response_types_supported: ["code"],
            subject_types_supported: ["public"],
            id_token_signing_alg_values_supported: ["RS256"],
            token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
            code_challenge_methods_supported: ["S256"],
            scopes_supported: ["openid", "email", "profile"],
          });
        case "GET /jwks":
          return sendJson(response, 200, { keys: [publicJwk] });
        case "GET /authorize":
          return authorize(url, response);
        case "POST /token":
          return token(request, response);
        case "GET /userinfo":
          return userinfo(request, response);
        default:
          return sendJson(response, 404, { error: "not_found" });
      }
    };
    handle().catch(() => sendJson(response, 500, { error: "server_error" }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    clientId,
    clientSecret,
    setSubject: (next) => {
      subject = next;
    },
    setTokenResponseMode: (mode) => {
      tokenResponseMode = mode;
    },
    redirectUris: () => ({ authorize: [...redirectUris.authorize], token: [...redirectUris.token] }),
    exchangedCodes: () => exchanged,
    reset: () => {
      codes.clear();
      accessTokens.clear();
      redirectUris.authorize.length = 0;
      redirectUris.token.length = 0;
      exchanged = 0;
      tokenResponseMode = "valid";
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
};
