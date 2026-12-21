import jwt from "jsonwebtoken";
import { createHmac } from "node:crypto";
import { type MockInstance, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import * as crypto from "@/lib/crypto";
import {
  InvalidEmailChangeTokenError,
  createEmailChangeToken,
  createEmailToken,
  createFeedbackRecordsGatewayToken,
  createGatewayServiceToken,
  createInviteToken,
  createToken,
  createTokenForLinkSurvey,
  getEmailFromEmailToken,
  verifyEmailChangeToken,
  verifyFeedbackRecordsGatewayToken,
  verifyGatewayServiceToken,
  verifyInviteToken,
  verifyToken,
  verifyTokenForLinkSurvey,
} from "./jwt";

const TEST_ENCRYPTION_KEY = "0".repeat(32); // 32-byte key for AES-256-GCM
const TEST_AUTH_SECRET = "test-auth-secret";
const DIFFERENT_SECRET = "different-secret";

// Error message constants
const AUTH_SECRET_ERROR = "No auth secret set (BETTER_AUTH_SECRET or NEXTAUTH_SECRET)";
const ENCRYPTION_KEY_ERROR = "ENCRYPTION_KEY is not set";

/** The mocked constants module, whose secrets these tests unset and restore. */
type TMutableConstants = { AUTH_SECRET?: string; ENCRYPTION_KEY?: string };

// Helper function to test error cases for missing secrets/keys
const expectMissingSecretsError = async <TArgs extends unknown[]>(
  testFn: (...args: TArgs) => unknown,
  args: TArgs,
  options: {
    testAuthSecret?: boolean;
    testEncryptionKey?: boolean;
    isAsync?: boolean;
  } = {}
) => {
  const { testAuthSecret = true, testEncryptionKey = true, isAsync = false } = options;

  if (testAuthSecret) {
    const constants = await import("@/lib/constants");
    const originalSecret = (constants as TMutableConstants).AUTH_SECRET;
    (constants as TMutableConstants).AUTH_SECRET = undefined;

    if (isAsync) {
      await expect(testFn(...args)).rejects.toThrow(AUTH_SECRET_ERROR);
    } else {
      expect(() => testFn(...args)).toThrow(AUTH_SECRET_ERROR);
    }

    // Restore
    (constants as TMutableConstants).AUTH_SECRET = originalSecret;
  }

  if (testEncryptionKey) {
    const constants = await import("@/lib/constants");
    const originalKey = (constants as TMutableConstants).ENCRYPTION_KEY;
    (constants as TMutableConstants).ENCRYPTION_KEY = undefined;

    if (isAsync) {
      await expect(testFn(...args)).rejects.toThrow(ENCRYPTION_KEY_ERROR);
    } else {
      expect(() => testFn(...args)).toThrow(ENCRYPTION_KEY_ERROR);
    }

    // Restore
    (constants as TMutableConstants).ENCRYPTION_KEY = originalKey;
  }
};

// Mock constants. `AUTH_SECRET` is the resolved BETTER_AUTH_SECRET/NEXTAUTH_SECRET value
// (lib/constants.ts) — jwt.ts reads it at call time, which is what lets the helper below drop it.
vi.mock("@/lib/constants", () => ({
  AUTH_SECRET: "test-auth-secret",
  ENCRYPTION_KEY: "0".repeat(32),
}));

// Mock prisma
vi.mock("@formbricks/database", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
}));

// `updatedAt` on the user's `credential` account, which Prisma bumps on every password write.
// Email-change tokens are bound to it, so moving it in the prisma mock is how these tests simulate a
// password reset or change.
const CREDENTIAL_UPDATED_AT = new Date("2026-01-01T00:00:00.000Z");
const CREDENTIAL_UPDATED_AT_AFTER_RESET = new Date("2026-01-02T09:30:00.000Z");

// Mock logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

