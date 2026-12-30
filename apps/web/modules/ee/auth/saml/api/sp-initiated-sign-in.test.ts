import { NextRequest } from "next/server";
import { createHash, createPublicKey, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { SAML_AUDIENCE, SAML_PATH, SAML_PRODUCT, SAML_TENANT, WEBAPP_URL } from "@/lib/constants";
import jackson from "@/modules/ee/auth/saml/lib/jackson";
import { preloadConnection } from "@/modules/ee/auth/saml/lib/preload-connection";
import { SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS } from "@/modules/ee/auth/saml/lib/saml-parse-budget";
import {
  createSpKeyPair,
  encryptAssertion,
  flatAssertion,
  nestedNamespaceAssertion,
  samlResponseWith,
} from "@/modules/ee/auth/saml/lib/tests/encrypted-saml-response";
import { createTestIdp } from "@/modules/ee/auth/saml/lib/tests/saml-test-idp";
import { GET as authorize } from "./authorize/route";
import { JACKSON_RELAY_STATE_PREFIX, POST as callback } from "./callback/route";
import { POST as token } from "./token/route";
import { GET as userinfo } from "./userinfo/route";

// ENG-4045: an SP-initiated SAML sign-in, through Formbricks' four SAML routes in the order Better Auth's SAML
// provider calls them, on a real jackson (its in-memory store) with the connection preloaded from IdP metadata as in
// production. Nothing in the SAML path is stood in for: not jackson, saml20, xml-crypto, xml-encryption nor the
// callback's parse worker. Only the licence check, the rate limiter, Next's redirect and jackson's database are.

// vitestSetup.ts stubs `createHash` for every test; the IdP's digests and the PKCE challenge need the real one.
vi.unmock("crypto");

const idp = vi.hoisted(() => ({ metadataDir: "" }));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  get SAML_XML_DIR() {
    return idp.metadataDir;
  },
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsSamlSsoEnabled: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyIPRateLimit: vi.fn(() => Promise.resolve({ allowed: true })),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => new Response(null, { status: 307, headers: { location: url } })),
}));
vi.mock("@boxyhq/saml-jackson", async (importOriginal) => {
  const originalJackson = await importOriginal<typeof import("@boxyhq/saml-jackson")>();
  return {
    ...originalJackson,
    controllers: (opts: Parameters<typeof originalJackson.controllers>[0]) =>
      originalJackson.controllers({ ...opts, db: { engine: "mem" }, noAnalytics: true }),
  };
});

const testIdp = createTestIdp();
// Better Auth's SAML provider (modules/ee/sso/lib/better-auth-providers.ts).
const BETTER_AUTH_CALLBACK = `${WEBAPP_URL}/api/auth/oauth2/callback/saml`;
const ACS_URL = `${WEBAPP_URL}${SAML_PATH}`;

const base64url = (buffer: Buffer) => buffer.toString("base64url");

/** The public half of jackson's SP certificate, which IdPs encrypt assertions to. */
const spPublicKey = async () => {
  const instance = await jackson();
  const privateKey = await instance!.getDecryptionKey();
  return createPublicKey(privateKey).export({ type: "spki", format: "pem" });
};

interface SignedXmlVerifier {
  loadSignature(signature: string): void;
  checkSignature(xml: string): boolean;
}

/** Whether `xml`'s enveloped signature verifies against `publicKey`, checked with the xml-crypto jackson signs with. */
const signatureVerifies = (xml: string, publicKey: string): boolean => {
  const fromJackson = createRequire(createRequire(import.meta.url).resolve("@boxyhq/saml-jackson"));
  const { SignedXml } = createRequire(fromJackson.resolve("@boxyhq/saml20"))("xml-crypto") as {
    SignedXml: new (options: { publicCert: string }) => SignedXmlVerifier;
  };
  const verifier = new SignedXml({ publicCert: publicKey });
  verifier.loadSignature(/<(?:\w+:)?Signature\b[\s\S]*<\/(?:\w+:)?Signature>/.exec(xml)?.[0] ?? "");
  return verifier.checkSignature(xml);
};

