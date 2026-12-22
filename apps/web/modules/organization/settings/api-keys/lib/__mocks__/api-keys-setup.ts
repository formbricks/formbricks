import { vi } from "vitest";
import { ApiKey } from "@formbricks/database/prisma";

export const mockApiKey: ApiKey = {
  id: "apikey123",
  label: "Test API Key",
  hashedKey: "$2a$12$mockBcryptHashFortestSecret123", // bcrypt hash for hybrid approach
  lookupHash: "sha256LookupHashValue",
  createdAt: new Date(),
  createdBy: "user123",
  organizationId: "org123",
  lastUsedAt: null,
  organizationAccess: {
    accessControl: {
      read: false,
      write: false,
    },
  },
};

// Mock modules before tests
vi.mock("@formbricks/database", () => ({
  prisma: {
    apiKey: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      delete: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("../workspaces", () => ({
  getWorkspacesByOrganizationId: vi.fn(),
}));

vi.mock("@/lib/authzed/api-key", () => ({
  reconcileApiKeyRelationships: vi.fn(),
}));

vi.mock("@/lib/authzed/projection-boundary", () => ({
  runPostCommitProjection: vi.fn(async (_operation: string, projection: () => Promise<unknown>) => {
    try {
      await projection();
    } catch {
      // Post-commit projection failures must never replace a successful source mutation.
    }
  }),
}));

vi.mock("crypto", async () => {
  const actual = await vi.importActual<typeof import("crypto")>("crypto");
  return {
    ...actual,
    randomBytes: vi.fn((_size: number) => ({
      toString: (_encoding: string) => "testSecret123",
    })),
  };
});

vi.mock("@/lib/crypto", () => ({
  hashSha256: vi.fn((input: string) => {
    // Return different hashes for lookup vs legacy
    if (input === "testSecret123") {
      return "sha256LookupHashValue";
    }
    return "sha256HashValue";
  }),
  parseApiKeyV2: vi.fn((key: string) => {
    if (key.startsWith("fbk_")) {
      const secret = key.slice(4);
      return { secret };
    }
    return null;
  }),
  hashSecret: vi.fn((secret: string, _cost: number) => {
    // Return a mock bcrypt hash
    return Promise.resolve(`$2a$12$mockBcryptHashFor${secret}`);
  }),
  verifySecret: vi.fn(() => Promise.resolve(true)),
  isApiKeyLookupHashMatch: vi.fn(
    (stored: string | null | undefined, computed: string) => !!stored && stored === computed
  ),
}));
