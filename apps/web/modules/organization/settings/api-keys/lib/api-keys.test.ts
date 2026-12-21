import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ApiKey, ApiKeyPermission, Prisma } from "@formbricks/database/prisma";
import { DatabaseError, OperationNotAllowedError } from "@formbricks/types/errors";
import { reconcileApiKeyRelationships } from "@/lib/authzed/api-key";
import { runPostCommitProjection } from "@/lib/authzed/projection-boundary";
import { TApiKeyWithEnvironmentPermission } from "../types/api-keys";
import {
  createApiKey,
  deleteApiKey,
  getApiKeyWithPermissions,
  getApiKeysWithEnvironmentPermissions,
  updateApiKey,
} from "./api-key";
import { getWorkspacesByOrganizationId } from "./workspaces";

const mockApiKey: ApiKey = {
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

const mockApiKeyWithEnvironments: TApiKeyWithEnvironmentPermission = {
  ...mockApiKey,
  apiKeyWorkspaces: [
    {
      workspaceId: "workspace123",
      permission: ApiKeyPermission.manage,
    },
  ],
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
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("./workspaces", () => ({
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

// Spelled out on purpose: every API-key read that leaves the server must carry exactly these fields and
// never `hashedKey` / `lookupHash` (ENG-7312).
const expectedClientSelect = {
  id: true,
  label: true,
  createdAt: true,
  organizationAccess: true,
  apiKeyWorkspaces: { select: { permission: true, workspaceId: true } },
};

// What the settings list reads on top (ENG-7393): when the key was last used, and its creator's name and
// membership of this organization only. Never the creator's email or any other organization's membership.
const expectedListSelect = (organizationId: string) => ({
  ...expectedClientSelect,
  lastUsedAt: true,
  creator: {
    select: {
      name: true,
      memberships: { where: { organizationId }, select: { userId: true }, take: 1 },
    },
  },
});

describe("API Key Management", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getApiKeysWithEnvironmentPermissions", () => {
    test("retrieves API keys successfully", async () => {
      vi.mocked(prisma.apiKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        mockApiKeyWithEnvironments,
      ]);

      const result = await getApiKeysWithEnvironmentPermissions("clj28r6va000409j3ep7h8xzk");

      expect(result).toEqual([mockApiKeyWithEnvironments]);
      expect(prisma.apiKey.findMany).toHaveBeenCalledWith({
        where: {
          organizationId: "clj28r6va000409j3ep7h8xzk",
        },
        select: expectedListSelect("clj28r6va000409j3ep7h8xzk"),
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
    });

    test("throws DatabaseError on prisma error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2002",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.apiKey.findMany).mockRejectedValueOnce(errToThrow);

      await expect(getApiKeysWithEnvironmentPermissions("org123")).rejects.toThrow(DatabaseError);
    });

    test("throws error if prisma throws an error", async () => {
      const errToThrow = new Error("Mock error message");
      vi.mocked(prisma.apiKey.findMany).mockRejectedValueOnce(errToThrow);

      await expect(getApiKeysWithEnvironmentPermissions("org123")).rejects.toThrow(errToThrow);
    });
  });

  describe("getApiKeyWithPermissions", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    test("returns api key with permissions for v2 format (fbk_secret) but does NOT update lastUsedAt when within 30s", async () => {
      const { verifySecret } = await import("@/lib/crypto");
      const recentDate = new Date(Date.now() - 1000 * 10); // 10 seconds ago (too recent)
      vi.mocked(prisma.apiKey.findUnique).mockResolvedValueOnce({
        ...mockApiKey,
        lastUsedAt: recentDate,
      });

      const result = await getApiKeyWithPermissions("fbk_testSecret123");

      expect(result).toMatchObject({
        ...mockApiKey,
        lastUsedAt: recentDate,
      });
      expect(prisma.apiKey.findUnique).toHaveBeenCalledWith({
        where: { lookupHash: "sha256LookupHashValue" },
        include: expect.any(Object),
      });
      // The lookup-hash row is the proof of possession: no bcrypt on the request path
      expect(verifySecret).not.toHaveBeenCalled();
      // Should NOT update because lastUsedAt is too recent (< 30s)
      expect(prisma.apiKey.updateMany).not.toHaveBeenCalled();
    });

    test("returns api key with permissions for v2 format and DOES update lastUsedAt when null (first use)", async () => {
      const { verifySecret } = await import("@/lib/crypto");
      const mockUpdatePromise = {
        catch: vi.fn().mockReturnThis(),
      };
      vi.mocked(prisma.apiKey.findUnique).mockResolvedValueOnce({
        ...mockApiKey,
        lastUsedAt: null,
      });
      vi.mocked(prisma.apiKey.updateMany).mockReturnValueOnce(
        mockUpdatePromise as unknown as ReturnType<typeof prisma.apiKey.updateMany>
      );

      const result = await getApiKeyWithPermissions("fbk_testSecret123");

      expect(result).toMatchObject({
        ...mockApiKey,
        lastUsedAt: null,
      });
      expect(prisma.apiKey.findUnique).toHaveBeenCalledWith({
        where: { lookupHash: "sha256LookupHashValue" },
        include: expect.any(Object),
      });
      // The lookup-hash row is the proof of possession: no bcrypt on the request path
      expect(verifySecret).not.toHaveBeenCalled();
      // SHOULD update because lastUsedAt is null (first use)
      expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
        where: { id: "apikey123", OR: [{ lastUsedAt: null }, { lastUsedAt: { lte: expect.any(Date) } }] },
        data: { lastUsedAt: expect.any(Date) },
      });
    });

    test("returns api key with permissions for v2 format and DOES update lastUsedAt when older than 30s", async () => {
      const { verifySecret } = await import("@/lib/crypto");
      const oldDate = new Date(Date.now() - 1000 * 60); // 60 seconds ago (old enough)
      const mockUpdatePromise = {
        catch: vi.fn().mockReturnThis(),
      };
      vi.mocked(prisma.apiKey.findUnique).mockResolvedValueOnce({
        ...mockApiKey,
        lastUsedAt: oldDate,
      });
      vi.mocked(prisma.apiKey.updateMany).mockReturnValueOnce(
        mockUpdatePromise as unknown as ReturnType<typeof prisma.apiKey.updateMany>
      );

      const result = await getApiKeyWithPermissions("fbk_testSecret123");

      expect(result).toMatchObject({
        ...mockApiKey,
        lastUsedAt: oldDate,
      });
      expect(prisma.apiKey.findUnique).toHaveBeenCalledWith({
        where: { lookupHash: "sha256LookupHashValue" },
        include: expect.any(Object),
      });
      // The lookup-hash row is the proof of possession: no bcrypt on the request path
      expect(verifySecret).not.toHaveBeenCalled();
      // SHOULD update because lastUsedAt is old enough (> 30s)
      expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
        where: { id: "apikey123", OR: [{ lastUsedAt: null }, { lastUsedAt: { lte: expect.any(Date) } }] },
        data: { lastUsedAt: expect.any(Date) },
      });
    });

    test("returns api key with permissions for v1 legacy format but does NOT update lastUsedAt when within 30s", async () => {
      const recentDate = new Date(Date.now() - 1000 * 20); // 20 seconds ago (too recent)
      vi.mocked(prisma.apiKey.findFirst).mockResolvedValueOnce({
        ...mockApiKey,
        lastUsedAt: recentDate,
      });

      const result = await getApiKeyWithPermissions("legacy-api-key");

      expect(result).toMatchObject({
        ...mockApiKey,
        lastUsedAt: recentDate,
      });
      expect(prisma.apiKey.findFirst).toHaveBeenCalledWith({
        where: { hashedKey: "sha256HashValue" },
        include: expect.any(Object),
      });
      // Should NOT update because lastUsedAt is too recent (< 30s)
      expect(prisma.apiKey.updateMany).not.toHaveBeenCalled();
    });

    test("returns api key and DOES update lastUsedAt for legacy format when older than 30s", async () => {
      const oldDate = new Date(Date.now() - 1000 * 45); // 45 seconds ago (old enough)
      const mockUpdatePromise = {
        catch: vi.fn().mockReturnThis(),
      };
      vi.mocked(prisma.apiKey.findFirst).mockResolvedValueOnce({
        ...mockApiKey,
        lastUsedAt: oldDate,
      });
      vi.mocked(prisma.apiKey.updateMany).mockReturnValueOnce(
        mockUpdatePromise as unknown as ReturnType<typeof prisma.apiKey.updateMany>
      );

      const result = await getApiKeyWithPermissions("legacy-api-key");

      expect(result).toMatchObject({
        ...mockApiKey,
        lastUsedAt: oldDate,
      });
      expect(prisma.apiKey.findFirst).toHaveBeenCalledWith({
        where: { hashedKey: "sha256HashValue" },
        include: expect.any(Object),
      });
      // SHOULD update because lastUsedAt is old enough (> 30s)
      expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
        where: { id: "apikey123", OR: [{ lastUsedAt: null }, { lastUsedAt: { lte: expect.any(Date) } }] },
        data: { lastUsedAt: expect.any(Date) },
      });
    });

    test("returns null for an unknown v2 api key without running bcrypt", async () => {
      const { verifySecret } = await import("@/lib/crypto");
      vi.mocked(prisma.apiKey.findUnique).mockResolvedValue(null);

      const result = await getApiKeyWithPermissions("fbk_invalid_secret");

      expect(result).toBeNull();
      // ENG-3709 / security review #13: unauthenticated callers must not be able to burn bcrypt CPU
      expect(verifySecret).not.toHaveBeenCalled();
      expect(prisma.apiKey.updateMany).not.toHaveBeenCalled();
    });

    test("returns null for a v2 key whose stored lookupHash does not match (or is missing)", async () => {
      const { verifySecret } = await import("@/lib/crypto");
      vi.mocked(prisma.apiKey.findUnique).mockResolvedValueOnce({
        ...mockApiKey,
        lookupHash: "someOtherHash",
      });
      expect(await getApiKeyWithPermissions("fbk_testSecret123")).toBeNull();

      vi.mocked(prisma.apiKey.findUnique).mockResolvedValueOnce({ ...mockApiKey, lookupHash: null });
      expect(await getApiKeyWithPermissions("fbk_testSecret123")).toBeNull();

      expect(verifySecret).not.toHaveBeenCalled();
    });

    test("returns null if v1 api key not found", async () => {
      vi.mocked(prisma.apiKey.findFirst).mockResolvedValue(null);
      const result = await getApiKeyWithPermissions("invalid-legacy-key");
      expect(result).toBeNull();
    });

    test("throws DatabaseError on prisma error for v2 key", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2002",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.apiKey.findUnique).mockRejectedValueOnce(errToThrow);
      await expect(getApiKeyWithPermissions("fbk_testSecret123")).rejects.toThrow(DatabaseError);
    });

    test("throws error if prisma throws an error for v2 key", async () => {
      const errToThrow = new Error("Mock error message");
      vi.mocked(prisma.apiKey.findUnique).mockRejectedValueOnce(errToThrow);
      await expect(getApiKeyWithPermissions("fbk_testSecret123")).rejects.toThrow(errToThrow);
    });

    test("uses workspace include without feedback directory relations in v2 lookup", async () => {
      vi.mocked(prisma.apiKey.findUnique).mockResolvedValueOnce({
        ...mockApiKey,
        lastUsedAt: new Date(Date.now() - 1000 * 10),
      });

      await getApiKeyWithPermissions("fbk_testSecret123");

      expect(prisma.apiKey.findUnique).toHaveBeenCalledWith({
        where: { lookupHash: "sha256LookupHashValue" },
        include: {
          apiKeyWorkspaces: {
            include: {
              workspace: {
                select: { id: true, name: true, organizationId: true },
              },
            },
          },
        },
      });
    });

    test("uses workspace include without feedback directory relations in legacy lookup", async () => {
      vi.mocked(prisma.apiKey.findFirst).mockResolvedValueOnce({
        ...mockApiKey,
        lastUsedAt: new Date(Date.now() - 1000 * 10),
      });

      await getApiKeyWithPermissions("legacy-api-key");

      expect(prisma.apiKey.findFirst).toHaveBeenCalledWith({
        where: { hashedKey: "sha256HashValue" },
        include: {
          apiKeyWorkspaces: {
            include: {
              workspace: {
                select: { id: true, name: true, organizationId: true },
              },
            },
          },
        },
      });
    });
  });

  describe("deleteApiKey", () => {
    test("deletes an API key successfully", async () => {
      vi.mocked(prisma.apiKey.delete).mockResolvedValueOnce(mockApiKey);

      const result = await deleteApiKey(mockApiKey.id);

      expect(result).toEqual(mockApiKey);
      expect(prisma.apiKey.delete).toHaveBeenCalledWith({
        where: {
          id: mockApiKey.id,
        },
        select: expectedClientSelect,
      });
      expect(runPostCommitProjection).toHaveBeenCalledWith(
        "api_key_delete_relationship_reconciliation",
        expect.any(Function)
      );
      expect(reconcileApiKeyRelationships).toHaveBeenCalledWith({
        apiKeyIds: [mockApiKey.id],
      });
    });

    test("preserves a successful deletion when projection fails", async () => {
      vi.mocked(prisma.apiKey.delete).mockResolvedValueOnce(mockApiKey);
      vi.mocked(reconcileApiKeyRelationships).mockRejectedValueOnce(new Error("projection failed"));

      await expect(deleteApiKey(mockApiKey.id)).resolves.toEqual(mockApiKey);
    });

    test("throws DatabaseError on prisma error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2002",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.apiKey.delete).mockRejectedValueOnce(errToThrow);

      await expect(deleteApiKey(mockApiKey.id)).rejects.toThrow(DatabaseError);
      expect(reconcileApiKeyRelationships).not.toHaveBeenCalled();
    });

    test("throws error if prisma throws an error", async () => {
      const errToThrow = new Error("Mock error message");
      vi.mocked(prisma.apiKey.delete).mockRejectedValueOnce(errToThrow);

      await expect(deleteApiKey(mockApiKey.id)).rejects.toThrow(errToThrow);
      expect(reconcileApiKeyRelationships).not.toHaveBeenCalled();
    });
  });

  describe("createApiKey", () => {
    const mockApiKeyData = {
      label: "Test API Key",
      organizationAccess: {
        accessControl: {
          read: false,
          write: false,
        },
      },
    };

    const mockApiKeyWithEnvironments = {
      ...mockApiKey,
      apiKeyWorkspaces: [
        {
          id: "env-perm-123",
          apiKeyId: "apikey123",
          workspaceId: "workspace123",
          permission: ApiKeyPermission.manage,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    };

    test("creates an API key successfully with v2 format", async () => {
      vi.mocked(prisma.apiKey.create).mockResolvedValueOnce(mockApiKey);

      const result = await createApiKey("org123", "user123", mockApiKeyData);

      expect(result).toEqual({ ...mockApiKey, actualKey: "fbk_testSecret123" });
      expect(prisma.apiKey.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          label: "Test API Key",
          hashedKey: "$2a$12$mockBcryptHashFortestSecret123", // bcrypt hash
          lookupHash: "sha256LookupHashValue", // SHA-256 lookup hash
          creator: { connect: { id: "user123" } },
        }),
        select: expectedListSelect("org123"),
      });
      expect(runPostCommitProjection).toHaveBeenCalledWith(
        "api_key_create_relationship_reconciliation",
        expect.any(Function)
      );
      expect(reconcileApiKeyRelationships).toHaveBeenCalledWith({
        apiKeyIds: [mockApiKey.id],
      });
    });

    test("creates an API key with environment permissions successfully", async () => {
      vi.mocked(getWorkspacesByOrganizationId).mockResolvedValueOnce([
        { id: "workspace123", name: "Workspace 123" },
      ]);
      vi.mocked(prisma.apiKey.create).mockResolvedValueOnce(mockApiKeyWithEnvironments);

      const result = await createApiKey("org123", "user123", {
        ...mockApiKeyData,
        workspacePermissions: [{ workspaceId: "workspace123", permission: ApiKeyPermission.manage }],
      });

      expect(result).toEqual({ ...mockApiKeyWithEnvironments, actualKey: "fbk_testSecret123" });
      expect(prisma.apiKey.create).toHaveBeenCalled();
    });

    test("rejects a workspace permission for a workspace outside the organization (ENG-1749)", async () => {
      // The organization owns only "own-workspace"; the caller attempts to scope the key to a
      // victim organization's workspace. This must be refused before any key is persisted.
      vi.mocked(getWorkspacesByOrganizationId).mockResolvedValueOnce([
        { id: "own-workspace", name: "Own Workspace" },
      ]);

      await expect(
        createApiKey("org123", "user123", {
          ...mockApiKeyData,
          workspacePermissions: [{ workspaceId: "victim-workspace", permission: ApiKeyPermission.manage }],
        })
      ).rejects.toThrow(OperationNotAllowedError);
      expect(getWorkspacesByOrganizationId).toHaveBeenCalledWith("org123");
      expect(prisma.apiKey.create).not.toHaveBeenCalled();
    });

    test("preserves the one-time API key when projection fails", async () => {
      vi.mocked(prisma.apiKey.create).mockResolvedValueOnce(mockApiKey);
      vi.mocked(reconcileApiKeyRelationships).mockRejectedValueOnce(new Error("projection failed"));

      await expect(createApiKey("org123", "user123", mockApiKeyData)).resolves.toEqual({
        ...mockApiKey,
        actualKey: "fbk_testSecret123",
      });
    });

    test("rejects create input with duplicate workspaceId", async () => {
      await expect(
        createApiKey("org123", "user123", {
          ...mockApiKeyData,
          workspacePermissions: [
            { workspaceId: "workspace123", permission: ApiKeyPermission.read },
            { workspaceId: "workspace123", permission: ApiKeyPermission.manage },
          ],
        })
      ).rejects.toThrow("Duplicate workspace permissions are not allowed");
      expect(prisma.apiKey.create).not.toHaveBeenCalled();
    });

    test("throws DatabaseError on prisma error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2002",
        clientVersion: "0.0.1",
      });

      vi.mocked(prisma.apiKey.create).mockRejectedValueOnce(errToThrow);

      await expect(createApiKey("org123", "user123", mockApiKeyData)).rejects.toThrow(DatabaseError);
      expect(reconcileApiKeyRelationships).not.toHaveBeenCalled();
    });

    test("throws error if prisma throws an error", async () => {
      const errToThrow = new Error("Mock error message");

      vi.mocked(prisma.apiKey.create).mockRejectedValueOnce(errToThrow);

      await expect(createApiKey("org123", "user123", mockApiKeyData)).rejects.toThrow(errToThrow);
      expect(reconcileApiKeyRelationships).not.toHaveBeenCalled();
    });
  });

  describe("updateApiKey", () => {
    test("updates an API key successfully", async () => {
      const updatedApiKey = { ...mockApiKey, label: "Updated API Key" };
      vi.mocked(prisma.apiKey.update).mockResolvedValueOnce(updatedApiKey);

      const result = await updateApiKey(mockApiKey.id, "org123", { label: "Updated API Key" });

      expect(result).toEqual(updatedApiKey);
      expect(prisma.apiKey.update).toHaveBeenCalledWith({
        where: { id: mockApiKey.id },
        data: { label: "Updated API Key" },
        select: expectedListSelect("org123"),
      });
      expect(reconcileApiKeyRelationships).not.toHaveBeenCalled();
      // Only the displayed fields come back: the stored hashes never leave the module.
      const { select } = vi.mocked(prisma.apiKey.update).mock.calls[0][0];
      expect(select).not.toHaveProperty("hashedKey");
      expect(select).not.toHaveProperty("lookupHash");
    });

    test("throws DatabaseError on prisma error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2002",
        clientVersion: "0.0.1",
      });

      vi.mocked(prisma.apiKey.update).mockRejectedValueOnce(errToThrow);

      await expect(updateApiKey(mockApiKey.id, "org123", { label: "Updated API Key" })).rejects.toThrow(
        DatabaseError
      );
    });

    test("throws error if prisma throws an error", async () => {
      const errToThrow = new Error("Mock error message");

      vi.mocked(prisma.apiKey.update).mockRejectedValueOnce(errToThrow);

      await expect(updateApiKey(mockApiKey.id, "org123", { label: "Updated API Key" })).rejects.toThrow(
        errToThrow
      );
    });
  });
});