beforeAll(async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  idp.metadataDir = await mkdtemp(path.join(tmpdir(), "formbricks-saml-"));
  await writeFile(path.join(idp.metadataDir, "idp.xml"), testIdp.metadata);
});

afterAll(async () => {
  const { rm } = await import("node:fs/promises");
  if (idp.metadataDir) await rm(idp.metadataDir, { recursive: true, force: true });
});

/**
 * "Continue with SAML": Better Auth sends the browser to the authorize route, and jackson redirects it to the IdP
 * with a signed AuthnRequest (HTTP-Redirect binding: deflated, base64). When signing fails, jackson sends the browser
 * back to Better Auth with the reason instead, which is what ENG-4045 broke.
 */
const startSignIn = async (redirectUri = BETTER_AUTH_CALLBACK) => {
  const codeVerifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  const authorizeUrl = new URL(`${WEBAPP_URL}/api/auth/saml/authorize`);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: "dummy",
    redirect_uri: redirectUri,
    state,
    code_challenge: base64url(createHash("sha256").update(codeVerifier).digest()),
    code_challenge_method: "S256",
    provider: "saml",
    tenant: SAML_TENANT,
    product: SAML_PRODUCT,
  })) {
    authorizeUrl.searchParams.set(key, value);
  }
  const authorizeResponse = await authorize(new NextRequest(authorizeUrl));

  const authorizeBody = authorizeResponse.status >= 400 ? await authorizeResponse.text() : "";
  expect(authorizeBody).toBe("");
  const idpRedirect = new URL(authorizeResponse.headers.get("location") ?? "");
  expect(idpRedirect.searchParams.get("error_description")).toBeNull();
  expect(`${idpRedirect.origin}${idpRedirect.pathname}`).toBe(testIdp.ssoUrl);
  const authnRequest = inflateRawSync(
    Buffer.from(idpRedirect.searchParams.get("SAMLRequest") ?? "", "base64")
  ).toString("utf8");
  expect(authnRequest).toContain(`AssertionConsumerServiceURL="${ACS_URL}"`);
  expect(signatureVerifies(authnRequest, await spPublicKey())).toBe(true);
  const requestId = /\bID="([^"]+)"/.exec(authnRequest)?.[1] ?? "";
  expect(requestId).not.toBe("");

  return { codeVerifier, state, relayState: idpRedirect.searchParams.get("RelayState") ?? "", requestId };
};

/** The IdP's POST back to the callback route. */
const postToCallback = (SAMLResponse: string, RelayState: string) =>
  callback(new Request(ACS_URL, { method: "POST", body: new URLSearchParams({ SAMLResponse, RelayState }) }));

