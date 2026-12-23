import {
  CLAIMS,
  ISSUER,
  PARSED,
  applyIPRateLimitMock,
  b64,
  callback,
  probeMock,
  redirectMock,
  resetRouteMocks,
  samlResponseMock,
} from "./__mocks__/route-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { hashString } from "@/lib/hash-string";
import {
  SAML_RESPONSE_MARKUP_BUDGET,
  SAML_RESPONSE_MAX_ELEMENTS,
  SAML_RESPONSE_MAX_LENGTH,
} from "@/modules/ee/auth/saml/lib/saml-response-bounds";
import { POST } from "./route";

describe("SAML callback route", () => {
  beforeEach(resetRouteMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  test("hands a response within the budget to jackson and redirects", async () => {
    const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "boxyhq_jackson_state" }));

    expect(response.status).toBe(307);
    expect(samlResponseMock).toHaveBeenCalledWith({
      RelayState: "boxyhq_jackson_state",
      SAMLResponse: b64(ISSUER),
    });
    // The shared untrusted identity is skipped by the limiter itself (helpers.test.ts covers that half).
    expect(applyIPRateLimitMock).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "auth:saml-callback" }),
      { skipUntrustedClient: true }
    );
  });

  test("refuses a response over the markup budget before jackson parses it", async () => {
    const flood = `<samlp:Response>${"<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET)}</samlp:Response>`;
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    const response = await POST(callback({ SAMLResponse: b64(flood), RelayState: "s" }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "bad_request" });
    expect(samlResponseMock).not.toHaveBeenCalled();
    // The refusal is logged by size only: no SAMLResponse content may reach the log.
    expect(warn).toHaveBeenCalledWith(
      {
        reason: "markup",
        markup: expect.any(Number),
        depth: expect.any(Number),
        length: b64(flood).length,
        suppressedSinceLast: 0,
      },
      "Refused a SAML response before parsing it"
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(b64(flood).slice(0, 32));
  });

  test.each([
    ["longer than the cap, however little markup it holds", "a".repeat(SAML_RESPONSE_MAX_LENGTH + 1)],
    [
      "nested deeper than the cap",
      b64(Array.from({ length: 4000 }, (_, i) => `<a xmlns:p${i}="u">`).join("")),
    ],
  ])("refuses a response %s before jackson parses it", async (_name, SAMLResponse) => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    const response = await POST(callback({ SAMLResponse, RelayState: "s" }));

    expect(response.status).toBe(400);
    expect(samlResponseMock).not.toHaveBeenCalled();
  });

  test("refuses a response over an element cap before jackson parses it", async () => {
    // saml20's parseIssuer selects every Issuer element one by one through xpath's quadratic node-set add, on every
    // callback and before any other check: this shape holds the thread ~1.9 s unless it is refused here.
    const flood = `<samlp:Response>${"<Issuer>x</Issuer>".repeat(4_000)}</samlp:Response>`;
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    const response = await POST(callback({ SAMLResponse: b64(flood), RelayState: "s" }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "bad_request",
      message: "SAMLResponse carries more elements than a SAML response does",
    });
    expect(samlResponseMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      {
        reason: "elements",
        localName: "Issuer",
        count: SAML_RESPONSE_MAX_ELEMENTS.Issuer + 1,
        length: b64(flood).length,
        suppressedSinceLast: 0,
      },
      "Refused a SAML response before parsing it"
    );
  });

  test("refuses a response with more Signature elements than the cap before parsing it, by count only", async () => {
    const xml = ISSUER.replace(
      "</samlp:Response>",
      "<ds:Signature/>".repeat(SAML_RESPONSE_MAX_ELEMENTS.Signature + 1) + "</samlp:Response>"
    );
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    const response = await POST(callback({ SAMLResponse: b64(xml), RelayState: "boxyhq_jackson_state" }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "bad_request",
      message: "SAMLResponse carries more elements than a SAML response does",
    });
    expect(probeMock).not.toHaveBeenCalled();
    expect(samlResponseMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      {
        reason: "elements",
        localName: "Signature",
        count: SAML_RESPONSE_MAX_ELEMENTS.Signature + 1,
        length: b64(xml).length,
        suppressedSinceLast: 0,
      },
      "Refused a SAML response before parsing it"
    );
  });

  test("refuses a response with a DOCTYPE before jackson parses it, naming the reason", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    const response = await POST(
      callback({ SAMLResponse: b64('<!DOCTYPE r SYSTEM "x">' + ISSUER), RelayState: "s" })
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message: expect.stringContaining("DOCTYPE") });
    expect(samlResponseMock).not.toHaveBeenCalled();
  });

  test("answers 400 to a body that is not a form", async () => {
    const response = await POST(
      new Request("http://localhost/api/auth/saml/callback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ SAMLResponse: b64(ISSUER) }),
      })
    );

    expect(response.status).toBe(400);
    expect(samlResponseMock).not.toHaveBeenCalled();
  });

  test.each([403, 400, 401, 404])(
    "answers a response jackson refuses with %i with that status, logging the reason and identifiers",
    async (statusCode) => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      samlResponseMock.mockRejectedValueOnce(
        Object.assign(new Error("Something wrong happened."), {
          statusCode,
          internalError: "Issuer not found.",
        })
      );

      const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

      expect(response.status).toBe(statusCode);
      expect(await response.json()).toMatchObject({ message: "The SAML response was not accepted" });
      expect(warn).toHaveBeenCalledWith(
        {
          stage: "jackson",
          status: statusCode,
          errName: "Error",
          errStack: expect.any(String),
          reason: "Issuer not found.",
          length: b64(ISSUER).length,
          relayState: hashString("s"),
          claimed: { issuer: CLAIMS.issuer, responseId: CLAIMS.id, inResponseTo: CLAIMS.inResponseTo },
        },
        "jackson refused a SAML response"
      );
    }
  );

  test("omits jackson's error message when a refusal carries no separate reason", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    samlResponseMock.mockRejectedValueOnce(
      Object.assign(new Error("Redirect URL is not allowed."), { statusCode: 403 })
    );

    const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

    expect(response.status).toBe(403);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Redirect URL is not allowed.");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ status: 403, errName: "Error", reason: undefined }),
      "jackson refused a SAML response"
    );
  });

  test("caps and strips what it logs from jackson and from the response's claims", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    probeMock.mockResolvedValueOnce({
      ...PARSED,
      claims: { issuer: "https://idp.example.com\n\u202eforged", id: "x".repeat(500) },
    });
    samlResponseMock.mockRejectedValueOnce(
      Object.assign(new Error("refused"), { statusCode: 403, internalError: "e".repeat(1000) })
    );

    await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

    const [fields] = warn.mock.calls[0] as [{ reason: string; claimed: Record<string, string> }];
    expect(fields).not.toHaveProperty("message");
    expect(fields.reason.length).toBeLessThanOrEqual(203);
    expect(fields.claimed.responseId.length).toBeLessThanOrEqual(131);
    expect(fields.claimed.issuer).toBe("https://idp.example.com??forged");
  });

  test("never logs the response or the raw RelayState", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    samlResponseMock.mockRejectedValueOnce(Object.assign(new Error("no"), { statusCode: 403 }));

    await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "relay-state-secret" }));

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(b64(ISSUER).slice(0, 24));
    expect(logged).not.toContain("relay-state-secret");
  });

  test("logs a response that fails validation and does not follow jackson's error redirect", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    samlResponseMock.mockResolvedValueOnce({
      redirect_url:
        "https://app.example.com/callback?error=access_denied&error_description=Invalid%20signature",
      error: "access_denied - private assertion text",
    } as never);

    const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

    expect(response.status).toBe(400);
    expect(redirectMock).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private assertion text");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "validation",
        error: { errType: "string" },
        claimed: expect.objectContaining({ issuer: CLAIMS.issuer }),
      }),
      "SAML response failed validation"
    );
  });
});
