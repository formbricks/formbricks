import { expectedListSelect, mockApiKey } from "./__mocks__/api-keys-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ApiKeyPermission, Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { TApiKeyWithEnvironmentPermission } from "../types/api-keys";
import { getApiKeyWithPermissions, getApiKeysWithEnvironmentPermissions } from "./api-key";

const mockApiKeyWithEnvironments: TApiKeyWithEnvironmentPermission = {
  ...mockApiKey,
  apiKeyWorkspaces: [
    {
      workspaceId: "workspace123",
      permission: ApiKeyPermission.manage,
    },
  ],
};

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
});
