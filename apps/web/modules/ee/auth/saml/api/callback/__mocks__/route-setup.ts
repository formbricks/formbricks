import { vi } from "vitest";
import type { SamlParseProbe } from "@/modules/ee/auth/saml/lib/saml-parse-budget";

export const CLAIMS = { issuer: "https://idp.example.com", id: "_resp1", inResponseTo: "_req1" };
export const PARSED: Extract<SamlParseProbe, { outcome: "parsed" }> = {
  outcome: "parsed",
  ms: 3,
  claims: CLAIMS,
};

const {
  samlResponseMock,
  decryptionKeyMock,
  jacksonMock,
  applyIPRateLimitMock,
  redirectMock,
  probeMock,
  chargeMock,
  IDP_VERIFICATION,
} = vi.hoisted(() => {
  const parseResponse = vi.fn((_body: { RelayState: string; SAMLResponse: string }) =>
    Promise.resolve({
      redirect_url: "https://app.example.com/api/auth/saml/authorize?code=c",
    })
  );
  const getDecryptionKey = vi.fn(() => Promise.resolve("sp-private-key"));
  // What jackson checks signatures with; the route passes it to the parse worker as it is (ENG-4108).
  const idpVerification = { publicKey: "idp-certificate" };
  return {
    samlResponseMock: parseResponse,
    decryptionKeyMock: getDecryptionKey,
    IDP_VERIFICATION: idpVerification,
    jacksonMock: vi.fn(() =>
      Promise.resolve({
        oauthController: { samlResponse: parseResponse },
        getDecryptionKey,
        idpVerification,
      })
    ),
    applyIPRateLimitMock: vi.fn((_config: unknown, _options?: unknown) => Promise.resolve({ allowed: true })),
    redirectMock: vi.fn((url: string) => new Response(null, { status: 307, headers: { location: url } })),
    chargeMock: vi.fn((_ms: number) => undefined),
    probeMock: vi.fn(
      (
        _samlResponse: string,
        _decryptionKey?: string | null,
        _idpVerification?: unknown
      ): Promise<SamlParseProbe> => Promise.resolve(PARSED)
    ),
  };
});

vi.mock("@/modules/ee/auth/saml/lib/jackson", () => ({ default: jacksonMock }));
vi.mock("@/modules/ee/auth/saml/lib/saml-parse-budget", () => ({
  SAML_PARSE_TIME_BUDGET_MS: 250,
  probeSamlResponseParse: probeMock,
  chargeMainThreadParse: chargeMock,
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyIPRateLimit: applyIPRateLimitMock }));
vi.mock("next/navigation", () => ({ redirect: redirectMock }));

export const b64 = (xml: string) => Buffer.from(xml).toString("base64");
export const ISSUER = "<samlp:Response><saml2:Issuer>https://idp.example.com</saml2:Issuer></samlp:Response>";

/** The error jackson throws for a response it refuses, which carries a 4xx status. */
export const jacksonError = (message: string, statusCode: number, internalError?: string) =>
  Object.assign(new Error(message), { statusCode, internalError });

export const callback = (fields: Record<string, string>) =>
  new Request("http://localhost/api/auth/saml/callback", {
    method: "POST",
    body: new URLSearchParams(fields),
  });

let clock = Date.now();
/** Cheap-path refusal logs are throttled per window: move past it, so each test sees its own line. */
export const movePastLogThrottle = () => {
  clock += 60_000;
  vi.setSystemTime(clock);
};

export const resetRouteMocks = () => {
  vi.clearAllMocks();
  probeMock.mockResolvedValue(PARSED);
  vi.useFakeTimers({ toFake: ["Date"] });
  movePastLogThrottle();
};

export {
  IDP_VERIFICATION,
  applyIPRateLimitMock,
  chargeMock,
  decryptionKeyMock,
  jacksonMock,
  probeMock,
  redirectMock,
  samlResponseMock,
};
