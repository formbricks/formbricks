import {
  DatabaseError,
  InvalidInputError,
  Prisma,
  baseWorkspace,
  prisma,
  reconcileTeamWorkspaceRelationships,
  toRow,
  updateWorkspace,
} from "./__mocks__/workspace-fixtures";
import { describe, expect, test, vi } from "vitest";

describe("workspace lib", () => {
  describe("updateWorkspace", () => {
    test("updates workspace and revalidates cache", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow(baseWorkspace));
      const result = await updateWorkspace("p1", {
        name: "Workspace 1",
      });
      expect(result).toEqual(baseWorkspace);
      expect(prisma.workspace.update).toHaveBeenCalled();
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({ workspaceIds: ["p1"] });
    });

    test("never writes custom CSS through a general workspace update (ENG-2949)", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow(baseWorkspace));

      await updateWorkspace("p1", {
        name: "Workspace 1",
        customCss: {
          light: { source: "a{}", compiled: "#fbjs{position:fixed}" },
          dark: null,
          processorVersion: 1,
        },
        customCssPrevious: null,
      } as never);

      const { data } = vi.mocked(prisma.workspace.update).mock.calls[0][0];
      expect(data).toEqual({ name: "Workspace 1" });
    });

    test("throws DatabaseError on Prisma error", async () => {
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(
        new (class extends Error {
          constructor() {
            super();
            this.message = "fail";
          }
        })()
      );
      await expect(updateWorkspace("p1", { name: "Workspace 1" })).rejects.toThrow();
    });

    test("throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
        code: "P2010",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(prismaError);
      await expect(updateWorkspace("p1", { name: "Workspace 1" })).rejects.toThrow(DatabaseError);
    });

    test("throws InvalidInputError when the new name is already taken in the organization (ENG-7509)", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError(
        "Unique constraint failed on the constraint: `Workspace_organizationId_name_key`",
        { code: "P2002", clientVersion: "5.0.0", meta: { target: ["organizationId", "name"] } }
      );
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(prismaError);

      const rename = updateWorkspace("p1", { name: "Workspace 1" });

      await expect(rename).rejects.toThrow(InvalidInputError);
      await expect(rename).rejects.toThrow("A workspace with this name already exists in your organization");
      expect(reconcileTeamWorkspaceRelationships).not.toHaveBeenCalled();
    });

    test("keeps a unique violation on any other key a DatabaseError", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "5.0.0",
        meta: { target: ["legacyEnvironmentId"] },
      });
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(prismaError);

      await expect(updateWorkspace("p1", { name: "Workspace 1" })).rejects.toThrow(DatabaseError);
    });

    test("rethrows non-Prisma errors", async () => {
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(new Error("boom"));
      await expect(updateWorkspace("p1", { name: "Workspace 1" })).rejects.toThrow("boom");
    });

    test("returns workspace data without Zod validation", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow({ ...baseWorkspace, id: 123 as never }));
      const result = await updateWorkspace("p1", { name: "Workspace 1" });
      expect(result).toEqual({ ...baseWorkspace, id: 123 });
    });

    // ADR-0067: the theme and logo belong to the Workspace default kit, which other workspaces may share; a
    // workspace manager must not change them through a workspace update.
    test("never writes a theme or logo, to the workspace or its default kit", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow(baseWorkspace));

      await updateWorkspace("p1", {
        name: "Workspace 1",
        styling: { allowStyleOverwrite: false },
        logo: { url: "https://example.com/logo.png" },
        expectedUpdatedAt: new Date(),
      });

      expect(vi.mocked(prisma.workspace.update).mock.calls[0][0].data).toEqual({ name: "Workspace 1" });
      expect(prisma.brandKit.update).not.toHaveBeenCalled();
    });

    // ENG-1919: a workspace must not be moved to another organization via update.
    test("never persists a caller-supplied organizationId", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow(baseWorkspace));
      await updateWorkspace("p1", { name: "Workspace 1", organizationId: "attacker-target-org" });
      const arg = vi.mocked(prisma.workspace.update).mock.calls[0][0];
      expect(arg.data).not.toHaveProperty("organizationId");
    });
  });
});