describe("SP-initiated SAML sign-in (ENG-4045)", () => {
  test.each([
    ["a signed assertion", false],
    // Decrypted twice before jackson trusts it: by the callback's parse worker (ENG-4051), then by saml20.
    ["a signed assertion encrypted to the SP", true],
  ])(
    "signs the AuthnRequest, accepts %s and hands Better Auth the user",
    async (_name, encrypted) => {
      // 1. "Continue with SAML".
      const { codeVerifier, state, relayState, requestId } = await startSignIn();

      // 2. The IdP posts its signed response back to the callback route.
      const SAMLResponse = testIdp.signedResponse({
        requestId,
        acsUrl: ACS_URL,
        audience: SAML_AUDIENCE,
        email: "ada@example.com",
        encryptFor: encrypted ? await spPublicKey() : undefined,
      });
      expect(Buffer.from(SAMLResponse, "base64").toString("utf8").includes("EncryptedAssertion")).toBe(
        encrypted
      );
      const callbackResponse = await postToCallback(SAMLResponse, relayState);

      const callbackBody = callbackResponse.status >= 400 ? await callbackResponse.text() : "";
      expect(callbackBody).toBe("");
      const betterAuthRedirect = new URL(callbackResponse.headers.get("location") ?? "");
      expect(`${betterAuthRedirect.origin}${betterAuthRedirect.pathname}`).toBe(BETTER_AUTH_CALLBACK);
      expect(betterAuthRedirect.searchParams.get("state")).toBe(state);
      const code = betterAuthRedirect.searchParams.get("code") ?? "";

      // 3. Better Auth exchanges the code, with its PKCE verifier, for jackson's access token.
      const tokenResponse = await token(
        new Request(`${WEBAPP_URL}/api/auth/saml/token`, {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            code_verifier: codeVerifier,
            redirect_uri: BETTER_AUTH_CALLBACK,
            client_id: "dummy",
            client_secret: "dummy",
          }),
        })
      );
      const { access_token } = (await tokenResponse.json()) as { access_token: string };

      // 4. ...and reads the signed-in user from the userinfo route.
      const userinfoResponse = await userinfo(
        new Request(`${WEBAPP_URL}/api/auth/saml/userinfo`, {
          headers: { authorization: `Bearer ${access_token}` },
        })
      );
      expect(await userinfoResponse.json()).toMatchObject({
        email: "ada@example.com",
        firstName: "Test",
        lastName: "User",
      });
    },
    30_000
  );

  test("refuses an assertion that does not answer this sign-in", async () => {
    const { relayState, requestId } = await startSignIn();
    const otherRequestId = `_${randomUUID()}`;
    const signed = Buffer.from(
      testIdp.signedResponse({
        requestId: otherRequestId,
        acsUrl: ACS_URL,
        audience: SAML_AUDIENCE,
        email: "ada@example.com",
      }),
      "base64"
    ).toString("utf8");
    const response = signed.replace(`InResponseTo="${otherRequestId}"`, `InResponseTo="${requestId}"`);
    expect(response).toContain(`InResponseTo="${otherRequestId}"`);

    const callbackResponse = await postToCallback(Buffer.from(response).toString("base64"), relayState);

    expect(callbackResponse.status).toBe(400);
    expect(callbackResponse.headers.get("location")).toBeNull();
  }, 30_000);

  // ENG-7315: the connection allows one redirect_uri, Better Auth's callback. Jackson compares only the origin unless
  // told to match the path too, so before this any page on the Formbricks origin could receive the code.
  test.each([
    ["another page on the Formbricks origin", `${WEBAPP_URL}/some/other/page`],
    ["the callback path with a suffix", `${BETTER_AUTH_CALLBACK}/extra`],
    ["the callback of another provider", `${WEBAPP_URL}/api/auth/oauth2/callback/github`],
  ])("refuses to deliver the code to %s", async (_name, redirectUri) => {
    const authorizeUrl = new URL(`${WEBAPP_URL}/api/auth/saml/authorize`);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: "dummy",
      redirect_uri: redirectUri,
      state: "state",
      code_challenge: base64url(createHash("sha256").update("verifier").digest()),
      code_challenge_method: "S256",
      provider: "saml",
      tenant: SAML_TENANT,
      product: SAML_PRODUCT,
    })) {
      authorizeUrl.searchParams.set(key, value);
    }

    const response = await authorize(new NextRequest(authorizeUrl));

    expect(response.status).toBe(500);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toContain("Redirect URL is not allowed.");
  });

  // A connection stored by a release that allowed the whole origin is overwritten on boot: same IdP, same client ID.
  test("pins the redirect of a connection stored with the whole origin on the next preload", async () => {
    const { connectionController } = (await jackson())!;
    const [stored] = await connectionController.getConnections({
      tenant: SAML_TENANT,
      product: SAML_PRODUCT,
    });
    await connectionController.createSAMLConnection({
      name: "SAML SSO",
      defaultRedirectUrl: `${WEBAPP_URL}/auth/login`,
      redirectUrl: [`${WEBAPP_URL}/*`],
      tenant: SAML_TENANT,
      product: SAML_PRODUCT,
      rawMetadata: testIdp.metadata,
    });

    await preloadConnection(connectionController);

    const connections = await connectionController.getConnections({
      tenant: SAML_TENANT,
      product: SAML_PRODUCT,
    });
    expect(connections).toHaveLength(1);
    expect(connections[0].clientID).toBe(stored.clientID);
    expect(connections[0].redirectUrl).toEqual([BETTER_AUTH_CALLBACK]);
  });

  // ENG-4045 moves xml-crypto, which checks the IdP's signature, onto its own xmldom copy. Signing working is only half
  // of it: a signature that does not hold must still be refused, with no code handed to Better Auth.
  const otherIdp = createTestIdp();
  test.each([
    [
      "signed with a key the connection does not trust",
      (options: Parameters<typeof testIdp.signedResponse>[0]) => otherIdp.signedResponse(options),
    ],
    [
      "changed after it was signed",
      (options: Parameters<typeof testIdp.signedResponse>[0]) => {
        const signed = Buffer.from(testIdp.signedResponse(options), "base64").toString("utf8");
        const changed = signed.replaceAll(options.email, "mallory@example.com");
        expect(changed).not.toBe(signed);
        return Buffer.from(changed, "utf8").toString("base64");
      },
    ],
  ])(
    "refuses a response %s",
    async (_name, respond) => {
      const { relayState, requestId } = await startSignIn();
      const SAMLResponse = respond({
        requestId,
        acsUrl: ACS_URL,
        audience: SAML_AUDIENCE,
        email: "ada@example.com",
      });

      const callbackResponse = await postToCallback(SAMLResponse, relayState);

      expect(callbackResponse.status).toBe(400);
      expect(callbackResponse.headers.get("location")).toBeNull();
      expect(await callbackResponse.json()).toMatchObject({ code: "bad_request" });
    },
    30_000
  );
});

