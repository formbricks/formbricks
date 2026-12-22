import * as crypto from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
// Import after unmocking
import {
  generateStandardWebhookSignature,
  generateWebhookSecret,
  getWebhookSecretBytes,
  symmetricDecrypt,
} from "./crypto";

// Unmock crypto for these tests since we want to test the actual crypto functions
vi.unmock("crypto");

// Mock the logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    warn: vi.fn(),
  },
}));

describe("Crypto Utils", () => {
  describe("Webhook Signature Functions", () => {
    describe("generateWebhookSecret", () => {
      test("should generate a secret with whsec_ prefix", () => {
        const secret = generateWebhookSecret();
        expect(secret.startsWith("whsec_")).toBe(true);
      });

      test("should generate base64-encoded content after prefix", () => {
        const secret = generateWebhookSecret();
        const base64Part = secret.slice(6); // Remove "whsec_"

        // Should be valid base64
        expect(() => Buffer.from(base64Part, "base64")).not.toThrow();

        // Should decode to 32 bytes (256 bits)
        const decoded = Buffer.from(base64Part, "base64");
        expect(decoded).toHaveLength(32);
      });

      test("should generate unique secrets each time", () => {
        const secret1 = generateWebhookSecret();
        const secret2 = generateWebhookSecret();
        expect(secret1).not.toBe(secret2);
      });
    });

    describe("getWebhookSecretBytes", () => {
      test("should decode whsec_ prefixed secret to bytes", () => {
        const secret = generateWebhookSecret();
        const bytes = getWebhookSecretBytes(secret);

        expect(Buffer.isBuffer(bytes)).toBe(true);
        expect(bytes).toHaveLength(32);
      });

      test("should handle secret without whsec_ prefix", () => {
        const base64Secret = Buffer.from("test-secret-bytes-32-characters!").toString("base64");
        const bytes = getWebhookSecretBytes(base64Secret);

        expect(Buffer.isBuffer(bytes)).toBe(true);
        expect(bytes.toString()).toBe("test-secret-bytes-32-characters!");
      });

      test("should correctly decode a known secret", () => {
        // Create a known secret
        const knownBytes = Buffer.from("known-test-secret-for-testing!!");
        const secret = `whsec_${knownBytes.toString("base64")}`;

        const decoded = getWebhookSecretBytes(secret);
        expect(decoded.toString()).toBe("known-test-secret-for-testing!!");
      });
    });

    describe("generateStandardWebhookSignature", () => {
      test("should generate signature in v1,{base64} format", () => {
        const secret = generateWebhookSecret();
        const signature = generateStandardWebhookSignature("msg_123", 1704547200, '{"test":"data"}', secret);

        expect(signature.startsWith("v1,")).toBe(true);
        const base64Part = signature.slice(3);
        expect(() => Buffer.from(base64Part, "base64")).not.toThrow();
      });

      test("should generate deterministic signatures for same inputs", () => {
        const secret = "whsec_" + Buffer.from("test-secret-32-bytes-exactly!!!").toString("base64");
        const webhookId = "msg_test123";
        const timestamp = 1704547200;
        const payload = '{"event":"test"}';

        const sig1 = generateStandardWebhookSignature(webhookId, timestamp, payload, secret);
        const sig2 = generateStandardWebhookSignature(webhookId, timestamp, payload, secret);

        expect(sig1).toBe(sig2);
      });

      test("should generate different signatures for different payloads", () => {
        const secret = "whsec_" + Buffer.from("test-secret-32-bytes-exactly!!!").toString("base64");
        const webhookId = "msg_test123";
        const timestamp = 1704547200;

        const sig1 = generateStandardWebhookSignature(webhookId, timestamp, '{"event":"a"}', secret);
        const sig2 = generateStandardWebhookSignature(webhookId, timestamp, '{"event":"b"}', secret);

        expect(sig1).not.toBe(sig2);
      });

      test("should generate different signatures for different timestamps", () => {
        const secret = "whsec_" + Buffer.from("test-secret-32-bytes-exactly!!!").toString("base64");
        const webhookId = "msg_test123";
        const payload = '{"event":"test"}';

        const sig1 = generateStandardWebhookSignature(webhookId, 1704547200, payload, secret);
        const sig2 = generateStandardWebhookSignature(webhookId, 1704547201, payload, secret);

        expect(sig1).not.toBe(sig2);
      });

      test("should generate different signatures for different webhook IDs", () => {
        const secret = "whsec_" + Buffer.from("test-secret-32-bytes-exactly!!!").toString("base64");
        const timestamp = 1704547200;
        const payload = '{"event":"test"}';

        const sig1 = generateStandardWebhookSignature("msg_1", timestamp, payload, secret);
        const sig2 = generateStandardWebhookSignature("msg_2", timestamp, payload, secret);

        expect(sig1).not.toBe(sig2);
      });

      test("should produce verifiable signatures", () => {
        // This test verifies the signature can be verified using the same algorithm
        const secretBytes = Buffer.from("test-secret-32-bytes-exactly!!!");
        const secret = `whsec_${secretBytes.toString("base64")}`;
        const webhookId = "msg_verify";
        const timestamp = 1704547200;
        const payload = '{"event":"verify"}';

        const signature = generateStandardWebhookSignature(webhookId, timestamp, payload, secret);

        // Manually compute the expected signature
        const signedContent = `${webhookId}.${timestamp}.${payload}`;
        const expectedSig = crypto.createHmac("sha256", secretBytes).update(signedContent).digest("base64");

        expect(signature).toBe(`v1,${expectedSig}`);
      });
    });
  });

  describe("GCM decryption failure logging", () => {
    // Test key - 32 bytes for AES-256
    const testKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const plaintext = "test message";

    beforeEach(() => {
      // Clear mock calls before each test
      vi.clearAllMocks();
    });

    test("logs warning and throws when GCM decryption fails with invalid auth tag", () => {
      // Create a valid GCM payload but corrupt the auth tag
      const iv = crypto.randomBytes(16);
      const bufKey = Buffer.from(testKey, "hex");
      const cipher = crypto.createCipheriv("aes-256-gcm", bufKey, iv);
      let enc = cipher.update(plaintext, "utf8", "hex");
      enc += cipher.final("hex");
      const validTag = cipher.getAuthTag().toString("hex");

      // Corrupt the auth tag by flipping some bits
      const corruptedTag = validTag
        .split("")
        .map((c, i) => (i < 4 ? (parseInt(c, 16) ^ 0xf).toString(16) : c))
        .join("");

      const corruptedPayload = `${iv.toString("hex")}:${enc}:${corruptedTag}`;

      // Should throw an error and log a warning
      expect(() => symmetricDecrypt(corruptedPayload, testKey)).toThrow(
        "Unsupported state or unable to authenticate data"
      );

      // Verify logger.warn was called with the correct format (object first, message second)
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const [firstArg, secondArg] = vi.mocked(logger.warn).mock.calls[0] as [Record<string, unknown>, string];
      expect(firstArg).toHaveProperty("err");
      expect((firstArg as Record<string, Record<string, unknown>>).err).toHaveProperty("message");
      expect(secondArg).toBe("AES-GCM decryption failed; refusing to fall back to insecure CBC");
    });

    test("logs warning and throws when GCM decryption fails with corrupted encrypted data", () => {
      // Create a payload with valid structure but corrupted encrypted data
      const iv = crypto.randomBytes(16);
      const bufKey = Buffer.from(testKey, "hex");
      const cipher = crypto.createCipheriv("aes-256-gcm", bufKey, iv);
      let enc = cipher.update(plaintext, "utf8", "hex");
      enc += cipher.final("hex");
      const tag = cipher.getAuthTag().toString("hex");

      // Corrupt the encrypted data
      const corruptedEnc = enc
        .split("")
        .map((c, i) => (i < 4 ? (parseInt(c, 16) ^ 0xa).toString(16) : c))
        .join("");

      const corruptedPayload = `${iv.toString("hex")}:${corruptedEnc}:${tag}`;

      // Should throw an error and log a warning
      expect(() => symmetricDecrypt(corruptedPayload, testKey)).toThrow(
        "Unsupported state or unable to authenticate data"
      );

      // Verify logger.warn was called
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const [firstArg, secondArg] = vi.mocked(logger.warn).mock.calls[0] as [Record<string, unknown>, string];
      expect(firstArg).toHaveProperty("err");
      expect((firstArg as Record<string, Record<string, unknown>>).err).toHaveProperty("message");
      expect(secondArg).toBe("AES-GCM decryption failed; refusing to fall back to insecure CBC");
    });

    test("logs warning and throws when GCM decryption fails with wrong key", () => {
      // Create a valid GCM payload with one key
      const iv = crypto.randomBytes(16);
      const bufKey = Buffer.from(testKey, "hex");
      const cipher = crypto.createCipheriv("aes-256-gcm", bufKey, iv);
      let enc = cipher.update(plaintext, "utf8", "hex");
      enc += cipher.final("hex");
      const tag = cipher.getAuthTag().toString("hex");
      const payload = `${iv.toString("hex")}:${enc}:${tag}`;

      // Try to decrypt with a different key (32 bytes)
      const wrongKey = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

      // Should throw an error and log a warning
      expect(() => symmetricDecrypt(payload, wrongKey)).toThrow(
        "Unsupported state or unable to authenticate data"
      );

      // Verify logger.warn was called
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const [firstArg, secondArg] = vi.mocked(logger.warn).mock.calls[0] as [Record<string, unknown>, string];
      expect(firstArg).toHaveProperty("err");
      expect((firstArg as Record<string, Record<string, unknown>>).err).toHaveProperty("message");
      expect(secondArg).toBe("AES-GCM decryption failed; refusing to fall back to insecure CBC");
    });
  });
});
