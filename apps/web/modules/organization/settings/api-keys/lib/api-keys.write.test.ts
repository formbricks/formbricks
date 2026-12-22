import { mockApiKey } from "./__mocks__/api-keys-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ApiKeyPermission, Prisma } from "@formbricks/database/prisma";
import { DatabaseError, OperationNotAllowedError } from "@formbricks/types/errors";
import { reconcileApiKeyRelationships } from "@/lib/authzed/api-key";
import { runPostCommitProjection } from "@/lib/authzed/projection-boundary";
import { createApiKey, deleteApiKey, updateApiKey } from "./api-key";
import { getWorkspacesByOrganizationId } from "./workspaces";

// Spelled out on purpose: every API-key read that leaves the server must carry exactly these fields and
// never `hashedKey` / `lookupHash` (ENG-7312).
const expectedClientSelect = {
  id: true,
  label: true,
  createdAt: true,
  organizationAccess: true,
  apiKeyWorkspaces: { select: { permission: true, workspaceId: true } },
};

describe("API Key Management", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
          createdBy: "user123",
        }),
        select: expectedClientSelect,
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

      const result = await updateApiKey(mockApiKey.id, { label: "Updated API Key" });

      expect(result).toEqual(updatedApiKey);
      expect(prisma.apiKey.update).toHaveBeenCalledWith({
        where: { id: mockApiKey.id },
        data: { label: "Updated API Key" },
        select: expectedClientSelect,
      });
      expect(reconcileApiKeyRelationships).not.toHaveBeenCalled();
      // Only the displayed fields come back: the stored hashes never leave the module.
      const { select } = vi.mocked(prisma.apiKey.update).mock.calls[0][0];
      expect(select).toEqual({
        id: true,
        label: true,
        createdAt: true,
        organizationAccess: true,
        apiKeyWorkspaces: { select: { permission: true, workspaceId: true } },
      });
    });

    test("throws DatabaseError on prisma error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2002",
        clientVersion: "0.0.1",
      });

      vi.mocked(prisma.apiKey.update).mockRejectedValueOnce(errToThrow);

      await expect(updateApiKey(mockApiKey.id, { label: "Updated API Key" })).rejects.toThrow(DatabaseError);
    });

    test("throws error if prisma throws an error", async () => {
      const errToThrow = new Error("Mock error message");

      vi.mocked(prisma.apiKey.update).mockRejectedValueOnce(errToThrow);

      await expect(updateApiKey(mockApiKey.id, { label: "Updated API Key" })).rejects.toThrow(errToThrow);
    });
  });
});