// ENG-6646: the callback's parse worker opens an encrypted assertion before jackson checks the issuer, the connection
// and the SP session. When it then refuses what it found, the answer must be the one jackson gives an assertion that
// does not decrypt, whatever state those checks are in, or it tells an anonymous sender which ciphertexts decrypt.
describe("an encrypted assertion the parse worker refuses once opened (ENG-6646)", () => {
  beforeEach(() => {
    // Each test starts with the whole main-thread allowance, as in saml-parse-budget.test.ts.
    if (globalThis.samlParsePool) globalThis.samlParsePool.allowanceMs = SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS;
  });

  const encryptedTo = (publicKey: string, plaintext: string, issuer: string) =>
    Buffer.from(samlResponseWith(encryptAssertion(plaintext, publicKey), issuer)).toString("base64");

  /** Everything a caller learns from the callback's answer: status, every header and body. */
  const answerTo = async (SAMLResponse: string, RelayState: string, browser: boolean) => {
    const response = await callback(
      new Request(ACS_URL, {
        method: "POST",
        headers: browser ? { "sec-fetch-mode": "navigate" } : {},
        body: new URLSearchParams({ SAMLResponse, RelayState }),
      })
    );
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    };
  };

  test.each([
    // jackson refuses before decrypting: no SP session behind the RelayState.
    ["no session", "the configured", false, 403],
    // ...or no connection for the issuer, which it checks first.
    ["no session", "an unknown", false, 403],
    ["a live session", "an unknown", true, 403],
    // jackson gets as far as decrypting, and fails the response.
    ["a live session", "the configured", true, 400],
  ])(
    "answers as for one that does not decrypt, with %s and %s issuer",
    async (_session, issuerKind, liveSession, status) => {
      const relayState = liveSession
        ? (await startSignIn()).relayState
        : `${JACKSON_RELAY_STATE_PREFIX}${randomUUID()}`;
      const issuer = issuerKind === "the configured" ? testIdp.entityId : "https://unknown-idp.example.com";
      const sp = await spPublicKey();
      const elsewhere = createSpKeyPair().publicKey;
      const samlResponse = vi.spyOn((await jackson())!.oauthController, "samlResponse");
      /** The response jackson was last handed, decoded. */
      const handedToJackson = () =>
        Buffer.from(samlResponse.mock.lastCall?.[0].SAMLResponse ?? "", "base64").toString("utf8");

      for (const browser of [false, true]) {
        const undecryptable = await answerTo(
          encryptedTo(elsewhere, flatAssertion(13_000), issuer),
          relayState,
          browser
        );
        expect(undecryptable.status).toBe(browser ? 303 : status);
        expect(handedToJackson()).toContain("EncryptedAssertion");
        // Opened, then refused: past the byte bounds once decrypted, and too costly to parse once decrypted.
        for (const plaintext of [flatAssertion(13_000), nestedNamespaceAssertion(4000)]) {
          expect(await answerTo(encryptedTo(sp, plaintext, issuer), relayState, browser)).toEqual(
            undecryptable
          );
          // jackson judged the response without its assertion: the plaintext never reached it.
          expect(handedToJackson()).not.toContain("EncryptedAssertion");
          expect(handedToJackson()).toContain(issuer);
        }
      }
      samlResponse.mockRestore();
    },
    60_000
  );
});

