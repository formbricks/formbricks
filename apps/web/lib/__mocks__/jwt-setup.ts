import { type MockInstance, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import * as crypto from "@/lib/crypto";

export const TEST_AUTH_SECRET = "test-auth-secret";

// Error message constants
const AUTH_SECRET_ERROR = "No auth secret set (BETTER_AUTH_SECRET or NEXTAUTH_SECRET)";
const ENCRYPTION_KEY_ERROR = "ENCRYPTION_KEY is not set";

/** The mocked constants module, whose secrets these tests unset and restore. */
export type TMutableConstants = { AUTH_SECRET?: string; ENCRYPTION_KEY?: string };

// Helper function to test error cases for missing secrets/keys
export const expectMissingSecretsError = async <TArgs extends unknown[]>(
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
export const CREDENTIAL_UPDATED_AT = new Date("2026-01-01T00:00:00.000Z");

// Mock logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

export const mockUser = {
  id: "test-user-id",
  email: "test@example.com",
  accounts: [{ updatedAt: CREDENTIAL_UPDATED_AT }],
};

export let mockSymmetricEncrypt: MockInstance<typeof crypto.symmetricEncrypt>;

export let mockSymmetricDecrypt: MockInstance<typeof crypto.symmetricDecrypt>;

export const resetJwtMocks = () => {
  vi.clearAllMocks();

  // Setup default crypto mocks
  mockSymmetricEncrypt = vi
    .spyOn(crypto, "symmetricEncrypt")
    .mockImplementation((text: string) => `encrypted_${text}`);

  mockSymmetricDecrypt = vi
    .spyOn(crypto, "symmetricDecrypt")
    .mockImplementation((encryptedText: string) => encryptedText.replace("encrypted_", ""));

  vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue(mockUser);
};
