import { asRow } from "./__mocks__/service-setup";
import { createId } from "@paralleldrive/cuid2";
import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma, WidgetPlacement, Workspace } from "@formbricks/database/prisma";
import { DatabaseError, ValidationError } from "@formbricks/types/errors";
import { ITEMS_PER_PAGE } from "../constants";
import {
  getOrganizationScopedWorkspacesByIdsForUser,
  getWorkspaceLegacyStoragePrefixes,
  getWorkspaceMemberEmails,
  getWorkspaceMembers,
  getWorkspaces,
  getWorkspacesByIds,
} from "./service";

describe("Workspace Service", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("getWorkspaces should handle pagination", async () => {
    const organizationId = createId();
    const mockWorkspaces = [
      {
        id: createId(),
        name: "Test Workspace 1",
        organizationId,
        createdAt: new Date(),
        updatedAt: new Date(),
        languages: ["en"],
        recontactDays: 0,
        linkSurveyBranding: true,
        inAppSurveyBranding: true,
        config: {
          channel: null,
          industry: null,
        },
        placement: WidgetPlacement.bottomRight,
        clickOutsideClose: true,
        overlay: "none",
        styling: {
          allowStyleOverwrite: true,
        },
        logo: null,
        brandColor: null,
        highlightBorderColor: null,
      },
    ];

    vi.mocked(prisma.workspace.findMany).mockResolvedValue(mockWorkspaces.map(asRow));

    const page = 2;
    const result = await getWorkspaces(organizationId, page);

    expect(result).toEqual(mockWorkspaces);
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: {
        organizationId,
      },
      select: expect.any(Object),
      take: ITEMS_PER_PAGE,
      skip: ITEMS_PER_PAGE * (page - 1),
    });
  });

  test("getWorkspaces should throw DatabaseError when prisma throws", async () => {
    const organizationId = createId();
    const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
      code: "P2002",
      clientVersion: "5.0.0",
    });
    vi.mocked(prisma.workspace.findMany).mockRejectedValue(prismaError);

    await expect(getWorkspaces(organizationId)).rejects.toThrow(DatabaseError);
  });

  test("getWorkspacesByIds scopes the workspace read to the organization", async () => {
    const organizationId = createId();
    const workspaceIds = [createId(), createId()];
    const mockWorkspaces = workspaceIds.map((id) => ({ id, organizationId }));
    // The summary read selects these columns only; `asRow` would add the kit and branding relations.
    vi.mocked(prisma.workspace.findMany).mockResolvedValue(mockWorkspaces as never);

    await expect(getWorkspacesByIds(organizationId, workspaceIds)).resolves.toEqual(mockWorkspaces);
    expect(prisma.workspace.findMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: { in: workspaceIds },
        organizationId,
      },
      select: { id: true, name: true, organizationId: true, contactDirectoryId: true },
    });
  });

  test("getWorkspacesByIds skips the database for an empty workspace list", async () => {
    await expect(getWorkspacesByIds(createId(), [])).resolves.toEqual([]);
    expect(prisma.workspace.findMany).not.toHaveBeenCalled();
  });

  test("getOrganizationScopedWorkspacesByIdsForUser verifies lookup results against current tenant membership", async () => {
    const userId = createId();
    const workspaceIds = [createId(), createId()];
    const mockWorkspaces = workspaceIds.map((id) => ({ id, organizationId: createId() }));
    // The summary read selects these columns only; `asRow` would add the kit and branding relations.
    vi.mocked(prisma.workspace.findMany).mockResolvedValue(mockWorkspaces as never);

    await expect(getOrganizationScopedWorkspacesByIdsForUser(userId, workspaceIds)).resolves.toEqual(
      mockWorkspaces
    );
    expect(prisma.workspace.findMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: { in: workspaceIds },
        organization: { memberships: { some: { userId } } },
      },
      select: { id: true, name: true, organizationId: true, contactDirectoryId: true },
    });
  });

  test("getOrganizationScopedWorkspacesByIdsForUser skips PostgreSQL for an empty authoritative list", async () => {
    await expect(getOrganizationScopedWorkspacesByIdsForUser(createId(), [])).resolves.toEqual([]);
    expect(prisma.workspace.findMany).not.toHaveBeenCalled();
  });

  describe("getWorkspaceLegacyStoragePrefixes", () => {
    test("returns both the workspace id and its legacyEnvironmentId when set", async () => {
      const workspaceId = createId();
      const legacyEnvironmentId = createId();
      vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
        id: workspaceId,
        legacyEnvironmentId,
      } as unknown as Workspace);

      await expect(getWorkspaceLegacyStoragePrefixes(workspaceId)).resolves.toEqual([
        workspaceId,
        legacyEnvironmentId,
      ]);
    });

    test("returns only the workspace id when legacyEnvironmentId is null", async () => {
      const workspaceId = createId();
      vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
        id: workspaceId,
        legacyEnvironmentId: null,
      } as unknown as Workspace);

      await expect(getWorkspaceLegacyStoragePrefixes(workspaceId)).resolves.toEqual([workspaceId]);
    });

    test("returns an empty array when the workspace does not exist", async () => {
      vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);

      await expect(getWorkspaceLegacyStoragePrefixes(createId())).resolves.toEqual([]);
    });

    test("throws ValidationError for an invalid workspace id", async () => {
      await expect(getWorkspaceLegacyStoragePrefixes("not-a-cuid")).rejects.toThrow(ValidationError);
    });

    test("throws DatabaseError when prisma throws", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.workspace.findUnique).mockRejectedValue(prismaError);

      await expect(getWorkspaceLegacyStoragePrefixes(createId())).rejects.toThrow(DatabaseError);
    });
  });

  // Fresh cuid per test: both functions are `reactCache`d, so reusing a workspace id would replay a
  // previous test's result instead of the mock set up here.
  describe("getWorkspaceMembers / getWorkspaceMemberEmails (send_email recipient allowlist)", () => {
    const member = (name: string, email: string) => ({ user: { name, email } });

    test("selects the members who can access the workspace: org owner/manager, or a team linked to it", async () => {
      // The filter is the behavior here — it decides who may receive a workspace's response data, so
      // it is asserted directly. It mirrors the central `workspace.read` permission: an
      // owner/manager reaches every workspace in the org, everyone else only through a linked team
      // (any `WorkspaceTeam` permission, since `read` already grants access). The organization comes
      // from the workspace itself, never from a caller-supplied id.
      const workspaceId = createId();
      vi.mocked(prisma.membership.findMany).mockResolvedValue([]);

      await getWorkspaceMembers(workspaceId);

      expect(prisma.membership.findMany).toHaveBeenCalledWith({
        where: {
          organization: { workspaces: { some: { id: workspaceId } } },
          user: { isActive: true },
          role: { notIn: ["dashboard_viewer", "billing"] },
          OR: [
            { role: { in: ["owner", "manager"] } },
            { user: { teamUsers: { some: { team: { workspaceTeams: { some: { workspaceId } } } } } } },
          ],
        },
        select: { user: { select: { name: true, email: true } } },
      });
    });

    test("returns the name and email of each member with workspace access", async () => {
      vi.mocked(prisma.membership.findMany).mockResolvedValue([
        member("Owner", "owner@corp.example"),
        member("Team Member", "member@corp.example"),
      ] as never);

      await expect(getWorkspaceMembers(createId())).resolves.toEqual([
        { name: "Owner", email: "owner@corp.example" },
        { name: "Team Member", email: "member@corp.example" },
      ]);
    });

    test("drops a member with an empty email so a blank recipient can never match", async () => {
      vi.mocked(prisma.membership.findMany).mockResolvedValue([
        member("Kept", "kept@corp.example"),
        member("No Email", ""),
      ] as never);

      await expect(getWorkspaceMembers(createId())).resolves.toEqual([
        { name: "Kept", email: "kept@corp.example" },
      ]);
    });

    test("normalizes the allowlist emails so recipient matching stays case-insensitive", async () => {
      vi.mocked(prisma.membership.findMany).mockResolvedValue([
        member("Mixed Case", "  Member@Corp.Example "),
        member("Second", "second@corp.example"),
      ] as never);

      await expect(getWorkspaceMemberEmails(createId())).resolves.toEqual(
        new Set(["member@corp.example", "second@corp.example"])
      );
    });

    test("returns an empty allowlist when nobody can access the workspace (fails closed)", async () => {
      // A revoked team, a deleted workspace or a foreign id all land here; the callers treat an empty
      // set as "reject every literal recipient" rather than "skip the check".
      vi.mocked(prisma.membership.findMany).mockResolvedValue([]);

      await expect(getWorkspaceMemberEmails(createId())).resolves.toEqual(new Set());
    });

    test("throws ValidationError for an invalid workspace id", async () => {
      await expect(getWorkspaceMemberEmails("not-a-cuid")).rejects.toThrow(ValidationError);
    });

    test("throws DatabaseError when prisma throws", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.membership.findMany).mockRejectedValue(prismaError);

      await expect(getWorkspaceMemberEmails(createId())).rejects.toThrow(DatabaseError);
    });
  });
});
