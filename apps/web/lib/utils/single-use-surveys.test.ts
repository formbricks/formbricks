import "./__mocks__/single-use-surveys-setup";
import * as cuid2 from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as crypto from "@/lib/crypto";
import { env } from "@/lib/env";
import {
  generateSurveySingleUseLinkParams,
  generateSurveySingleUseLinkParamsList,
  generateSurveySingleUseSignature,
  validateSurveySingleUseLinkParams,
  validateSurveySingleUseSignature,
} from "./single-use-surveys";

describe("Single Use Surveys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("minting", () => {
    // `generateSurveySingleUseId` is module-private since ENG-2758 -- it mints an id with no survey
    // binding, which is the shape the vulnerability had. Its behaviour is covered here through the
    // public entry point that always signs.
    beforeEach(() => {
      vi.mocked(env).ENCRYPTION_KEY = "test-encryption-key";
    });

    test("returns a plain cuid as the suId when encryption is disabled", () => {
      vi.spyOn(cuid2, "createId").mockReturnValueOnce("test-cuid");

      expect(generateSurveySingleUseLinkParams("survey-1", false).suId).toBe("test-cuid");
      expect(crypto.symmetricEncrypt).not.toHaveBeenCalled();
    });

    test("returns an encrypted cuid as the suId when encryption is enabled", () => {
      vi.spyOn(cuid2, "createId").mockReturnValueOnce("test-cuid");
      vi.mocked(crypto.symmetricEncrypt).mockReturnValueOnce("encrypted-test-cuid");

      expect(generateSurveySingleUseLinkParams("survey-1", true).suId).toBe("encrypted-test-cuid");
      expect(crypto.symmetricEncrypt).toHaveBeenCalledWith("test-cuid", env.ENCRYPTION_KEY);
    });

    test("prefers a supplied custom id over a generated one, in plaintext mode", () => {
      expect(generateSurveySingleUseLinkParams("survey-1", false, "CUSTOM-ID").suId).toBe("CUSTOM-ID");
    });

    test.each([true, false])("throws when the encryption key is missing (isEncrypted=%s)", (isEncrypted) => {
      vi.mocked(env).ENCRYPTION_KEY = "";
      vi.spyOn(cuid2, "createId").mockReturnValueOnce("test-cuid");

      expect(() => generateSurveySingleUseLinkParams("survey-1", isEncrypted)).toThrow(
        "ENCRYPTION_KEY is not set"
      );

      vi.mocked(env).ENCRYPTION_KEY = "test-encryption-key";
    });

    test("signs every link in a bulk batch", () => {
      const batch = generateSurveySingleUseLinkParamsList(3, "survey-1", false);

      expect(batch).toHaveLength(3);
      expect(batch.every((params) => /^[0-9a-f]{64}$/.test(params.suToken))).toBe(true);
    });

    test("returns an empty batch when count is zero", () => {
      expect(generateSurveySingleUseLinkParamsList(0, "survey-1", false)).toEqual([]);
    });
  });

  describe("signed single-use links", () => {
    beforeEach(() => {
      vi.mocked(env).ENCRYPTION_KEY = "test-encryption-key";
    });

    test("generates and validates signed custom single-use IDs", () => {
      const params = generateSurveySingleUseLinkParams("survey-1", false, "CUSTOM-ID");

      expect(params.suId).toBe("CUSTOM-ID");
      expect(params.suToken).toBeDefined();
      expect(validateSurveySingleUseSignature("survey-1", params.suId, params.suToken)).toBe(true);
      expect(
        validateSurveySingleUseLinkParams({
          surveyId: "survey-1",
          suId: params.suId,
          suToken: params.suToken,
          isEncrypted: false,
          decrypt: vi.fn(),
        })
      ).toEqual({ ok: true, singleUseId: "CUSTOM-ID" });
    });

    test("rejects tampered signed custom single-use IDs", () => {
      const params = generateSurveySingleUseLinkParams("survey-1", false, "CUSTOM-ID");

      expect(validateSurveySingleUseSignature("survey-2", params.suId, params.suToken)).toBe(false);
      expect(validateSurveySingleUseSignature("survey-1", "OTHER-ID", params.suToken)).toBe(false);
      expect(validateSurveySingleUseSignature("survey-1", params.suId, "invalid-token")).toBe(false);
      expect(validateSurveySingleUseSignature("survey-1", params.suId)).toBe(false);
    });
  });

  describe("validateSurveySingleUseLinkParams", () => {
    test("rejects an encrypted single-use ID that carries no binding token", () => {
      // Inverted for ENG-2758. This test used to assert that an unsigned encrypted suId returned its
      // decrypted CUID -- which was the vulnerability itself, since nothing tied the ciphertext to
      // any survey.
      const decrypt = vi.fn().mockReturnValue("decrypted-cuid");

      const result = validateSurveySingleUseLinkParams({
        surveyId: "survey-1",
        suId: "encrypted-cuid",
        isEncrypted: true,
        decrypt,
      });

      expect(result).toEqual({ ok: false, reason: "missing_signature" });
      expect(decrypt).not.toHaveBeenCalled();
    });

    test("returns the decrypted CUID for a correctly signed encrypted single-use ID", () => {
      const decrypt = vi.fn().mockReturnValue("decrypted-cuid");
      vi.mocked(cuid2.isCuid).mockReturnValueOnce(true);

      const result = validateSurveySingleUseLinkParams({
        surveyId: "survey-1",
        suId: "encrypted-cuid",
        suToken: generateSurveySingleUseSignature("survey-1", "encrypted-cuid"),
        isEncrypted: true,
        decrypt,
      });

      expect(result).toEqual({ ok: true, singleUseId: "decrypted-cuid" });
      expect(decrypt).toHaveBeenCalledWith("encrypted-cuid");
      expect(cuid2.isCuid).toHaveBeenCalledWith("decrypted-cuid");
    });

    test("rejects encrypted single-use IDs that decrypt to invalid CUIDs", () => {
      const decrypt = vi.fn().mockReturnValue("invalid-id");
      vi.mocked(cuid2.isCuid).mockReturnValueOnce(false);

      const result = validateSurveySingleUseLinkParams({
        surveyId: "survey-1",
        suId: "encrypted-cuid",
        // Signed, so validation reaches the shape check instead of short-circuiting at the token.
        suToken: generateSurveySingleUseSignature("survey-1", "encrypted-cuid"),
        isEncrypted: true,
        decrypt,
      });

      expect(result).toEqual({ ok: false, reason: "not_a_cuid" });
      expect(decrypt).toHaveBeenCalledWith("encrypted-cuid");
      expect(cuid2.isCuid).toHaveBeenCalledWith("invalid-id");
    });

    test("rejects encrypted single-use IDs when decryption fails", () => {
      const decrypt = vi.fn(() => {
        throw new Error("Invalid encrypted payload");
      });

      const result = validateSurveySingleUseLinkParams({
        surveyId: "survey-1",
        suId: "malformed-encrypted-cuid",
        suToken: generateSurveySingleUseSignature("survey-1", "malformed-encrypted-cuid"),
        isEncrypted: true,
        decrypt,
      });

      expect(result).toEqual({ ok: false, reason: "decryption_failed" });
      expect(decrypt).toHaveBeenCalledWith("malformed-encrypted-cuid");
      expect(cuid2.isCuid).not.toHaveBeenCalled();
    });
  });
});
