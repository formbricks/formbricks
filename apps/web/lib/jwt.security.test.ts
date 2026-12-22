import { CREDENTIAL_UPDATED_AT, TEST_AUTH_SECRET, type TMutableConstants } from "./__mocks__/jwt-setup";
import jwt from "jsonwebtoken";
import { createHmac } from "node:crypto";
import { type MockInstance, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import * as crypto from "@/lib/crypto";
import {
  createEmailToken,
  createToken,
  createTokenForLinkSurvey,
  verifyEmailChangeToken,
  verifyInviteToken,
  verifyToken,
  verifyTokenForLinkSurvey,
} from "./jwt";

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