describe("JWT Functions - Comprehensive Security Tests", () => {
  const mockUser = {
    id: "test-user-id",
    email: "test@example.com",
    accounts: [{ updatedAt: CREDENTIAL_UPDATED_AT }],
  };

  let mockSymmetricEncrypt: MockInstance<typeof crypto.symmetricEncrypt>;
  let mockSymmetricDecrypt: MockInstance<typeof crypto.symmetricDecrypt>;

  beforeEach(() => {
    vi.clearAllMocks();

    // Setup default crypto mocks
    mockSymmetricEncrypt = vi
      .spyOn(crypto, "symmetricEncrypt")
      .mockImplementation((text: string) => `encrypted_${text}`);

    mockSymmetricDecrypt = vi
      .spyOn(crypto, "symmetricDecrypt")
      .mockImplementation((encryptedText: string) => encryptedText.replace("encrypted_", ""));

    vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue(mockUser);
  });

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
      vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...mockUser, accounts: [] } as unknown as Awaited<
        ReturnType<typeof prisma.user.findUnique>
      >);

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

    test("should verify legacy survey tokens with surveyId-based secret", async () => {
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
        expect.objectContaining({ err: expect.any(Error) }),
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

  describe("verifyToken", () => {
    test("should verify valid token", async () => {
      const token = createToken(mockUser.id);
      const verified = await verifyToken(token);
      expect(verified).toEqual({
        id: mockUser.id, // Returns the decrypted user ID
        email: mockUser.email,
        purpose: "email_verification",
      });
    });

    /**
     * ENG-7310: an SSO recovery link is good for the one recovery it was mailed for. The state rides in
     * the signed payload, so the unsigned `callbackUrl` beside it cannot point the link at another.
     */
    test("carries the SSO recovery state it was minted for", async () => {
      const token = createToken(mockUser.id, { purpose: "sso_recovery", ssoRecoveryStateId: "state-abc" });

      await expect(verifyToken(token)).resolves.toEqual({
        id: mockUser.id,
        email: mockUser.email,
        purpose: "sso_recovery",
        ssoRecoveryStateId: "state-abc",
      });
    });

    test.each([
      ["a number", 42],
      ["an empty string", ""],
    ])("ignores a recovery state claim that is %s", async (_label, recoveryState) => {
      // A genuinely minted payload, re-signed with the malformed claim added.
      const { iat: _iat, ...minted } = jwt.decode(createToken(mockUser.id, { purpose: "sso_recovery" })) as {
        iat: number;
      };
      const token = jwt.sign({ ...minted, ssoRecoveryStateId: recoveryState }, TEST_AUTH_SECRET);

      expect(await verifyToken(token)).not.toHaveProperty("ssoRecoveryStateId");
    });

    test("reports no recovery state when the token carries none", async () => {
      const verified = await verifyToken(createToken(mockUser.id, { purpose: "sso_recovery" }));

      expect(verified).not.toHaveProperty("ssoRecoveryStateId");
    });

    test("should throw error if user not found", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
      const token = createToken(mockUser.id);
      await expect(verifyToken(token)).rejects.toThrow("User not found");
    });

    test("should throw error if no auth secret is set", async () => {
      await expectMissingSecretsError(verifyToken, ["any-token"], {
        testAuthSecret: true,
        testEncryptionKey: false,
        isAsync: true,
      });
    });

    test("should throw error for invalid token signature", async () => {
      const invalidToken = jwt.sign({ id: "test-id" }, DIFFERENT_SECRET);
      await expect(verifyToken(invalidToken)).rejects.toThrow("Invalid token");
    });

    test("should throw error if token payload is missing id", async () => {
      const tokenWithoutId = jwt.sign({ email: mockUser.email }, TEST_AUTH_SECRET);
      await expect(verifyToken(tokenWithoutId)).rejects.toThrow("Invalid token");
    });

    test("should return raw id from payload", async () => {
      // Create token with unencrypted id
      const token = jwt.sign({ id: mockUser.id }, TEST_AUTH_SECRET);
      const verified = await verifyToken(token);
      expect(verified).toEqual({
        id: mockUser.id, // Returns the raw ID from payload
        email: mockUser.email,
        purpose: "email_verification",
      });
    });

    test("should verify legacy tokens with email-based secret", async () => {
      // Create legacy token with old format (auth secret + userEmail)
      const legacyToken = jwt.sign({ id: `encrypted_${mockUser.id}` }, TEST_AUTH_SECRET + mockUser.email);

      const verified = await verifyToken(legacyToken);
      expect(verified).toEqual({
        id: mockUser.id, // Returns the decrypted user ID
        email: mockUser.email,
        purpose: "email_verification",
      });
    });

    test("should prioritize new tokens over legacy tokens", async () => {
      // Create both new and legacy tokens for the same user
      const newToken = createToken(mockUser.id);
      const legacyToken = jwt.sign({ id: `encrypted_${mockUser.id}` }, TEST_AUTH_SECRET + mockUser.email);

      // New token should verify without triggering legacy path
      const verifiedNew = await verifyToken(newToken);
      expect(verifiedNew.id).toBe(mockUser.id); // Returns decrypted user ID

      // Legacy token should trigger legacy path
      const verifiedLegacy = await verifyToken(legacyToken);
      expect(verifiedLegacy.id).toBe(mockUser.id); // Returns decrypted user ID
    });

    test("should reject tokens that fail both new and legacy verification", async () => {
      const invalidToken = jwt.sign({ id: "encrypted_test-id" }, "wrong-secret");
      await expect(verifyToken(invalidToken)).rejects.toThrow("Invalid token");

      // Verify both methods were attempted
      const { logger } = await import("@formbricks/logger");
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        "Token verification failed with new method"
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        "Token verification failed with legacy method"
      );
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe("verifyInviteToken", () => {
    test("should verify valid invite token", () => {
      const inviteId = "test-invite-id";
      const token = createInviteToken(inviteId, mockUser.email);
      const verified = verifyInviteToken(token);
      expect(verified).toEqual({
        inviteId,
        email: mockUser.email,
      });
    });

    test("should throw error for invalid token", () => {
      expect(() => verifyInviteToken("invalid-token")).toThrow("Invalid or expired invite token");
    });

    test("should throw error if no auth secret or ENCRYPTION_KEY is set", async () => {
      await expectMissingSecretsError(verifyInviteToken, ["any-token"]);
    });

    test("should throw error if inviteId is missing", () => {
      const tokenWithoutInviteId = jwt.sign({ email: mockUser.email }, TEST_AUTH_SECRET);
      expect(() => verifyInviteToken(tokenWithoutInviteId)).toThrow("Invalid or expired invite token");
    });

    test("should throw error if email is missing", () => {
      const tokenWithoutEmail = jwt.sign({ inviteId: "test-invite-id" }, TEST_AUTH_SECRET);
      expect(() => verifyInviteToken(tokenWithoutEmail)).toThrow("Invalid or expired invite token");
    });

    test("should fall back to original values if decryption fails", () => {
      mockSymmetricDecrypt.mockImplementation(() => {
        throw new Error("Decryption failed");
      });

      const inviteId = "test-invite-id";
      const legacyToken = jwt.sign(
        {
          inviteId,
          email: mockUser.email,
        },
        TEST_AUTH_SECRET
      );

      const verified = verifyInviteToken(legacyToken);
      expect(verified).toEqual({
        inviteId,
        email: mockUser.email,
      });
    });

    test("should throw error for token with wrong signature", () => {
      const invalidToken = jwt.sign(
        {
          inviteId: "test-invite-id",
          email: mockUser.email,
        },
        DIFFERENT_SECRET
      );

      expect(() => verifyInviteToken(invalidToken)).toThrow("Invalid or expired invite token");
    });
  });

  describe("verifyEmailChangeToken", () => {
    test("should verify and decrypt valid email change token", async () => {
      const userId = mockUser.id;
      const email = "new@example.com";
      const token = await createEmailChangeToken(userId, email);
      const result = await verifyEmailChangeToken(token);
      expect(result).toEqual({ id: userId, email });
    });

    test("should throw error if no auth secret or ENCRYPTION_KEY is set", async () => {
      await expectMissingSecretsError(verifyEmailChangeToken, ["any-token"], { isAsync: true });
    });

    test("should throw error if token is invalid or missing fields", async () => {
      const token = jwt.sign({ foo: "bar" }, TEST_AUTH_SECRET);
      await expect(verifyEmailChangeToken(token)).rejects.toThrow(
        "Token is invalid or missing required fields"
      );
      // The route answers this type with 422; anything else is a fault and a 500.
      await expect(verifyEmailChangeToken(token)).rejects.toBeInstanceOf(InvalidEmailChangeTokenError);
    });

    test("calls a token whose payload segment isn't JSON invalid, not a fault", async () => {
      // jsonwebtoken lets this one through as a bare SyntaxError, and no secret is needed to send it.
      const token = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.bm90anNvbg.x";
      await expect(verifyEmailChangeToken(token)).rejects.toBeInstanceOf(InvalidEmailChangeTokenError);
    });

    test("leaves jsonwebtoken's own errors as they are, so the route can tell them apart", async () => {
      await expect(verifyEmailChangeToken("not-a-jwt")).rejects.toBeInstanceOf(jwt.JsonWebTokenError);
    });

    test("should throw error if id is missing", async () => {
      const token = jwt.sign({ email: "test@example.com" }, TEST_AUTH_SECRET);
      await expect(verifyEmailChangeToken(token)).rejects.toThrow(
        "Token is invalid or missing required fields"
      );
    });

    test("should throw error if email is missing", async () => {
      const token = jwt.sign({ id: "test-id" }, TEST_AUTH_SECRET);
      await expect(verifyEmailChangeToken(token)).rejects.toThrow(
        "Token is invalid or missing required fields"
      );
    });

    test("should throw error for token with wrong signature", async () => {
      const invalidToken = jwt.sign(
        {
          id: "test-id",
          email: "test@example.com",
        },
        DIFFERENT_SECRET
      );

      await expect(verifyEmailChangeToken(invalidToken)).rejects.toThrow("invalid signature");
    });

    // ENG-2106: the link is consumable without a session, so the token must die with the credential
    // state it was minted against — otherwise a password recovery revokes every session but leaves a
    // token that can still move the login address (and the password-reset destination) to an attacker.
    describe("credential-state binding", () => {
      test("should reject a token minted before the password was reset", async () => {
        const token = await createEmailChangeToken(mockUser.id, "attacker@evil.com");

        // Prisma bumps the credential row's updatedAt on the password write. Note this holds even if the
        // reset set the *same* password, which binding to the hash itself would have missed.
        vi.mocked(prisma.user.findUnique).mockResolvedValue({
          ...mockUser,
          accounts: [{ updatedAt: CREDENTIAL_UPDATED_AT_AFTER_RESET }],
        } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>);

        await expect(verifyEmailChangeToken(token)).rejects.toThrow("Email change token is no longer valid");
        await expect(verifyEmailChangeToken(token)).rejects.toBeInstanceOf(InvalidEmailChangeTokenError);
      });

      test("should reject a token replayed after the email already changed", async () => {
        const token = await createEmailChangeToken(mockUser.id, "new@example.com");

        // First use succeeds and moves the login address...
        await expect(verifyEmailChangeToken(token)).resolves.toEqual({
          id: mockUser.id,
          email: "new@example.com",
        });

        // ...which is exactly what makes the same link inert on a second click.
        vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue({
          ...mockUser,
          email: "new@example.com",
        });

        await expect(verifyEmailChangeToken(token)).rejects.toThrow("Email change token is no longer valid");
      });

      test("should reject a token once the credential account is gone", async () => {
        const token = await createEmailChangeToken(mockUser.id, "new@example.com");

        vi.mocked(prisma.user.findUnique).mockResolvedValue({
          ...mockUser,
          accounts: [],
        } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>);

        await expect(verifyEmailChangeToken(token)).rejects.toThrow("Email change token cannot be bound");
        await expect(verifyEmailChangeToken(token)).rejects.toBeInstanceOf(InvalidEmailChangeTokenError);
      });

      // The row this binds to must be the one Better Auth bumps on a password write — the full
      // `(provider, providerAccountId)` unique tuple. Matching on `provider` alone would take an arbitrary
      // `credential` row for a user that somehow had two, binding to a timestamp a reset never moves.
      test("should scope the credential lookup to this user's own credential row", async () => {
        await createEmailChangeToken(mockUser.id, "new@example.com");

        expect(prisma.user.findUnique).toHaveBeenCalledWith(
          expect.objectContaining({
            select: expect.objectContaining({
              accounts: expect.objectContaining({
                where: { provider: "credential", providerAccountId: mockUser.id },
              }),
            }),
          })
        );
      });

      test("should reject an unbound token in the pre-fix shape", async () => {
        const unboundToken = jwt.sign(
          { id: `encrypted_${mockUser.id}`, email: "encrypted_attacker@evil.com" },
          TEST_AUTH_SECRET,
          { expiresIn: "1d" }
        );

        await expect(verifyEmailChangeToken(unboundToken)).rejects.toThrow(
          "Token is invalid or missing required fields"
        );
      });

      test("should reject a token whose fingerprint does not match", async () => {
        const forgedToken = jwt.sign(
          {
            id: `encrypted_${mockUser.id}`,
            email: "encrypted_attacker@evil.com",
            purpose: "email_change",
            fingerprint: "ab".repeat(32),
          },
          TEST_AUTH_SECRET,
          { expiresIn: "1d" }
        );

        await expect(verifyEmailChangeToken(forgedToken)).rejects.toThrow(
          "Email change token is no longer valid"
        );
      });

      test("should reject a token issued for a different flow", async () => {
        const wrongPurposeToken = jwt.sign(
          {
            id: `encrypted_${mockUser.id}`,
            email: "encrypted_attacker@evil.com",
            purpose: "email_verification",
            fingerprint: "ab".repeat(32),
          },
          TEST_AUTH_SECRET,
          { expiresIn: "1d" }
        );

        await expect(verifyEmailChangeToken(wrongPurposeToken)).rejects.toThrow(
          "Token is invalid or missing required fields"
        );
      });
    });
  });

  // SECURITY SCENARIO TESTS
  describe("Security Scenarios", () => {
    describe("Algorithm Confusion Attack Prevention", () => {
      test("should reject 'none' algorithm tokens in verifyToken", async () => {
        // Create malicious token with "none" algorithm
        const maliciousToken =
          Buffer.from(
            JSON.stringify({
              alg: "none",
              typ: "JWT",
            })
          ).toString("base64url") +
          "." +
          Buffer.from(
            JSON.stringify({
              id: "encrypted_malicious-id",
            })
          ).toString("base64url") +
          ".";

        await expect(verifyToken(maliciousToken)).rejects.toThrow("Invalid token");
      });

      test("should reject 'none' algorithm tokens in verifyTokenForLinkSurvey", () => {
        const maliciousToken =
          Buffer.from(
            JSON.stringify({
              alg: "none",
              typ: "JWT",
            })
          ).toString("base64url") +
          "." +
          Buffer.from(
            JSON.stringify({
              email: "encrypted_attacker@evil.com",
              surveyId: "test-survey-id",
            })
          ).toString("base64url") +
          ".";

        const result = verifyTokenForLinkSurvey(maliciousToken, "test-survey-id");
        expect(result).toBeNull();
      });

      test("should reject 'none' algorithm tokens in verifyInviteToken", () => {
        const maliciousToken =
          Buffer.from(
            JSON.stringify({
              alg: "none",
              typ: "JWT",
            })
          ).toString("base64url") +
          "." +
          Buffer.from(
            JSON.stringify({
              inviteId: "encrypted_malicious-invite",
              email: "encrypted_attacker@evil.com",
            })
          ).toString("base64url") +
          ".";

        expect(() => verifyInviteToken(maliciousToken)).toThrow("Invalid or expired invite token");
      });

      test("should reject 'none' algorithm tokens in verifyEmailChangeToken", async () => {
        const maliciousToken =
          Buffer.from(
            JSON.stringify({
              alg: "none",
              typ: "JWT",
            })
          ).toString("base64url") +
          "." +
          Buffer.from(
            JSON.stringify({
              id: "encrypted_malicious-id",
              email: "encrypted_attacker@evil.com",
            })
          ).toString("base64url") +
          ".";

        await expect(verifyEmailChangeToken(maliciousToken)).rejects.toThrow("jwt signature is required");
      });

      test("should reject RS256 algorithm tokens (HS256/RS256 confusion)", async () => {
        // Create malicious token with RS256 algorithm header but HS256 signature
        const maliciousHeader = Buffer.from(
          JSON.stringify({
            alg: "RS256",
            typ: "JWT",
          })
        ).toString("base64url");

        const maliciousPayload = Buffer.from(
          JSON.stringify({
            id: "encrypted_malicious-id",
          })
        ).toString("base64url");

        // Create signature using HMAC (as if it were HS256)
        const signature = createHmac("sha256", TEST_AUTH_SECRET)
          .update(`${maliciousHeader}.${maliciousPayload}`)
          .digest("base64url");

        const maliciousToken = `${maliciousHeader}.${maliciousPayload}.${signature}`;

        await expect(verifyToken(maliciousToken)).rejects.toThrow("Invalid token");
      });

      test("should only accept HS256 algorithm", async () => {
        // Test that other valid algorithms are rejected
        const otherAlgorithms = ["HS384", "HS512", "RS256", "RS384", "RS512", "ES256", "ES384", "ES512"];

        for (const alg of otherAlgorithms) {
          const maliciousHeader = Buffer.from(
            JSON.stringify({
              alg,
              typ: "JWT",
            })
          ).toString("base64url");

          const maliciousPayload = Buffer.from(
            JSON.stringify({
              id: "encrypted_test-id",
            })
          ).toString("base64url");

          const maliciousToken = `${maliciousHeader}.${maliciousPayload}.fake-signature`;

          await expect(verifyToken(maliciousToken)).rejects.toThrow("Invalid token");
        }
      });
    });

    describe("Token Tampering", () => {
      test("should reject tokens with modified payload", async () => {
        const token = createToken(mockUser.id);
        const [header, payload, signature] = token.split(".");

        // Modify the payload
        const decodedPayload = JSON.parse(Buffer.from(payload, "base64url").toString());
        decodedPayload.id = "malicious-id";
        const tamperedPayload = Buffer.from(JSON.stringify(decodedPayload)).toString("base64url");
        const tamperedToken = `${header}.${tamperedPayload}.${signature}`;

        await expect(verifyToken(tamperedToken)).rejects.toThrow("Invalid token");
      });

      test("should reject tokens with modified signature", async () => {
        const token = createToken(mockUser.id);
        const [header, payload] = token.split(".");
        const tamperedToken = `${header}.${payload}.tamperedsignature`;

        await expect(verifyToken(tamperedToken)).rejects.toThrow("Invalid token");
      });

      test("should reject malformed tokens", async () => {
        const malformedTokens = [
          "not.a.jwt",
          "only.two.parts",
          "too.many.parts.here.invalid",
          "",
          "invalid-base64",
        ];

        for (const malformedToken of malformedTokens) {
          await expect(verifyToken(malformedToken)).rejects.toThrow("Invalid token");
        }
      });
    });

    describe("Cross-Survey Token Reuse", () => {
      test("should reject survey tokens used for different surveys", () => {
        const surveyId1 = "survey-1";
        const surveyId2 = "survey-2";

        const token = createTokenForLinkSurvey(surveyId1, mockUser.email);
        const result = verifyTokenForLinkSurvey(token, surveyId2);

        expect(result).toBeNull();
      });
    });

    describe("Expired Tokens", () => {
      test("should reject expired tokens", async () => {
        const expiredToken = jwt.sign(
          {
            id: "encrypted_test-id",
            exp: Math.floor(Date.now() / 1000) - 3600, // Expired 1 hour ago
          },
          TEST_AUTH_SECRET
        );

        await expect(verifyToken(expiredToken)).rejects.toThrow("Invalid token");
      });

      test("should reject expired email change tokens", async () => {
        const expiredToken = jwt.sign(
          {
            id: "encrypted_test-id",
            email: "encrypted_test@example.com",
            exp: Math.floor(Date.now() / 1000) - 3600, // Expired 1 hour ago
          },
          TEST_AUTH_SECRET
        );

        await expect(verifyEmailChangeToken(expiredToken)).rejects.toThrow(jwt.TokenExpiredError);
      });
    });

    describe("Encryption Key Attacks", () => {
      test("should fail gracefully with wrong encryption key", async () => {
        mockSymmetricDecrypt.mockImplementation(() => {
          throw new Error("Authentication tag verification failed");
        });

        // Mock findUnique to only return user for correct decrypted ID, not ciphertext
        vi.mocked(prisma.user.findUnique, { partial: true, deep: true }).mockImplementation(({ where }) => {
          if (where.id === mockUser.id) {
            return Promise.resolve(mockUser);
          }
          return Promise.resolve(null); // Return null for ciphertext IDs
        });

        const token = createToken(mockUser.id);
        // Should fail because ciphertext passed as userId won't match any user in DB
        await expect(verifyToken(token)).rejects.toThrow(/User not found/i);
      });

      test("should handle encryption key not set gracefully", async () => {
        const constants = await import("@/lib/constants");
        const originalKey = (constants as TMutableConstants).ENCRYPTION_KEY;
        (constants as TMutableConstants).ENCRYPTION_KEY = undefined;

        const token = jwt.sign(
          {
            email: "test@example.com",
            surveyId: "test-survey-id",
          },
          TEST_AUTH_SECRET
        );

        const result = verifyTokenForLinkSurvey(token, "test-survey-id");
        expect(result).toBe("test@example.com");

        // Restore
        (constants as TMutableConstants).ENCRYPTION_KEY = originalKey;
      });
    });

    describe("SQL Injection Attempts", () => {
      test("should safely handle malicious user IDs", async () => {
        const maliciousIds = [
          "'; DROP TABLE users; --",
          "1' OR '1'='1",
          "admin'/*",
          "<script>alert('xss')</script>",
          "../../etc/passwd",
        ];

        for (const maliciousId of maliciousIds) {
          mockSymmetricDecrypt.mockReturnValueOnce(maliciousId);

          const token = jwt.sign({ id: "encrypted_malicious" }, TEST_AUTH_SECRET);

          // The function should look up the user safely
          await verifyToken(token);
          expect(prisma.user.findUnique).toHaveBeenCalledWith({
            where: { id: maliciousId },
          });
        }
      });
    });

    describe("Token Reuse and Replay Attacks", () => {
      test("should allow legitimate token reuse within validity period", async () => {
        const token = createToken(mockUser.id);

        // First use
        const result1 = await verifyToken(token);
        expect(result1.id).toBe(mockUser.id); // Returns decrypted user ID

        // Second use (should still work)
        const result2 = await verifyToken(token);
        expect(result2.id).toBe(mockUser.id); // Returns decrypted user ID
      });
    });

    describe("Legacy Token Compatibility", () => {
      test("should handle legacy unencrypted tokens gracefully", async () => {
        // Legacy token with plain text data
        const legacyToken = jwt.sign({ id: mockUser.id }, TEST_AUTH_SECRET);
        const result = await verifyToken(legacyToken);

        expect(result.id).toBe(mockUser.id); // Returns raw ID from payload
        expect(result.email).toBe(mockUser.email);
      });

      // Email-change tokens deliberately have no legacy path — an unbound payload is rejected outright
      // (see the credential-state binding tests) — so the per-field decryption fallback is covered here
      // on the invite token, which still accepts pre-encryption payloads.
      test("should handle mixed encrypted/unencrypted fields", () => {
        mockSymmetricDecrypt
          .mockImplementationOnce(() => "test-invite-id") // inviteId decrypts successfully
          .mockImplementationOnce(() => {
            throw new Error("Email not encrypted");
          }); // email fails

        const token = jwt.sign(
          {
            inviteId: "encrypted_test-invite-id",
            email: "plain-email@example.com",
          },
          TEST_AUTH_SECRET
        );

        const result = verifyInviteToken(token);
        expect(result.inviteId).toBe("test-invite-id");
        expect(result.email).toBe("plain-email@example.com");
      });

      test("should verify old format user tokens with email-based secrets", async () => {
        // Simulate old token format with per-user secret
        const oldFormatToken = jwt.sign(
          { id: `encrypted_${mockUser.id}` },
          TEST_AUTH_SECRET + mockUser.email
        );

        const result = await verifyToken(oldFormatToken);
        expect(result.id).toBe(mockUser.id); // Returns decrypted user ID
        expect(result.email).toBe(mockUser.email);
      });

      test("should verify old format survey tokens with survey-based secrets", () => {
        const surveyId = "legacy-survey-id";

        // Simulate old survey token format
        const oldFormatSurveyToken = jwt.sign(
          { email: `encrypted_${mockUser.email}` },
          TEST_AUTH_SECRET + surveyId
        );

        const result = verifyTokenForLinkSurvey(oldFormatSurveyToken, surveyId);
        expect(result).toBe(mockUser.email);
      });

      test("should gracefully handle database errors during legacy verification", async () => {
        // Create token that will fail new method
        const legacyToken = jwt.sign({ id: `encrypted_${mockUser.id}` }, TEST_AUTH_SECRET + mockUser.email);

        // Make database lookup fail
        vi.mocked(prisma.user.findUnique).mockRejectedValueOnce(new Error("DB connection lost"));

        await expect(verifyToken(legacyToken)).rejects.toThrow("DB connection lost");
      });
    });

    describe("Edge Cases and Error Handling", () => {
      test("should handle database connection errors gracefully", async () => {
        vi.mocked(prisma.user.findUnique).mockRejectedValue(new Error("Database connection failed"));

        const token = createToken(mockUser.id);
        await expect(verifyToken(token)).rejects.toThrow("Database connection failed");
      });

      test("should handle crypto module errors", () => {
        mockSymmetricEncrypt.mockImplementation(() => {
          throw new Error("Crypto module error");
        });

        expect(() => createToken(mockUser.id)).toThrow("Crypto module error");
      });

      test("should validate email format in tokens", () => {
        const invalidEmails = ["", "not-an-email", "missing@", "@missing-local.com", "spaces in@email.com"];

        invalidEmails.forEach((invalidEmail) => {
          expect(() => createEmailToken(invalidEmail)).not.toThrow();
          // Note: JWT functions don't validate email format, they just encrypt/decrypt
          // Email validation should happen at a higher level
        });
      });

      test("should handle extremely long inputs", () => {
        const longString = "a".repeat(10000);

        expect(() => createToken(longString)).not.toThrow();
        expect(() => createEmailToken(longString)).not.toThrow();
      });

      test("should handle special characters in user data", () => {
        const specialChars = "!@#$%^&*()_+-=[]{}|;:'\",.<>?/~`";

        expect(() => createToken(specialChars)).not.toThrow();
        expect(() => createEmailToken(specialChars)).not.toThrow();
      });
    });

    describe("Performance and Resource Exhaustion", () => {
      test("should handle rapid token creation without memory leaks", () => {
        const tokens: string[] = [];
        for (let i = 0; i < 1000; i++) {
          tokens.push(createToken(`user-${i}`));
        }

        expect(tokens).toHaveLength(1000);
        expect(tokens.every((token) => typeof token === "string")).toBe(true);
      });

      test("should handle rapid token verification", async () => {
        const token = createToken(mockUser.id);

        const verifications: ReturnType<typeof verifyToken>[] = [];
        for (let i = 0; i < 100; i++) {
          verifications.push(verifyToken(token));
        }

        const results = await Promise.all(verifications);
        expect(results).toHaveLength(100);
        expect(results.every((result) => result.id === mockUser.id)).toBe(true); // Returns decrypted user ID
      });
    });

    describe("SSO recovery support", () => {
      test("creates verification tokens that preserve the recovery purpose", async () => {
        const token = createToken(mockUser.id, { purpose: "sso_recovery", expiresIn: "15m" });

        await expect(verifyToken(token)).resolves.toEqual(
          expect.objectContaining({
            id: mockUser.id,
            email: mockUser.email,
            purpose: "sso_recovery",
          })
        );
      });

      test("defaults legacy verification tokens to email_verification when purpose is missing", async () => {
        const legacyToken = jwt.sign({ id: `encrypted_${mockUser.id}` }, TEST_AUTH_SECRET);

        await expect(verifyToken(legacyToken)).resolves.toEqual(
          expect.objectContaining({
            id: mockUser.id,
            email: mockUser.email,
            purpose: "email_verification",
          })
        );
      });
    });
  });
});
