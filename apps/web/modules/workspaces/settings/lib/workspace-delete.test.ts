import {
  DatabaseError,
  OperationNotAllowedError,
  Prisma,
  baseWorkspace,
  deleteBrandKitFilesBestEffort,
  deleteWorkspace,
  deleteWorkspaceFilesBestEffort,
  deleteWorkspaceIfNotLast,
  enqueueWorkspaceDeletionCleanups,
  invalidateWorkspaceStates,
  prisma,
  reconcileFeedbackDirectoryRelationships,
  reconcileTeamWorkspaceRelationships,
  requestEmailAuditErasureRequired,
  toRow,
} from "./__mocks__/workspace-fixtures";
import { describe, expect, test, vi } from "vitest";

describe("workspace lib", () => {
  describe("deleteWorkspace", () => {
    test("deletes workspace, deletes files, and revalidates cache", async () => {
      const feedbackDirectoryAssignment = {
        feedbackDirectoryId: "feedback-directory-1",
        workspaceId: "p1",
      };
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValueOnce([
        feedbackDirectoryAssignment,
      ] as Awaited<ReturnType<typeof prisma.feedbackDirectoryWorkspace.findMany>>);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));

      const result = await deleteWorkspace("p1");
      expect(result).toEqual(baseWorkspace);
      expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith({ workspaceId: "p1" }, prisma);
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({ workspaceIds: ["p1"] });
      expect(reconcileFeedbackDirectoryRelationships).toHaveBeenCalledWith({
        assignments: [feedbackDirectoryAssignment],
      });
      // The workspace row is locked first, so a kit save naming its files serializes with the deletion.
      const [firstQuery] = vi.mocked(prisma.$queryRaw).mock.calls[0];
      expect((firstQuery as unknown as string[]).join("?")).toContain(
        'FROM "Workspace" WHERE "id" = ? FOR UPDATE'
      );
      // A surviving kit's file under the workspace stays, recorded for the storage route (`retainKitReferencedFiles`).
      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith(
        baseWorkspace,
        new Set(["ws/public/kept.png"])
      );
      // ENG-3703: the client routes serve a cached state without the workspace lookup, so the deletion clears it.
      expect(invalidateWorkspaceStates).toHaveBeenCalledWith(["p1"], "workspace deletion");
    });

    test("deletes the kits the workspace leaves available nowhere and used by nothing, with their images", async () => {
      vi.mocked(prisma.brandKitWorkspace.findMany).mockResolvedValueOnce([
        { brandKitId: "kit-orphaned" },
        { brandKitId: "kit-in-use" },
      ] as never);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));
      // The kits nothing uses any more, as the query's filter selects them.
      vi.mocked(prisma.brandKit.findMany).mockResolvedValueOnce([{ id: "kit-orphaned" }] as never);

      await deleteWorkspace("p1");

      expect(prisma.brandKit.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["kit-orphaned"] } } });
      expect(deleteBrandKitFilesBestEffort).toHaveBeenCalledWith("kit-orphaned");
      expect(deleteBrandKitFilesBestEffort).not.toHaveBeenCalledWith("kit-in-use");
    });

    test("deletes no kit when every kit selected for the workspace is still used", async () => {
      vi.mocked(prisma.brandKitWorkspace.findMany).mockResolvedValueOnce([
        { brandKitId: "kit-in-use" },
      ] as never);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));
      vi.mocked(prisma.brandKit.findMany).mockResolvedValueOnce([]);

      await deleteWorkspace("p1");

      expect(prisma.brandKit.deleteMany).not.toHaveBeenCalled();
      expect(deleteBrandKitFilesBestEffort).not.toHaveBeenCalled();
    });

    test("keeps the workspace when email erasure cannot be requested", async () => {
      vi.mocked(requestEmailAuditErasureRequired).mockRejectedValueOnce(new Error("audit unavailable"));

      await expect(deleteWorkspace("p1")).rejects.toThrow("audit unavailable");

      expect(prisma.workspace.delete).not.toHaveBeenCalled();
    });

    // ENG-3197: this used to pass a hardcoded [] for the legacy prefixes, so files uploaded before
    // the workspace was migrated off its environment id survived the delete.
    test("passes the workspace's legacy environment prefix to storage cleanup", async () => {
      const migratedWorkspace = { ...baseWorkspace, legacyEnvironmentId: "env-1" };
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(migratedWorkspace));

      await deleteWorkspace("p1");

      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith(migratedWorkspace, expect.any(Set));
    });

    test("selects legacyEnvironmentId off the deleted row", async () => {
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));

      await deleteWorkspace("p1");

      expect(prisma.workspace.delete).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ legacyEnvironmentId: true }),
        })
      );
    });

    test("locks the workspace's surveys before the audit update and queues their Hub cleanup", async () => {
      vi.mocked(prisma.$queryRaw)
        .mockResolvedValueOnce([{ id: "p1" }])
        .mockResolvedValueOnce([{ id: "survey-1" }, { id: "survey-2" }]);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));

      await deleteWorkspace("p1");

      const surveyLockQuery = vi.mocked(prisma.$queryRaw).mock.calls[1][0] as unknown as string[];
      expect(surveyLockQuery.join("?")).toContain(
        'SELECT "id" FROM "Survey" WHERE "workspaceId" = ? ORDER BY "id" FOR UPDATE'
      );
      expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[1]).toBeLessThan(
        vi.mocked(requestEmailAuditErasureRequired).mock.invocationCallOrder[0]
      );
      expect(enqueueWorkspaceDeletionCleanups).toHaveBeenCalledWith(prisma, {
        organizationId: "org1",
        workspaceId: "p1",
        surveyIds: ["survey-1", "survey-2"],
      });
    });

    test("throws DatabaseError on Prisma error", async () => {
      const err = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
        code: "P2001",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.workspace.delete).mockRejectedValueOnce(err);
      await expect(deleteWorkspace("p1")).rejects.toThrow(DatabaseError);
    });

    test("throws unknown error", async () => {
      const error = new Error("fail");
      vi.mocked(prisma.workspace.delete).mockRejectedValueOnce(error);
      await expect(deleteWorkspace("p1")).rejects.toBe(error);
    });

    test("deletes a workspace while another workspace remains", async () => {
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: "p1" }, { id: "p2" }]);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));

      await expect(deleteWorkspaceIfNotLast("p1", "org1")).resolves.toEqual(baseWorkspace);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 60_000 });
    });

    test("does not delete the last workspace", async () => {
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: "p1" }]);

      await expect(deleteWorkspaceIfNotLast("p1", "org1")).rejects.toThrow(OperationNotAllowedError);
      expect(prisma.workspace.delete).not.toHaveBeenCalled();
    });
  });
});
