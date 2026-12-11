import {
  DatabaseError,
  InvalidInputError,
  Prisma,
  ResourceNotFoundError,
  createFeedbackDirectory,
  makeForeignKeyError,
  mockDirectoryDetailsDbRow,
  mockDirectoryId,
  mockOrganizationId,
  mockWorkspaceId1,
  mockWorkspaceId2,
  prisma,
  reconcileFeedbackDirectoryRelationships,
  updateFeedbackDirectory,
} from "./__mocks__/feedback-directory-fixtures";
import { describe, expect, test, vi } from "vitest";

describe("FeedbackDirectory Service", () => {
  describe("createFeedbackDirectory", () => {
    test("creates a directory and returns its ID", async () => {
      vi.mocked(prisma.feedbackDirectory.create).mockResolvedValueOnce({
        id: mockDirectoryId,
      } as Awaited<ReturnType<typeof prisma.feedbackDirectory.create>>);

      const result = await createFeedbackDirectory(mockOrganizationId, "New Directory");

      expect(result).toBe(mockDirectoryId);
      expect(prisma.feedbackDirectory.create).toHaveBeenCalledWith({
        data: { name: "New Directory", organizationId: mockOrganizationId },
        select: { id: true },
      });
      expect(reconcileFeedbackDirectoryRelationships).toHaveBeenCalledWith({
        assignments: [],
        feedbackDirectoryIds: [mockDirectoryId],
      });
    });

    test("creates a directory with workspace links", async () => {
      vi.mocked(prisma.feedbackDirectory.create).mockResolvedValueOnce({
        id: mockDirectoryId,
      } as Awaited<ReturnType<typeof prisma.feedbackDirectory.create>>);

      const result = await createFeedbackDirectory(mockOrganizationId, "With Workspaces", [
        mockWorkspaceId1,
        mockWorkspaceId2,
      ]);

      expect(result).toBe(mockDirectoryId);
      expect(prisma.feedbackDirectory.create).toHaveBeenCalledWith({
        data: {
          name: "With Workspaces",
          organizationId: mockOrganizationId,
          knowledgeGraphId: "graph-1",
          workspaces: {
            create: [{ workspaceId: mockWorkspaceId1 }, { workspaceId: mockWorkspaceId2 }],
          },
        },
        select: { id: true },
      });
      expect(reconcileFeedbackDirectoryRelationships).toHaveBeenCalledWith({
        assignments: [
          { feedbackDirectoryId: mockDirectoryId, workspaceId: mockWorkspaceId1 },
          { feedbackDirectoryId: mockDirectoryId, workspaceId: mockWorkspaceId2 },
        ],
        feedbackDirectoryIds: [mockDirectoryId],
      });
    });

    test("throws InvalidInputError when workspaceIds belong to different org", async () => {
      vi.mocked(prisma.workspace.findMany).mockResolvedValueOnce([]);

      await expect(
        createFeedbackDirectory(mockOrganizationId, "Bad Workspaces", [mockWorkspaceId1])
      ).rejects.toThrow(new InvalidInputError("DIRECTORY_WORKSPACES_INVALID_ORG"));
    });

    test("throws InvalidInputError when a workspace is already assigned to another active directory", async () => {
      vi.mocked(prisma.feedbackDirectoryWorkspace.findFirst).mockResolvedValueOnce({
        workspaceId: mockWorkspaceId1,
      } as Awaited<ReturnType<typeof prisma.feedbackDirectoryWorkspace.findFirst>>);

      await expect(
        createFeedbackDirectory(mockOrganizationId, "Conflicting", [mockWorkspaceId1])
      ).rejects.toThrow(new InvalidInputError("WORKSPACE_ALREADY_ASSIGNED_TO_DIFFERENT_DIRECTORY"));

      expect(prisma.feedbackDirectoryWorkspace.findFirst).toHaveBeenCalledWith({
        where: {
          workspaceId: { in: [mockWorkspaceId1] },
          feedbackDirectory: { isArchived: false },
        },
        select: { workspaceId: true },
      });
      expect(prisma.feedbackDirectory.create).not.toHaveBeenCalled();
    });

    test("allows creation when workspace is only assigned to archived directory", async () => {
      vi.mocked(prisma.feedbackDirectoryWorkspace.findFirst).mockResolvedValueOnce(null);
      vi.mocked(prisma.feedbackDirectory.create).mockResolvedValueOnce({
        id: mockDirectoryId,
      } as Awaited<ReturnType<typeof prisma.feedbackDirectory.create>>);

      const result = await createFeedbackDirectory(mockOrganizationId, "ArchivedOnly", [mockWorkspaceId1]);

      expect(prisma.feedbackDirectoryWorkspace.findFirst).toHaveBeenCalledWith({
        where: {
          workspaceId: { in: [mockWorkspaceId1] },
          feedbackDirectory: { isArchived: false },
        },
        select: { workspaceId: true },
      });

      expect(prisma.feedbackDirectory.create).toHaveBeenCalled();
      expect(result).toBe(mockDirectoryId);
    });

    test("throws InvalidInputError on duplicate name (unique constraint violation)", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectory.create).mockRejectedValueOnce(prismaError);

      await expect(createFeedbackDirectory(mockOrganizationId, "Duplicate")).rejects.toThrow(
        new InvalidInputError("DIRECTORY_NAME_DUPLICATE")
      );
    });

    test("throws DatabaseError on other Prisma errors", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectory.create).mockRejectedValueOnce(prismaError);

      await expect(createFeedbackDirectory(mockOrganizationId, "Test")).rejects.toThrow(DatabaseError);
    });

    test("re-throws unexpected errors", async () => {
      const error = new Error("Unexpected");
      vi.mocked(prisma.feedbackDirectory.create).mockRejectedValueOnce(error);

      await expect(createFeedbackDirectory(mockOrganizationId, "Test")).rejects.toThrow(error);
    });
  });

  describe("updateFeedbackDirectory", () => {
    test("updates directory name", async () => {
      vi.mocked(prisma.feedbackDirectory.update, { partial: true, deep: true }).mockResolvedValueOnce({});

      const result = await updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
        name: "Updated Name",
      });

      expect(result).toBe(true);
      expect(prisma.feedbackDirectory.update).toHaveBeenCalledWith({
        where: { id: mockDirectoryId, organizationId: mockOrganizationId },
        data: { name: "Updated Name" },
      });
    });

    test("archives directory when no feedbackSources linked", async () => {
      vi.mocked(prisma.feedbackSource.count).mockResolvedValueOnce(0);
      vi.mocked(prisma.feedbackDirectory.update, { partial: true, deep: true }).mockResolvedValueOnce({});

      const result = await updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
        isArchived: true,
      });

      expect(result).toBe(true);
      expect(prisma.feedbackSource.count).toHaveBeenCalledWith({
        where: { feedbackDirectoryId: mockDirectoryId },
      });
      expect(prisma.feedbackDirectory.update).toHaveBeenCalledWith({
        where: { id: mockDirectoryId, organizationId: mockOrganizationId },
        data: { isArchived: true },
      });
    });

    test("throws InvalidInputError when archiving directory with feedbackSources", async () => {
      vi.mocked(prisma.feedbackSource.count).mockResolvedValueOnce(2);

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, { isArchived: true })
      ).rejects.toThrow(new InvalidInputError("DIRECTORY_HAS_FEEDBACK_SOURCES"));
    });

    test("unarchives directory", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true }).mockResolvedValueOnce(
        mockDirectoryDetailsDbRow
      );
      vi.mocked(prisma.feedbackDirectory.update, { partial: true, deep: true }).mockResolvedValueOnce({});

      const result = await updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
        isArchived: false,
      });

      expect(result).toBe(true);
      expect(prisma.feedbackDirectoryWorkspace.findFirst).toHaveBeenCalledWith({
        where: {
          workspaceId: { in: [mockWorkspaceId1, mockWorkspaceId2] },
          feedbackDirectoryId: { not: mockDirectoryId },
          feedbackDirectory: { isArchived: false },
        },
        select: { workspaceId: true },
      });
      expect(prisma.feedbackDirectory.update).toHaveBeenCalledWith({
        where: { id: mockDirectoryId, organizationId: mockOrganizationId },
        data: { isArchived: false },
      });
    });

    test("throws ResourceNotFoundError when unarchiving and directory cannot be loaded", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique).mockResolvedValueOnce(null);

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
          isArchived: false,
        })
      ).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.feedbackDirectoryWorkspace.findFirst).not.toHaveBeenCalled();
      expect(prisma.feedbackDirectory.update).not.toHaveBeenCalled();
    });

    test("throws InvalidInputError when unarchiving would assign a workspace to two active directories", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true }).mockResolvedValueOnce(
        mockDirectoryDetailsDbRow
      );
      vi.mocked(prisma.feedbackDirectoryWorkspace.findFirst).mockResolvedValueOnce({
        workspaceId: mockWorkspaceId1,
      } as Awaited<ReturnType<typeof prisma.feedbackDirectoryWorkspace.findFirst>>);

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
          isArchived: false,
        })
      ).rejects.toThrow(new InvalidInputError("WORKSPACE_ALREADY_ASSIGNED_TO_DIFFERENT_DIRECTORY"));

      expect(prisma.feedbackDirectory.update).not.toHaveBeenCalled();
    });

    test("reconciles both previous and submitted assignments when removing a workspace", async () => {
      // getFeedbackDirectoryDetails call
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true }).mockResolvedValueOnce(
        mockDirectoryDetailsDbRow
      );

      vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
      vi.mocked(prisma.feedbackDirectory.update, { partial: true, deep: true }).mockResolvedValueOnce({});

      // Keep workspace1, remove workspace2 (by not including it)
      const result = await updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
        workspaceIds: [mockWorkspaceId1],
      });

      expect(result).toBe(true);
      expect(prisma.workspace.count).toHaveBeenCalledWith({
        where: {
          id: { in: [mockWorkspaceId1] },
          organizationId: mockOrganizationId,
        },
      });
      expect(reconcileFeedbackDirectoryRelationships).toHaveBeenCalledWith({
        assignments: [
          { feedbackDirectoryId: mockDirectoryId, workspaceId: mockWorkspaceId1 },
          { feedbackDirectoryId: mockDirectoryId, workspaceId: mockWorkspaceId2 },
        ],
        feedbackDirectoryIds: [mockDirectoryId],
      });
    });

    test("does not replace a successful source update when projection unexpectedly rejects", async () => {
      vi.mocked(prisma.feedbackDirectory.update, { partial: true, deep: true }).mockResolvedValueOnce({});
      vi.mocked(reconcileFeedbackDirectoryRelationships).mockRejectedValueOnce(new Error("spicedb down"));

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, { name: "Updated Name" })
      ).resolves.toBe(true);
    });

    test("blocks removing a workspace that still has feedback sources", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(
        mockDirectoryDetailsDbRow
      );
      vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
      // The removed workspace (workspace2) still owns feedback sources in this directory.
      vi.mocked(prisma.feedbackSource.count).mockResolvedValueOnce(2);

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
          workspaceIds: [mockWorkspaceId1],
        })
      ).rejects.toThrow(new InvalidInputError("DIRECTORY_WORKSPACE_HAS_FEEDBACK_SOURCES"));

      expect(prisma.feedbackSource.count).toHaveBeenCalledWith({
        where: {
          feedbackDirectoryId: mockDirectoryId,
          workspaceId: { in: [mockWorkspaceId2] },
        },
      });
      expect(prisma.feedbackDirectory.update).not.toHaveBeenCalled();
    });

    test("maps a composite-FK violation (concurrent source create) to the blocked error", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(
        mockDirectoryDetailsDbRow
      );
      vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
      vi.mocked(prisma.feedbackDirectory.update).mockRejectedValueOnce(
        makeForeignKeyError("FeedbackSource_feedbackDirectoryId_workspaceId_fkey")
      );

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
          workspaceIds: [mockWorkspaceId1],
        })
      ).rejects.toThrow(new InvalidInputError("DIRECTORY_WORKSPACE_HAS_FEEDBACK_SOURCES"));
    });

    test("throws DatabaseError on an unrelated foreign-key violation", async () => {
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(
        mockDirectoryDetailsDbRow
      );
      vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
      vi.mocked(prisma.feedbackDirectory.update).mockRejectedValueOnce(
        makeForeignKeyError("FeedbackDirectoryWorkspace_workspaceId_fkey")
      );

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
          workspaceIds: [mockWorkspaceId1],
        })
      ).rejects.toThrow(DatabaseError);
    });

    test("throws ResourceNotFoundError when directory does not exist (P2025)", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Record not found", {
        code: "P2025",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectory.update).mockRejectedValueOnce(prismaError);

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, { name: "Test" })
      ).rejects.toThrow(ResourceNotFoundError);
    });

    test("throws InvalidInputError when workspaces belong to different org", async () => {
      // getFeedbackDirectoryDetails call
      vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(
        mockDirectoryDetailsDbRow
      );

      // count returns 0 — none of the workspaces belong to this org
      vi.mocked(prisma.workspace.count).mockResolvedValueOnce(0);

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, {
          workspaceIds: [mockWorkspaceId1],
        })
      ).rejects.toThrow(new InvalidInputError("DIRECTORY_WORKSPACES_INVALID_ORG"));
    });

    test("throws InvalidInputError on duplicate name (unique constraint violation)", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectory.update).mockRejectedValueOnce(prismaError);

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, { name: "Duplicate" })
      ).rejects.toThrow(InvalidInputError);
    });

    test("throws DatabaseError on other Prisma errors", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.feedbackDirectory.update).mockRejectedValueOnce(prismaError);

      await expect(
        updateFeedbackDirectory(mockDirectoryId, mockOrganizationId, { name: "Test" })
      ).rejects.toThrow(DatabaseError);
    });
  });
});
