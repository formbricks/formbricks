import {
  DatabaseError,
  Prisma,
  ResourceNotFoundError,
  getFeedbackDirectories,
  getFeedbackDirectoriesByWorkspaceId,
  getFeedbackDirectoryAuthContext,
  getFeedbackDirectoryDetails,
  getOrganizationIdFromDirectoryId,
  getWorkspaceFeedbackDirectoryAccess,
  mockDirectoryDbRow,
  mockDirectoryDetailsDbRow,
  mockDirectoryId,
  mockOrganizationId,
  mockWorkspaceId1,
  mockWorkspaceId2,
  prisma,
} from "./__mocks__/feedback-directory-fixtures";
import { describe, expect, test, vi } from "vitest";

describe("FeedbackDirectory Service", () => {
  describe("getFeedbackDirectories", () => {
    test("returns directories with workspace counts", async () => {
      vi.mocked(prisma.feedbackDirectory.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        mockDirectoryDbRow,
      ]);

      const result = await getFeedbackDirectories(mockOrganizationId);

      expect(result).toEqual([
        {
          id: mockDirectoryId,
          name: "Test Directory",
          isArchived: false,
          workspaceCount: 2,
          feedbackSourceCount: 1,
        },
      ]);
      expect(prisma.feedbackDirectory.findMany).toHaveBeenCalledWith({
        where: { organizationId: mockOrganizationId },
        select: {
          id: true,
          name: true,
          isArchived: true,
          _count: { select: { workspaces: true, feedbackSources: true } },
        },
        orderBy: { createdAt: "desc" },
      });
    });

    test("returns empty array when no directories exist", async () => {
      vi.mocked(prisma.feedbackDirectory.findMany).mockResolvedValueOnce([]);

      const result = await getFeedbackDirectories(mockOrganizationId);

      expect(result).toEqual([]);
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectory.findMany).mockRejectedValueOnce(prismaError);

      await expect(getFeedbackDirectories(mockOrganizationId)).rejects.toThrow(DatabaseError);
    });

    test("re-throws unexpected errors", async () => {
      const error = new Error("Unexpected error");
      vi.mocked(prisma.feedbackDirectory.findMany).mockRejectedValueOnce(error);

      await expect(getFeedbackDirectories(mockOrganizationId)).rejects.toThrow(error);
    });
  });

  describe("getFeedbackDirectoryDetails", () => {
    test("returns directory details with workspace assignments", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(
        mockDirectoryDetailsDbRow
      );

      const result = await getFeedbackDirectoryDetails(mockDirectoryId);

      expect(result).toEqual({
        id: mockDirectoryId,
        name: "Test Directory",
        isArchived: false,
        organizationId: mockOrganizationId,
        workspaces: [
          { workspaceId: mockWorkspaceId1, workspaceName: "Workspace A" },
          { workspaceId: mockWorkspaceId2, workspaceName: "Workspace B" },
        ],
        feedbackSources: [],
      });
    });

    test("returns directory details with feedbackSources", async () => {
      const dbRowWithConnectors = {
        ...mockDirectoryDetailsDbRow,
        feedbackSources: [
          {
            id: "conn-1",
            name: "My Connector",
            type: "formbricks_survey",
            workspaceId: mockWorkspaceId1,
            workspace: { name: "Workspace A" },
          },
        ],
      };
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(
        dbRowWithConnectors
      );

      const result = await getFeedbackDirectoryDetails(mockDirectoryId);

      expect(result?.feedbackSources).toEqual([
        {
          id: "conn-1",
          name: "My Connector",
          type: "formbricks_survey",
          workspaceId: mockWorkspaceId1,
          workspaceName: "Workspace A",
        },
      ]);
    });

    test("returns null when directory not found", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique).mockResolvedValueOnce(null);

      const result = await getFeedbackDirectoryDetails(mockDirectoryId);

      expect(result).toBeNull();
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectory.findUnique).mockRejectedValueOnce(prismaError);

      await expect(getFeedbackDirectoryDetails(mockDirectoryId)).rejects.toThrow(DatabaseError);
    });

    test("re-throws unexpected errors", async () => {
      const error = new Error("Unexpected error");
      vi.mocked(prisma.feedbackDirectory.findUnique).mockRejectedValueOnce(error);

      await expect(getFeedbackDirectoryDetails(mockDirectoryId)).rejects.toThrow(error);
    });
  });

  describe("getFeedbackDirectoryAuthContext", () => {
    test("returns slim auth context with workspace ids", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique).mockResolvedValueOnce({
        organizationId: mockOrganizationId,
        isArchived: false,
        workspaces: [{ workspaceId: mockWorkspaceId1 }, { workspaceId: mockWorkspaceId2 }],
      } as unknown as Awaited<ReturnType<typeof prisma.feedbackDirectory.findUnique>>);

      const result = await getFeedbackDirectoryAuthContext(mockDirectoryId);

      expect(result).toEqual({
        organizationId: mockOrganizationId,
        workspaceIds: [mockWorkspaceId1, mockWorkspaceId2],
        isArchived: false,
      });
      expect(prisma.feedbackDirectory.findUnique).toHaveBeenCalledWith({
        where: { id: mockDirectoryId },
        select: {
          organizationId: true,
          isArchived: true,
          workspaces: {
            select: {
              workspaceId: true,
            },
          },
        },
      });
    });

    test("returns null when auth context directory is missing", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique).mockResolvedValueOnce(null);

      const result = await getFeedbackDirectoryAuthContext(mockDirectoryId);

      expect(result).toBeNull();
    });

    test("throws DatabaseError when auth context lookup hits Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectory.findUnique).mockRejectedValueOnce(prismaError);

      await expect(getFeedbackDirectoryAuthContext(mockDirectoryId)).rejects.toThrow(DatabaseError);
    });

    test("re-throws unexpected errors", async () => {
      const error = new Error("Unexpected error");
      vi.mocked(prisma.feedbackDirectory.findUnique).mockRejectedValueOnce(error);

      await expect(getFeedbackDirectoryAuthContext(mockDirectoryId)).rejects.toThrow(error);
    });
  });

  describe("getFeedbackDirectoriesByWorkspaceId", () => {
    test("returns directories assigned to workspace", async () => {
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValueOnce([
        { feedbackDirectory: { id: mockDirectoryId, name: "Test Directory" } },
      ] as unknown as Awaited<ReturnType<typeof prisma.feedbackDirectoryWorkspace.findMany>>);

      const result = await getFeedbackDirectoriesByWorkspaceId(mockWorkspaceId1);

      expect(result).toEqual([{ id: mockDirectoryId, name: "Test Directory" }]);
      expect(prisma.feedbackDirectoryWorkspace.findMany).toHaveBeenCalledWith({
        where: {
          workspaceId: mockWorkspaceId1,
          feedbackDirectory: { isArchived: false },
        },
        select: {
          feedbackDirectory: { select: { id: true, name: true } },
        },
      });
    });

    test("returns empty array when no directories assigned", async () => {
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValueOnce([]);

      const result = await getFeedbackDirectoriesByWorkspaceId(mockWorkspaceId1);

      expect(result).toEqual([]);
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockRejectedValueOnce(prismaError);

      await expect(getFeedbackDirectoriesByWorkspaceId(mockWorkspaceId1)).rejects.toThrow(DatabaseError);
    });

    test("re-throws unexpected errors", async () => {
      const error = new Error("Unexpected");
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockRejectedValueOnce(error);

      await expect(getFeedbackDirectoriesByWorkspaceId(mockWorkspaceId1)).rejects.toThrow(error);
    });
  });

  describe("getWorkspaceFeedbackDirectoryAccess", () => {
    test("returns one active assignment per workspace with directory details", async () => {
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValueOnce([
        {
          workspaceId: mockWorkspaceId1,
          feedbackDirectory: { id: mockDirectoryId, name: "Directory A" },
        },
        {
          workspaceId: mockWorkspaceId1,
          feedbackDirectory: { id: "clj28r6va000409j3ep7h8xy2", name: "Directory B" },
        },
        {
          workspaceId: mockWorkspaceId2,
          feedbackDirectory: { id: "clj28r6va000409j3ep7h8xy3", name: "Directory C" },
        },
      ] as unknown as Awaited<ReturnType<typeof prisma.feedbackDirectoryWorkspace.findMany>>);

      const result = await getWorkspaceFeedbackDirectoryAccess(mockOrganizationId);

      expect(result).toEqual([
        {
          workspaceId: mockWorkspaceId1,
          feedbackDirectoryId: mockDirectoryId,
          feedbackDirectoryName: "Directory A",
        },
        {
          workspaceId: mockWorkspaceId2,
          feedbackDirectoryId: "clj28r6va000409j3ep7h8xy3",
          feedbackDirectoryName: "Directory C",
        },
      ]);
      expect(prisma.feedbackDirectoryWorkspace.findMany).toHaveBeenCalledWith({
        where: {
          feedbackDirectory: {
            organizationId: mockOrganizationId,
            isArchived: false,
          },
        },
        select: {
          workspaceId: true,
          feedbackDirectory: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        orderBy: [{ workspaceId: "asc" }, { createdAt: "asc" }],
      });
    });

    test("returns empty array when no active access assignments exist", async () => {
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValueOnce([]);

      const result = await getWorkspaceFeedbackDirectoryAccess(mockOrganizationId);

      expect(result).toEqual([]);
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockRejectedValueOnce(prismaError);

      await expect(getWorkspaceFeedbackDirectoryAccess(mockOrganizationId)).rejects.toThrow(DatabaseError);
    });

    test("re-throws unexpected errors", async () => {
      const error = new Error("Unexpected");
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockRejectedValueOnce(error);

      await expect(getWorkspaceFeedbackDirectoryAccess(mockOrganizationId)).rejects.toThrow(error);
    });
  });

  describe("getOrganizationIdFromDirectoryId", () => {
    test("returns organization ID for a valid directory", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique).mockResolvedValueOnce({
        organizationId: mockOrganizationId,
      } as Awaited<ReturnType<typeof prisma.feedbackDirectory.findUnique>>);

      const result = await getOrganizationIdFromDirectoryId(mockDirectoryId);

      expect(result).toBe(mockOrganizationId);
      expect(prisma.feedbackDirectory.findUnique).toHaveBeenCalledWith({
        where: { id: mockDirectoryId },
        select: { organizationId: true },
      });
    });

    test("throws ResourceNotFoundError when directory does not exist", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique).mockResolvedValueOnce(null);

      await expect(getOrganizationIdFromDirectoryId(mockDirectoryId)).rejects.toThrow(ResourceNotFoundError);
    });
  });
});
