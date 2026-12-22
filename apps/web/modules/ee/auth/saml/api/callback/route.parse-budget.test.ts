import {
  IDP_VERIFICATION,
  ISSUER,
  PARSED,
  applyIPRateLimitMock,
  b64,
  callback,
  chargeMock,
  decryptionKeyMock,
  jacksonError,
  probeMock,
  samlResponseMock,
} from "./__mocks__/route-setup";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { hashString } from "@/lib/hash-string";
import type { SamlParseProbe } from "@/modules/ee/auth/saml/lib/saml-parse-budget";
import { samlResponseWithoutAssertion } from "@/modules/ee/auth/saml/lib/saml-response-without-assertion";
import { JACKSON_RELAY_STATE_PREFIX, POST } from "./route";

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

  describe("parse budget", () => {
    test("parses within the budget before jackson sees the response", async () => {
      await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "boxyhq_jackson_s" }));

      // With jackson's key, so an encrypted assertion is decrypted and timed before jackson does it (ENG-4051).
      expect(probeMock).toHaveBeenCalledWith(b64(ISSUER), "sp-private-key", IDP_VERIFICATION);
      expect(probeMock.mock.invocationCallOrder[0]).toBeLessThan(
        samlResponseMock.mock.invocationCallOrder[0]
      );
    });

    test.each(["", "s", "BOXYHQ_JACKSON_s"])(
      "reads no key for a response jackson would not decrypt (RelayState %j), so the worker decrypts nothing",
      async (RelayState) => {
        await POST(callback({ SAMLResponse: b64(ISSUER), RelayState }));

        expect(decryptionKeyMock).not.toHaveBeenCalled();
        // No key and no certificates: jackson rejects an IdP-initiated flow before it validates, so the worker is
        // given nothing to spend jackson's decrypt or signature-check time on (an anonymous DoS lever otherwise).
        expect(probeMock).toHaveBeenCalledWith(b64(ISSUER), null, null);
        expect(samlResponseMock).toHaveBeenCalled();
      }
    );

    test("knows jackson's RelayState prefix", () => {
      // jackson decrypts only for responses carrying it, so the worker's decision has to follow the same mark.
      const jacksonUtils = createRequire(import.meta.url)("@boxyhq/saml-jackson/dist/controller/utils") as {
        relayStatePrefix: string;
      };

      expect(JACKSON_RELAY_STATE_PREFIX).toBe(jacksonUtils.relayStatePrefix);
    });

    test("refuses rather than parse without jackson's key, which an encrypted assertion would need", async () => {
      const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
      decryptionKeyMock.mockRejectedValueOnce(new Error("Certificate store not initialized"));

      const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "boxyhq_jackson_s" }));

      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("1");
      expect(probeMock).not.toHaveBeenCalled();
      expect(samlResponseMock).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ error: "Certificate store not initialized", length: b64(ISSUER).length }),
        "SAML decryption key could not be read; refused a SAML response"
      );
    });

    test.each(["time", "memory"] as const)(
      "refuses a response too costly to parse (%s), without jackson",
      async (reason) => {
        const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
        probeMock.mockResolvedValueOnce({ outcome: "too_costly", reason });

        const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

        expect(response.status).toBe(400);
        expect(samlResponseMock).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({ stage: "parse_budget", reason }),
          "Refused a SAML response that was too costly to parse"
        );
      }
    );

    // ENG-6646: once the worker has begun decrypting, the route has no answer of its own. jackson answers the response
    // without its assertion, which is how it answers an assertion that does not decrypt.
    describe("a response refused once its encrypted assertion was opened", () => {
      const OPENED = { RelayState: "boxyhq_jackson_s", SAMLResponse: b64(ISSUER) };
      const opened = (cause: Extract<SamlParseProbe, { outcome: "refused_encrypted" }>["cause"]) =>
        probeMock.mockResolvedValueOnce({
          outcome: "refused_encrypted",
          issuer: "https://idp.example.com",
          cause,
        });
      /** What jackson is asked to judge in its place. */
      const WITHOUT_ASSERTION = {
        RelayState: OPENED.RelayState,
        SAMLResponse: samlResponseWithoutAssertion("https://idp.example.com"),
      };

      test.each([
        ["past the markup budget", { reason: "markup", markup: 13_002, depth: 2, decryptedBytes: 52_400 }],
        ["carrying a DOCTYPE", { reason: "declaration", decryptedBytes: 900 }],
      ] as const)(
        "is answered by jackson when its decrypted assertion is %s, and logged by size",
        async (_name, refusal) => {
          const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
          opened(refusal);
          samlResponseMock.mockRejectedValueOnce(
            jacksonError("Unable to validate state from the origin request.", 403)
          );

          const response = await POST(callback(OPENED));

          // jackson's refusal, as for an assertion that does not decrypt: no session, so before it would decrypt.
          expect(response.status).toBe(403);
          expect(await response.json()).toEqual({
            code: "forbidden",
            message: "The SAML response was not accepted",
            details: {},
          });
          expect(samlResponseMock).toHaveBeenCalledExactlyOnceWith(WITHOUT_ASSERTION);
          // jackson's time on it is charged like any main-thread SAML parse.
          expect(chargeMock).toHaveBeenCalledExactlyOnceWith(expect.any(Number));
          expect(warn).toHaveBeenCalledWith(
            { ...refusal, suppressedSinceLast: 0 },
            "Refused a SAML response whose decrypted assertion is past the bounds"
          );
        }
      );

      test.each(["time", "memory"] as const)(
        "is answered by jackson when it was too costly (%s) once decrypting",
        async (reason) => {
          const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
          opened({ reason });
          samlResponseMock.mockResolvedValueOnce({
            redirect_url: "https://app.example.com/cb?error=access_denied",
            error: "Could not find assertion",
          } as never);

          const response = await POST(callback(OPENED));

          // jackson got as far as validation (a live session), so its validation failure: never "too costly".
          expect(response.status).toBe(400);
          expect(await response.json()).toEqual({
            code: "bad_request",
            message: "The SAML response was not accepted",
            details: {},
          });
          expect(samlResponseMock).toHaveBeenCalledExactlyOnceWith(WITHOUT_ASSERTION);
          expect(warn).toHaveBeenCalledWith(
            expect.objectContaining({ stage: "parse_budget", reason, decrypting: true }),
            "Refused a SAML response that was too costly to parse"
          );
        }
      );

      test("is answered by jackson when the worker died decrypting, and logged as an error", async () => {
        const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
        vi.spyOn(logger, "warn").mockImplementation(() => undefined);
        opened({ reason: "failed" });
        samlResponseMock.mockRejectedValueOnce(jacksonError("SAML connection not found.", 403));

        const response = await POST(callback(OPENED));

        expect(response.status).toBe(403);
        expect(samlResponseMock).toHaveBeenCalledExactlyOnceWith(WITHOUT_ASSERTION);
        expect(error).toHaveBeenCalledWith(
          expect.objectContaining({
            claimed: expect.objectContaining({ issuer: "https://idp.example.com" }),
          }),
          "SAML parse worker failed while decrypting; refused a SAML response"
        );
      });

      test("is refused even were jackson to accept the response without its assertion", async () => {
        const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
        vi.spyOn(logger, "warn").mockImplementation(() => undefined);
        opened({ reason: "time" });
        // The default mock accepts anything.

        const response = await POST(callback(OPENED));

        expect(response.status).toBe(400);
        expect(response.headers.get("location")).toBeNull();
        expect(error).toHaveBeenCalledWith(
          expect.any(Object),
          "jackson accepted a SAML response without an assertion; refused it"
        );
      });
    });

    test("logs cheap-path refusals at most once per window, counting the rest", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      const doctype = () => callback({ SAMLResponse: b64('<!DOCTYPE r SYSTEM "x"><r/>'), RelayState: "s" });

      for (let i = 0; i < 5; i++) expect((await POST(doctype())).status).toBe(400);
      expect(warn).toHaveBeenCalledTimes(1);

      clock += 60_000;
      vi.setSystemTime(clock);
      await POST(doctype());
      expect(warn).toHaveBeenLastCalledWith(
        expect.objectContaining({ reason: "declaration", suppressedSinceLast: 4 }),
        "Refused a SAML response before parsing it"
      );
    });

    // ENG-7054: jackson throws on a response saml20 cannot parse with an error that carries no status, which answered
    // 500. The worker runs that same parse first, so the route refuses it as the sender's fault and jackson never sees it.
    test("refuses a response saml20 cannot read, without jackson, logging it by size only", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      probeMock.mockResolvedValueOnce({ outcome: "unreadable" });
      const SAMLResponse = b64("not-xml");

      const response = await POST(callback({ SAMLResponse, RelayState: "boxyhq_jackson_s" }));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "bad_request" });
      expect(samlResponseMock).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        {
          length: SAMLResponse.length,
          relayState: hashString("boxyhq_jackson_s"),
          claimed: undefined,
          suppressedSinceLast: 0,
        },
        "Refused a SAML response that is not well-formed XML"
      );
    });

    test.each([
      ["the queue is full", "busy" as const],
      ["the parse worker failed", "failed" as const],
    ])("answers 503 with Retry-After when %s, without jackson", async (_name, outcome) => {
      vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      vi.spyOn(logger, "error").mockImplementation(() => undefined);
      probeMock.mockResolvedValueOnce({ outcome });

      const response = await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("1");
      expect(samlResponseMock).not.toHaveBeenCalled();
    });

    test("does not parse what the cheap checks refuse, nor what the rate limit refuses", async () => {
      vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      applyIPRateLimitMock.mockRejectedValueOnce(
        new TooManyRequestsError("Maximum number of requests reached.")
      );

      await POST(callback({ SAMLResponse: "", RelayState: "s" }));
      await POST(callback({ SAMLResponse: b64(ISSUER), RelayState: "s" }));

      expect(probeMock).not.toHaveBeenCalled();
    });
  });
});
