import {
  TEST_AUTH_SECRET,
  type TMutableConstants,
  expectMissingSecretsError,
  mockSymmetricDecrypt,
  mockSymmetricEncrypt,
  mockUser,
  resetJwtMocks,
} from "./__mocks__/jwt-setup";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import {
  createEmailChangeToken,
  createEmailToken,
  createFeedbackRecordsGatewayToken,
  createGatewayServiceToken,
  createInviteToken,
  createToken,
  createTokenForLinkSurvey,
  getEmailFromEmailToken,
  verifyFeedbackRecordsGatewayToken,
  verifyGatewayServiceToken,
  verifyInviteToken,
  verifyToken,
  verifyTokenForLinkSurvey,
} from "./jwt";

const TEST_ENCRYPTION_KEY = "0".repeat(32); // 32-byte key for AES-256-GCM

describe("JWT Functions - Comprehensive Security Tests", () => {
  beforeEach(resetJwtMocks);

  describe("createToken", () => {
    test("should create a valid token with encrypted user ID", () => {
      const token = createToken(mockUser.id);
      expect(token).toBeDefined();
      expect(typeof token).toBe("string");
      expect(mockSymmetricEncrypt).toHaveBeenCalledWith(mockUser.id, TEST_ENCRYPTION_KEY);
    });

    test("should accept custom options", () => {
      const customOptions = { expiresIn: "1h" as const };
      const token = createToken(mockUser.id, customOptions);
      expect(token).toBeDefined();

      // Verify the token contains the expected expiration
      const decoded = jwt.decode(token) as jwt.JwtPayload;
      expect(decoded.exp).toBeDefined();
      expect(decoded.iat).toBeDefined();
      // Should expire in approximately 1 hour (3600 seconds)
      expect(Number(decoded.exp) - Number(decoded.iat)).toBe(3600);
    });

    test("should throw error if no auth secret is set", async () => {
      await expectMissingSecretsError(createToken, [mockUser.id], {
        testAuthSecret: true,
        testEncryptionKey: false,
      });
    });
  });

  describe("feedback records gateway tokens", () => {
    test("creates and verifies a generic gateway token for feedbackRecords", () => {
      const { token, expiresAt } = createGatewayServiceToken(mockUser.id, "feedbackRecords");

      expect(token).toBeDefined();
      expect(new Date(expiresAt).toString()).not.toBe("Invalid Date");
      expect(verifyGatewayServiceToken(token, "feedbackRecords")).toEqual({ userId: mockUser.id });
    });

    test("creates and verifies a feedback records gateway token", () => {
      const { token, expiresAt } = createFeedbackRecordsGatewayToken(mockUser.id);

      expect(token).toBeDefined();
      expect(new Date(expiresAt).toString()).not.toBe("Invalid Date");
      expect(verifyFeedbackRecordsGatewayToken(token)).toEqual({ userId: mockUser.id });
    });

    test("rejects feedback records gateway tokens with the wrong purpose", () => {
      const token = jwt.sign({ purpose: "wrong_purpose" }, TEST_AUTH_SECRET, {
        subject: mockUser.id,
      });

      expect(() => verifyFeedbackRecordsGatewayToken(token)).toThrow(
        "Invalid feedback records gateway token"
      );
    });

    test("rejects expired feedback records gateway tokens", () => {
      const expiredToken = jwt.sign({ purpose: "feedback_records_gateway" }, TEST_AUTH_SECRET, {
        subject: mockUser.id,
        expiresIn: -1,
      });

      expect(() => verifyFeedbackRecordsGatewayToken(expiredToken)).toThrow(jwt.TokenExpiredError);
    });
  });

  describe("createTokenForLinkSurvey", () => {
    test("should create a valid survey link token", () => {
      const surveyId = "test-survey-id";
      const token = createTokenForLinkSurvey(surveyId, mockUser.email);
      expect(token).toBeDefined();
      expect(typeof token).toBe("string");
      expect(mockSymmetricEncrypt).toHaveBeenCalledWith(mockUser.email, TEST_ENCRYPTION_KEY);
    });

    test("should include surveyId in payload", () => {
      const surveyId = "test-survey-id";
      const token = createTokenForLinkSurvey(surveyId, mockUser.email);
      const decoded = jwt.decode(token) as jwt.JwtPayload;
      expect(decoded.surveyId).toBe(surveyId);
    });

    test("should throw error if no auth secret or ENCRYPTION_KEY is set", async () => {
      await expectMissingSecretsError(createTokenForLinkSurvey, ["survey-id", mockUser.email]);
    });
  });

  describe("createEmailToken", () => {
    test("should create a valid email token", () => {
      const token = createEmailToken(mockUser.email);
      expect(token).toBeDefined();
      expect(typeof token).toBe("string");
      expect(mockSymmetricEncrypt).toHaveBeenCalledWith(mockUser.email, TEST_ENCRYPTION_KEY);
    });

    test("should throw error if no auth secret or ENCRYPTION_KEY is set", async () => {
      await expectMissingSecretsError(createEmailToken, [mockUser.email]);
    });
  });

  describe("createEmailChangeToken", () => {
    test("should create a valid email change token with 1 day expiration", async () => {
      const token = await createEmailChangeToken(mockUser.id, mockUser.email);
      expect(token).toBeDefined();
      expect(mockSymmetricEncrypt).toHaveBeenCalledWith(mockUser.id, TEST_ENCRYPTION_KEY);
      expect(mockSymmetricEncrypt).toHaveBeenCalledWith(mockUser.email, TEST_ENCRYPTION_KEY);

      const decoded = jwt.decode(token) as jwt.JwtPayload;
      expect(decoded.exp).toBeDefined();
      expect(decoded.iat).toBeDefined();
      // Should expire in approximately 1 day (86400 seconds)
      expect(Number(decoded.exp) - Number(decoded.iat)).toBe(86400);
    });

    test("should throw error if no auth secret or ENCRYPTION_KEY is set", async () => {
      await expectMissingSecretsError(createEmailChangeToken, [mockUser.id, mockUser.email], {
        isAsync: true,
      });
    });

    test("should refuse to mint a token for a user without a credential account", async () => {
      mockedPrisma(prisma).user.findUnique.mockResolvedValue({ ...mockUser, accounts: [] });

      await expect(createEmailChangeToken(mockUser.id, "new@example.com")).rejects.toThrow(
        "Email change token cannot be bound"
      );
    });
  });

  describe("createInviteToken", () => {
    test("should create a valid invite token", () => {
      const inviteId = "test-invite-id";
      const token = createInviteToken(inviteId, mockUser.email);
      expect(token).toBeDefined();
      expect(typeof token).toBe("string");
      expect(mockSymmetricEncrypt).toHaveBeenCalledWith(inviteId, TEST_ENCRYPTION_KEY);
      expect(mockSymmetricEncrypt).toHaveBeenCalledWith(mockUser.email, TEST_ENCRYPTION_KEY);
    });

    test("should accept custom options", () => {
      const inviteId = "test-invite-id";
      const customOptions = { expiresIn: "24h" };
      const token = createInviteToken(inviteId, mockUser.email, customOptions);
      expect(token).toBeDefined();

      const decoded = jwt.decode(token) as jwt.JwtPayload;
      expect(decoded.exp).toBeDefined();
      expect(decoded.iat).toBeDefined();
      // Should expire in approximately 24 hours (86400 seconds)
      expect(Number(decoded.exp) - Number(decoded.iat)).toBe(86400);
    });

    test("should throw error if no auth secret or ENCRYPTION_KEY is set", async () => {
      await expectMissingSecretsError(createInviteToken, ["invite-id", mockUser.email]);
    });
  });

  describe("getEmailFromEmailToken", () => {
    test("should extract email from valid token", () => {
      const token = createEmailToken(mockUser.email);
      const extractedEmail = getEmailFromEmailToken(token);
      expect(extractedEmail).toBe(mockUser.email);
      expect(mockSymmetricDecrypt).toHaveBeenCalledWith(`encrypted_${mockUser.email}`, TEST_ENCRYPTION_KEY);
    });

    test("should fall back to original email if decryption fails", () => {
      mockSymmetricDecrypt.mockImplementationOnce(() => {
        throw new Error("Decryption failed");
      });

      // Create token manually with unencrypted email for legacy compatibility
      const legacyToken = jwt.sign({ email: mockUser.email }, TEST_AUTH_SECRET);
      const extractedEmail = getEmailFromEmailToken(legacyToken);
      expect(extractedEmail).toBe(mockUser.email);
    });

    test("should throw error if no auth secret or ENCRYPTION_KEY is set", async () => {
      const token = jwt.sign({ email: "test@example.com" }, TEST_AUTH_SECRET);
      await expectMissingSecretsError(getEmailFromEmailToken, [token]);
    });

    test("should reject a link survey token minted for another flow", () => {
      const token = createTokenForLinkSurvey("test-survey-id", mockUser.email);
      expect(() => getEmailFromEmailToken(token)).toThrow("Invalid token");
    });

    test("should reject an expired email-display token", () => {
      const token = jwt.sign(
        { email: `encrypted_${mockUser.email}`, purpose: "email_display" },
        TEST_AUTH_SECRET,
        { expiresIn: "-1s" }
      );
      expect(() => getEmailFromEmailToken(token)).toThrow(jwt.TokenExpiredError);
    });
  });

  describe("token purposes (ENG-2124)", () => {
    test("invite tokens now carry the invite purpose", () => {
      const decoded = jwt.decode(createInviteToken("invite-id", mockUser.email)) as { purpose?: string };
      expect(decoded.purpose).toBe("invite");
    });

    test("an invite token no longer resolves as an email-display token", () => {
      expect(() => getEmailFromEmailToken(createInviteToken("invite-id", mockUser.email))).toThrow(
        "Invalid token"
      );
    });

    test("an invite token issued before the purpose claim (inviteId, no purpose) is refused as a display token", () => {
      const legacyInvite = jwt.sign(
        { inviteId: "encrypted_invite-id", email: `encrypted_${mockUser.email}` },
        TEST_AUTH_SECRET
      );
      expect(() => getEmailFromEmailToken(legacyInvite)).toThrow("Invalid token");
    });

    test("an invite token issued before the purpose claim still verifies as an invite", () => {
      const legacyInvite = jwt.sign(
        { inviteId: "encrypted_invite-id", email: `encrypted_${mockUser.email}` },
        TEST_AUTH_SECRET,
        { expiresIn: "7d" }
      );
      expect(verifyInviteToken(legacyInvite)).toEqual({ inviteId: "invite-id", email: mockUser.email });
    });

    test("a token minted for another flow is refused as an invite", () => {
      const other = jwt.sign(
        { inviteId: "encrypted_invite-id", email: `encrypted_${mockUser.email}`, purpose: "email_display" },
        TEST_AUTH_SECRET
      );
      expect(() => verifyInviteToken(other)).toThrow("Invalid or expired invite token");
    });

    test("an email-change token is refused as a verification token", async () => {
      const token = await createEmailChangeToken(mockUser.id, mockUser.email);
      await expect(verifyToken(token)).rejects.toThrow("Invalid token");
    });

    test("a verification token with no purpose still verifies (issued before the claim)", async () => {
      const token = jwt.sign({ id: `encrypted_${mockUser.id}` }, TEST_AUTH_SECRET);
      await expect(verifyToken(token)).resolves.toMatchObject({
        id: mockUser.id,
        purpose: "email_verification",
      });
    });
  });

  describe("verifyTokenForLinkSurvey", () => {
    test("should verify valid survey link token", () => {
      const surveyId = "test-survey-id";
      const token = createTokenForLinkSurvey(surveyId, mockUser.email);
      const verifiedEmail = verifyTokenForLinkSurvey(token, surveyId);
      expect(verifiedEmail).toBe(mockUser.email);
    });

    describe("a verified email names the Link it was verified on", () => {
      const surveyId = "test-survey-id";
      const newsletter = { id: "newsletter-link-id", isSurveyLink: false };
      const surveyLink = { id: "survey-link-id", isSurveyLink: true };

      test("it holds on the Link it was verified on, and not on another Link of the survey", () => {
        const token = createTokenForLinkSurvey(surveyId, mockUser.email, newsletter.id);
        expect(verifyTokenForLinkSurvey(token, surveyId, newsletter)).toBe(mockUser.email);
        expect(verifyTokenForLinkSurvey(token, surveyId, surveyLink)).toBeNull();
      });

      test("a token made before distributions holds only on the Survey link", () => {
        const token = createTokenForLinkSurvey(surveyId, mockUser.email);
        expect(verifyTokenForLinkSurvey(token, surveyId, surveyLink)).toBe(mockUser.email);
        expect(verifyTokenForLinkSurvey(token, surveyId, newsletter)).toBeNull();
      });
    });

    // Regression: every token in this module is signed with the same auth secret, so a token minted for a
    // different flow must not pass as a verified email. `createEmailToken` is reachable through an
    // unauthenticated server action for any registered address, so accepting it here bypassed the
    // link-survey email gate for arbitrary people.
    test("should reject an email-display token as a link survey verification token", () => {
      const token = createEmailToken(mockUser.email);
      expect(verifyTokenForLinkSurvey(token, "test-survey-id")).toBeNull();
    });

    test("should reject an invite token as a link survey verification token", () => {
      const token = createInviteToken("invite-id", mockUser.email);
      expect(verifyTokenForLinkSurvey(token, "test-survey-id")).toBeNull();
    });

    test("should reject a token with no surveyId claim signed with the plain secret", () => {
      const token = jwt.sign({ email: `encrypted_${mockUser.email}` }, TEST_AUTH_SECRET);
      expect(verifyTokenForLinkSurvey(token, "test-survey-id")).toBeNull();
    });

    test("should reject a link survey token whose purpose is for another flow", () => {
      const token = jwt.sign(
        { email: `encrypted_${mockUser.email}`, surveyId: "test-survey-id", purpose: "email_display" },
        TEST_AUTH_SECRET
      );
      expect(verifyTokenForLinkSurvey(token, "test-survey-id")).toBeNull();
    });

    test("should reject an expired link survey token", () => {
      const surveyId = "test-survey-id";
      const token = jwt.sign(
        { email: `encrypted_${mockUser.email}`, surveyId, purpose: "link_survey_email_verification" },
        TEST_AUTH_SECRET,
        { expiresIn: "-1s" }
      );
      expect(verifyTokenForLinkSurvey(token, surveyId)).toBeNull();
    });

    test("should return null for invalid token", () => {
      const result = verifyTokenForLinkSurvey("invalid-token", "test-survey-id");
      expect(result).toBeNull();
    });

    test("should return null if no auth secret is set", async () => {
      const constants = await import("@/lib/constants");
      const originalSecret = (constants as TMutableConstants).AUTH_SECRET;
      (constants as TMutableConstants).AUTH_SECRET = undefined;

      const result = verifyTokenForLinkSurvey("any-token", "test-survey-id");
      expect(result).toBeNull();

      // Restore
      (constants as TMutableConstants).AUTH_SECRET = originalSecret;
    });

    test("should return null if surveyId doesn't match", () => {
      const surveyId = "test-survey-id";
      const differentSurveyId = "different-survey-id";
      const token = createTokenForLinkSurvey(surveyId, mockUser.email);
      const result = verifyTokenForLinkSurvey(token, differentSurveyId);
      expect(result).toBeNull();
    });

    test("should return null if email is missing from payload", () => {
      const tokenWithoutEmail = jwt.sign({ surveyId: "test-survey-id" }, TEST_AUTH_SECRET);
      const result = verifyTokenForLinkSurvey(tokenWithoutEmail, "test-survey-id");
      expect(result).toBeNull();
    });

    test("should fall back to original email if decryption fails", () => {
      mockSymmetricDecrypt.mockImplementationOnce(() => {
        throw new Error("Decryption failed");
      });

      // Create legacy token with unencrypted email
      const legacyToken = jwt.sign(
        {
          email: mockUser.email,
          surveyId: "test-survey-id",
        },
        TEST_AUTH_SECRET
      );

      const result = verifyTokenForLinkSurvey(legacyToken, "test-survey-id");
      expect(result).toBe(mockUser.email);
    });

    test("should fall back to original email if ENCRYPTION_KEY is not set", async () => {
      const constants = await import("@/lib/constants");
      const originalKey = (constants as TMutableConstants).ENCRYPTION_KEY;
      (constants as TMutableConstants).ENCRYPTION_KEY = undefined;

      // Create a token with unencrypted email (as it would be if ENCRYPTION_KEY was not set during creation)
      const token = jwt.sign(
        {
          email: mockUser.email,
          surveyId: "survey-id",
        },
        TEST_AUTH_SECRET
      );

      const result = verifyTokenForLinkSurvey(token, "survey-id");
      expect(result).toBe(mockUser.email);

      // Restore
      (constants as TMutableConstants).ENCRYPTION_KEY = originalKey;
    });

    test("should verify legacy survey tokens with surveyId-based secret", () => {
      const surveyId = "test-survey-id";

      // Create legacy token with old format (auth secret + surveyId)
      const legacyToken = jwt.sign({ email: `encrypted_${mockUser.email}` }, TEST_AUTH_SECRET + surveyId);

      const result = verifyTokenForLinkSurvey(legacyToken, surveyId);
      expect(result).toBe(mockUser.email);
    });

    test("should reject survey tokens that fail both new and legacy verification", async () => {
      const surveyId = "test-survey-id";
      const invalidToken = jwt.sign({ email: "encrypted_test@example.com" }, "wrong-secret");

      const result = verifyTokenForLinkSurvey(invalidToken, surveyId);
      expect(result).toBeNull();

      // Public-route junk is a warning, never an error (keeps Sentry clean)
      const { logger } = await import("@formbricks/logger");
      expect(logger.warn).toHaveBeenCalledWith(
        { err: { errName: "Error", errStack: expect.any(String) } },
        "Survey link token verification failed"
      );
      expect(logger.error).not.toHaveBeenCalled();
    });

    test("should reject legacy survey tokens for wrong survey", () => {
      const correctSurveyId = "correct-survey-id";
      const wrongSurveyId = "wrong-survey-id";

      // Create legacy token for one survey
      const legacyToken = jwt.sign(
        { email: `encrypted_${mockUser.email}` },
        TEST_AUTH_SECRET + correctSurveyId
      );

      // Try to verify with different survey ID
      const result = verifyTokenForLinkSurvey(legacyToken, wrongSurveyId);
      expect(result).toBeNull();
    });
  });
});
