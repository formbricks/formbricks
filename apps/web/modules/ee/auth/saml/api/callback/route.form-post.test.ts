import {
  ISSUER,
  PARSED,
  applyIPRateLimitMock,
  b64,
  callback,
  decryptionKeyMock,
  jacksonError,
  jacksonMock,
  probeMock,
  samlResponseMock,
} from "./__mocks__/route-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { WEBAPP_URL } from "@/lib/constants";
import { SAML_RESPONSE_MARKUP_BUDGET } from "@/modules/ee/auth/saml/lib/saml-response-bounds";
import { POST, type SamlErrorCode, buildLoginErrorUrl } from "./route";

describe("SAML callback route", () => {
  let clock = Date.now();
  beforeEach(() => {
    vi.clearAllMocks();
    probeMock.mockResolvedValue(PARSED);
    // Cheap-path refusal logs are throttled per window: move past it so each test sees its own line.
    vi.useFakeTimers({ toFake: ["Date"] });
    clock += 60_000;
    vi.setSystemTime(clock);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("a browser's form post", () => {
    const browserPost = (fields: Record<string, string>, headers: Record<string, string>) =>
      new Request("http://localhost/api/auth/saml/callback", {
        method: "POST",
        headers,
        body: new URLSearchParams(fields),
      });
    const NAVIGATE = { "sec-fetch-mode": "navigate", accept: "text/html" };

    const VALID = { SAMLResponse: b64(ISSUER), RelayState: "s" };

    // Every way the callback refuses a response, and the code the login page shows for it.
    const REFUSALS: [string, Record<string, string> | null, () => unknown, SamlErrorCode][] = [
      ["a body that is not a form", null, () => undefined, "saml_response_rejected"],
      [
        "an empty SAMLResponse",
        { SAMLResponse: "", RelayState: "s" },
        () => undefined,
        "saml_response_rejected",
      ],
      [
        "markup over the budget",
        { SAMLResponse: b64(`<r>${"<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET)}</r>`), RelayState: "s" },
        () => undefined,
        "saml_response_rejected",
      ],
      [
        "a DOCTYPE",
        { SAMLResponse: b64('<!DOCTYPE r SYSTEM "x"><r/>'), RelayState: "s" },
        () => undefined,
        "saml_response_rejected",
      ],
      [
        "the per-IP limit",
        VALID,
        () => applyIPRateLimitMock.mockRejectedValueOnce(new TooManyRequestsError("Maximum reached.", 30)),
        "saml_unavailable",
      ],
      [
        "a full parse queue",
        VALID,
        () => probeMock.mockResolvedValueOnce({ outcome: "busy" }),
        "saml_unavailable",
      ],
      [
        "a failed parse worker",
        VALID,
        () => probeMock.mockResolvedValueOnce({ outcome: "failed" }),
        "saml_unavailable",
      ],
      [
        "a response saml20 cannot read",
        VALID,
        () => probeMock.mockResolvedValueOnce({ outcome: "unreadable" }),
        "saml_response_rejected",
      ],
      [
        "a parse past the budget",
        VALID,
        () => probeMock.mockResolvedValueOnce({ outcome: "too_costly", reason: "time" }),
        "saml_response_rejected",
      ],
      [
        "a connection jackson cannot find",
        VALID,
        () => samlResponseMock.mockRejectedValueOnce(jacksonError("x", 403, "SAML connection not found.")),
        "saml_connection_unavailable",
      ],
      [
        "a response that names no issuer",
        VALID,
        () => samlResponseMock.mockRejectedValueOnce(jacksonError("x", 403, "Issuer not found.")),
        "saml_response_rejected",
      ],
      [
        "a RelayState jackson did not issue",
        VALID,
        () =>
          samlResponseMock.mockRejectedValueOnce(
            jacksonError("Unable to validate state from the origin request.", 403)
          ),
        "saml_response_rejected",
      ],
      [
        "a response that fails validation",
        VALID,
        () =>
          samlResponseMock.mockResolvedValueOnce({
            redirect_url: "https://app.example.com/cb?error=access_denied&error_description=Bad%20signature",
            error: "Bad signature",
          } as never),
        "saml_response_rejected",
      ],
      [
        "a decrypted assertion past the bounds, as jackson refuses one that does not decrypt",
        VALID,
        () => {
          probeMock.mockResolvedValueOnce({
            outcome: "refused_encrypted",
            issuer: "https://idp.example.com",
            cause: { reason: "depth", markup: 80, depth: 70, decryptedBytes: 4_000 },
          });
          samlResponseMock.mockRejectedValueOnce(
            jacksonError("Unable to validate state from the origin request.", 403)
          );
        },
        "saml_response_rejected",
      ],
      [
        "SAML not being licensed",
        VALID,
        () => jacksonMock.mockResolvedValueOnce(undefined as never),
        "saml_connection_unavailable",
      ],
      [
        "jackson's decryption key being unreadable",
        { ...VALID, RelayState: "boxyhq_jackson_s" },
        () => decryptionKeyMock.mockRejectedValueOnce(new Error("Certificate store not initialized")),
        "saml_unavailable",
      ],
    ];

    test.each(REFUSALS)(
      "is sent to the login page with a fixed code for %s",
      async (_name, fields, arrange, code) => {
        vi.spyOn(logger, "warn").mockImplementation(() => undefined);
        vi.spyOn(logger, "error").mockImplementation(() => undefined);
        arrange();
        const request = fields
          ? browserPost(fields, NAVIGATE)
          : new Request("http://localhost/api/auth/saml/callback", {
              method: "POST",
              headers: NAVIGATE,
              body: "{}",
            });

        const response = await POST(request);

        expect(response.status).toBe(303);
        const location = response.headers.get("location") ?? "";
        expect(location).toBe(buildLoginErrorUrl(WEBAPP_URL, code));
        expect(location.startsWith(`${WEBAPP_URL.replace(/\/+$/, "")}/auth/login?`)).toBe(true);
        expect(location).not.toMatch(/signature|connection not found/i);
      }
    );

    test.each([
      ["https://forms.example.com", "https://forms.example.com/auth/login?error=saml_unavailable"],
      [
        "https://example.com/custom-path",
        "https://example.com/custom-path/auth/login?error=saml_unavailable",
      ],
      [
        "https://example.com/custom-path/",
        "https://example.com/custom-path/auth/login?error=saml_unavailable",
      ],
    ])("keeps the base path of %s in the login URL", (webappUrl, expected) => {
      expect(buildLoginErrorUrl(webappUrl, "saml_unavailable")).toBe(expected);
    });

    test("falls back to Accept when the browser sends no Fetch Metadata", async () => {
      const response = await POST(
        browserPost({ SAMLResponse: "", RelayState: "s" }, { accept: "text/html" })
      );

      expect(response.status).toBe(303);
    });

    test("leaves a fetch with Fetch Metadata to the JSON answer, whatever it accepts", async () => {
      const response = await POST(
        browserPost({ SAMLResponse: "", RelayState: "s" }, { "sec-fetch-mode": "cors", accept: "text/html" })
      );

      expect(response.status).toBe(400);
    });
  });

  test.each([
    ["a jackson error with a 5xx status", Object.assign(new Error("db down"), { statusCode: 500 })],
    ["any other error", new Error("boom")],
  ])("lets %s propagate", async (_name, error) => {
    samlResponseMock.mockRejectedValueOnce(error);

    await expect(POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }))).rejects.toBe(error);
  });

  test("answers 429 with Retry-After once the caller's IP is over its limit, before jackson parses anything", async () => {
    applyIPRateLimitMock.mockRejectedValueOnce(
      new TooManyRequestsError("Maximum number of requests reached.", 42)
    );

    const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(samlResponseMock).not.toHaveBeenCalled();
  });

  test.each([
    ["a body that is not a form", () => new Request("http://localhost/x", { method: "POST", body: "{}" })],
    ["an empty SAMLResponse", () => callback({ SAMLResponse: "", RelayState: "s" })],
    [
      "a response over the markup budget",
      () =>
        callback({
          SAMLResponse: b64(`<r>${"<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET)}</r>`),
          RelayState: "s",
        }),
    ],
  ])("does not count %s against the per-IP limit", async (_name, request) => {
    // Junk refused by the cheap checks must not spend the sign-ins of a tenant behind the same NAT.
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    const response = await POST(request());

    expect(response.status).toBe(400);
    expect(applyIPRateLimitMock).not.toHaveBeenCalled();
  });

  test("lets any other rate-limiter error propagate", async () => {
    const boom = new Error("redis exploded");
    applyIPRateLimitMock.mockRejectedValueOnce(boom);

    await expect(POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }))).rejects.toBe(boom);
    expect(samlResponseMock).not.toHaveBeenCalled();
  });

  test("answers 403 without rate limiting or parsing when SAML is not licensed", async () => {
    jacksonMock.mockResolvedValueOnce(undefined as never);

    const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

    expect(response.status).toBe(403);
    expect(applyIPRateLimitMock).not.toHaveBeenCalled();
    expect(samlResponseMock).not.toHaveBeenCalled();
  });

  test("hands an IdP-initiated response with no RelayState to jackson as an empty RelayState", async () => {
    const response = await POST(callback({ SAMLResponse: b64(ISSUER) }));

    expect(response.status).toBe(307);
    expect(samlResponseMock).toHaveBeenCalledWith({ RelayState: "", SAMLResponse: b64(ISSUER) });
  });

  test.each([
    ["no SAMLResponse", { RelayState: "s" }],
    ["an empty SAMLResponse", { SAMLResponse: "", RelayState: "s" }],
    ["SAMLResponse as a file part", { SAMLResponse: new File([b64(ISSUER)], "r.xml"), RelayState: "s" }],
    ["RelayState as a file part", { SAMLResponse: b64(ISSUER), RelayState: new File(["s"], "s.txt") }],
  ])("answers 400 to %s without handing it to jackson", async (_name, fields) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);

    const response = await POST(
      new Request("http://localhost/api/auth/saml/callback", { method: "POST", body: form })
    );

    expect(response.status).toBe(400);
    expect(samlResponseMock).not.toHaveBeenCalled();
  });
});
