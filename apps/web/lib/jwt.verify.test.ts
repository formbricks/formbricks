import { CREDENTIAL_UPDATED_AT, TEST_AUTH_SECRET, expectMissingSecretsError } from "./__mocks__/jwt-setup";
import jwt from "jsonwebtoken";
import { type MockInstance, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import * as crypto from "@/lib/crypto";
import {
  InvalidEmailChangeTokenError,
  createEmailChangeToken,
  createInviteToken,
  createToken,
  verifyEmailChangeToken,
  verifyInviteToken,
  verifyToken,
} from "./jwt";

const DIFFERENT_SECRET = "different-secret";
const CREDENTIAL_UPDATED_AT_AFTER_RESET = new Date("2026-01-02T09:30:00.000Z");

describe("JWT Functions - Comprehensive Security Tests", () => {
  const mockUser = {
    id: "test-user-id",
    email: "test@example.com",
    accounts: [{ updatedAt: CREDENTIAL_UPDATED_AT }],
  };

  let mockSymmetricDecrypt: MockInstance<typeof crypto.symmetricDecrypt>;

  beforeEach(() => {
    vi.clearAllMocks();

    // Setup default crypto mocks
    vi.spyOn(crypto, "symmetricEncrypt").mockImplementation((text: string) => `encrypted_${text}`);

    mockSymmetricDecrypt = vi
      .spyOn(crypto, "symmetricDecrypt")
      .mockImplementation((encryptedText: string) => encryptedText.replace("encrypted_", ""));

    vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue(mockUser);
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
});