// ENG-7054: a SAMLResponse saml20 cannot parse made jackson throw an xmldom `ParseError` (or saml20's own "Invalid XML."),
// which carries no status, so the callback answered 500 and reached Sentry for every anonymous probe. It is the sender's
// fault: a browser goes back to the login page, any other caller gets a 400, and no session is started.
describe("a SAMLResponse saml20 cannot parse (ENG-7054)", () => {
  beforeEach(() => {
    if (globalThis.samlParsePool) globalThis.samlParsePool.allowanceMs = SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS;
  });

  const post = (SAMLResponse: string, RelayState: string, browser: boolean) =>
    callback(
      new Request(ACS_URL, {
        method: "POST",
        headers: browser ? { accept: "text/html" } : {},
        body: new URLSearchParams({ SAMLResponse, RelayState }),
      })
    );

  test.each([
    // The QA report's two bodies: base64 of "not-xml", and text that is not base64, which decodes to nothing.
    ["not XML", Buffer.from("not-xml").toString("base64")],
    ["not base64", "%%%"],
    ["XML with a parse error", Buffer.from("<samlp:Response><a></samlp:Response>").toString("base64")],
    ["XML with two roots", Buffer.from("<a/><b/>").toString("base64")],
  ])(
    "refuses one that is %s as the sender's fault, without asking jackson",
    async (_name, SAMLResponse) => {
      const samlResponse = vi.spyOn((await jackson())!.oauthController, "samlResponse");
      for (const relayState of ["", `${JACKSON_RELAY_STATE_PREFIX}${randomUUID()}`]) {
        const browser = await post(SAMLResponse, relayState, true);
        expect(browser.status).toBe(303);
        expect(browser.headers.get("location")).toBe(`${WEBAPP_URL}/auth/login?error=saml_response_rejected`);
        expect(browser.headers.get("set-cookie")).toBeNull();

        const api = await post(SAMLResponse, relayState, false);
        expect(api.status).toBe(400);
        expect(await api.json()).toMatchObject({ code: "bad_request" });
      }
      expect(samlResponse).not.toHaveBeenCalled();
      samlResponse.mockRestore();
    },
    30_000
  );

  test("still hands jackson well-formed junk, which it answers itself", async () => {
    // The QA report's control: `<a/>` is readable XML, and jackson refuses it (IdP-initiated sign-in is off).
    const response = await post(Buffer.from("<a/>").toString("base64"), "", true);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${WEBAPP_URL}/auth/login?error=saml_connection_unavailable`
    );
  });
});
