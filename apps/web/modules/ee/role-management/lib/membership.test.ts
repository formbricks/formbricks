import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TOrganizationRole } from "@formbricks/types/memberships";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { finishRevokedMcpGrants, revokeAllUserOAuthGrants } from "@/modules/auth/lib/mcp-grant-revocation";
import { updateMembership, updateMembershipInTransaction } from "./membership";

vi.mock("@formbricks/database", () => ({
  prisma: {
    membership: {
      update: vi.fn(),
      findMany: vi.fn(),
    },
    teamUser: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/authzed/organization-membership", () => ({
  reconcileOrganizationMembership: vi.fn(),
}));
vi.mock("@/modules/auth/lib/mcp-grant-revocation", () => ({
  revokeAllUserOAuthGrants: vi.fn(),
  finishRevokedMcpGrants: vi.fn(),
}));
vi.mock("@/lib/authzed/team-workspace", () => ({
  reconcileTeamWorkspaceRelationships: vi.fn(),
}));

describe("updateMembership", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("should update membership and related caches", async () => {
    const mockMembership = {
      id: "1",
      userId: "user1",
      organizationId: "org1",
      role: "owner" as TOrganizationRole,
      accepted: true,
      deprecatedRole: null,
    };

    const mockTeamMemberships = [{ teamId: "team1" }, { teamId: "team2" }];

    vi.mocked(prisma.membership.update).mockResolvedValue(mockMembership);
    vi.mocked(prisma.teamUser.findMany, { partial: true, deep: true }).mockResolvedValue(mockTeamMemberships);

    const result = await updateMembership("user1", "org1", { role: "owner" }, "owner-1");

    expect(result).toEqual(mockMembership);
    expect(prisma.membership.update).toHaveBeenCalledWith({
      where: {
        userId_organizationId: {
          userId: "user1",
          organizationId: "org1",
        },
      },
      data: { role: "owner" },
    });
    expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org1", "user1");
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamMemberships: [
        { teamId: "team1", userId: "user1" },
        { teamId: "team2", userId: "user1" },
      ],
    });
  });

  test("should throw ResourceNotFoundError when membership doesn't exist", async () => {
    const error = new Prisma.PrismaClientKnownRequestError("Record does not exist", {
      code: PrismaErrorType.RecordNotFound,
      clientVersion: "1.0.0",
    });

    vi.mocked(prisma.membership.update).mockRejectedValue(error);

    await expect(updateMembership("user1", "org1", { role: "owner" }, "owner-1")).rejects.toThrow(
      new ResourceNotFoundError("Membership", "userId: user1, organizationId: org1")
    );
  });

  test("should update team roles when role is changed to manager", async () => {
    const mockMembership = {
      id: "1",
      userId: "user1",
      organizationId: "org1",
      role: "manager" as TOrganizationRole,
      accepted: true,
      deprecatedRole: null,
    };

    const mockTeamMemberships = [{ teamId: "team1" }, { teamId: "team2" }];

    vi.mocked(prisma.membership.update).mockResolvedValue(mockMembership);
    vi.mocked(prisma.teamUser.findMany, { partial: true, deep: true }).mockResolvedValue(mockTeamMemberships);

    const result = await updateMembership("user1", "org1", { role: "manager" }, "owner-1");

    expect(result).toEqual(mockMembership);
    expect(prisma.teamUser.updateMany).toHaveBeenCalledWith({
      where: {
        userId: "user1",
        team: {
          organizationId: "org1",
        },
      },
      data: {
        role: "admin",
      },
    });
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamMemberships: [
        { teamId: "team1", userId: "user1" },
        { teamId: "team2", userId: "user1" },
      ],
    });
  });

  test("demotes a Dashboard viewer's team admin roles to contributor, keeping the teams", async () => {
    vi.mocked(prisma.membership.update).mockResolvedValue({
      userId: "user1",
      organizationId: "org1",
      role: "dashboard_viewer",
      accepted: true,
    } as never);
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([{ teamId: "team1" }] as never);
    vi.mocked(prisma.membership.findMany).mockResolvedValue([] as never);

    await updateMembership("user1", "org1", { role: "dashboard_viewer" }, "owner-1");

    expect(prisma.teamUser.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.teamUser.updateMany).toHaveBeenCalledWith({
      where: { userId: "user1", role: "admin", team: { organizationId: "org1" } },
      data: { role: "contributor" },
    });
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamMemberships: [{ teamId: "team1", userId: "user1" }],
    });
  });

  const demoteWithMemberships = async (roles: TOrganizationRole[]) => {
    vi.mocked(prisma.membership.update, { partial: true }).mockResolvedValue({ role: "dashboard_viewer" });
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);
    vi.mocked(prisma.membership.findMany, { partial: true, deep: true })
      .mockResolvedValueOnce(roles.map((role) => ({ role })))
      .mockResolvedValue([]);
    vi.mocked(revokeAllUserOAuthGrants, { partial: true }).mockResolvedValue({ grantAudits: [] });

    await updateMembership("user1", "org1", { role: "dashboard_viewer" }, "owner-1");
  };

  test("revokes OAuth grants when only Dashboard viewer memberships remain", async () => {
    await demoteWithMemberships(["dashboard_viewer"]);
    expect(revokeAllUserOAuthGrants).toHaveBeenCalledWith(prisma, "user1");
  });

  test("keeps OAuth grants when a member role remains", async () => {
    await demoteWithMemberships(["dashboard_viewer", "member"]);
    expect(revokeAllUserOAuthGrants).not.toHaveBeenCalled();
  });

  const endGrantsOnDemotion = () => {
    const grantAudits = [{ action: "deleted", before: { id: "grant-1" }, after: null }];
    vi.mocked(prisma.membership.update).mockResolvedValue({ role: "dashboard_viewer" } as never);
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.membership.findMany).mockImplementation(((args: { select?: { role?: boolean } }) =>
      Promise.resolve(args.select?.role ? [{ role: "dashboard_viewer" }] : [])) as never);
    vi.mocked(revokeAllUserOAuthGrants).mockResolvedValue({ grantAudits } as never);
    return grantAudits;
  };

  test("on its own, audits the ended grants as the user who changed the role and removes their relationships", async () => {
    const grantAudits = endGrantsOnDemotion();

    await updateMembership("user1", "org1", { role: "dashboard_viewer" }, "owner-1");

    // Audited by the owner who changed the role, not the system.
    expect(finishRevokedMcpGrants).toHaveBeenCalledWith(grantAudits, { actorUserId: "owner-1" });
  });

  test("still audits grants it ended when a later write fails, since each write committed on its own", async () => {
    const grantAudits = endGrantsOnDemotion();
    vi.mocked(prisma.teamUser.findMany).mockRejectedValueOnce(new Error("database down"));

    await expect(updateMembership("user1", "org1", { role: "dashboard_viewer" }, "owner-1")).rejects.toThrow(
      "database down"
    );

    expect(finishRevokedMcpGrants).toHaveBeenCalledWith(grantAudits, { actorUserId: "owner-1" });
    expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org1", "user1");
  });

  test("projects the new role even when finishing the ended grants fails", async () => {
    endGrantsOnDemotion();
    vi.mocked(finishRevokedMcpGrants).mockRejectedValueOnce(new Error("audit down"));

    await expect(updateMembership("user1", "org1", { role: "dashboard_viewer" }, "owner-1")).rejects.toThrow(
      "audit down"
    );

    expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org1", "user1");
  });

  test("inside a caller's transaction, returns the ended grants for after the commit instead of finishing them", async () => {
    const grantAudits = endGrantsOnDemotion();

    await expect(
      updateMembershipInTransaction(prisma as never, "user1", "org1", { role: "dashboard_viewer" })
    ).resolves.toEqual({ membership: { role: "dashboard_viewer" }, grantAudits, affectedTeamIds: [] });

    expect(finishRevokedMcpGrants).not.toHaveBeenCalled();
  });

  test("includes memberships added while team roles are being updated in reconciliation", async () => {
    const mockMembership = {
      id: "1",
      userId: "user1",
      organizationId: "org1",
      role: "manager" as TOrganizationRole,
      accepted: true,
      deprecatedRole: null,
    };
    let roleUpdateCompleted = false;

    vi.mocked(prisma.membership.update).mockResolvedValue(mockMembership);
    vi.mocked(prisma.teamUser.updateMany).mockImplementation((() => {
      roleUpdateCompleted = true;
      return Promise.resolve({ count: 2 });
    }) as never);
    vi.mocked(prisma.teamUser.findMany).mockImplementation((() =>
      Promise.resolve(roleUpdateCompleted ? [{ teamId: "team1" }, { teamId: "team2" }] : [])) as never);

    await updateMembership("user1", "org1", { role: "manager" }, "owner-1");

    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamMemberships: [
        { teamId: "team1", userId: "user1" },
        { teamId: "team2", userId: "user1" },
      ],
    });
  });

  test("uses a transaction client without projecting before the outer transaction commits", async () => {
    const mockMembership = {
      id: "1",
      userId: "user1",
      organizationId: "org1",
      role: "member" as TOrganizationRole,
      accepted: true,
      deprecatedRole: null,
    };
    const tx = {
      membership: {
        update: vi.fn().mockResolvedValue(mockMembership),
        findMany: vi.fn().mockResolvedValue([{ userId: "user1" }]),
      },
      teamUser: {
        findMany: vi.fn().mockResolvedValue([{ teamId: "team1" }]),
        updateMany: vi.fn(),
      },
    } as unknown as Prisma.TransactionClient;

    await expect(updateMembershipInTransaction(tx, "user1", "org1", { role: "member" })).resolves.toEqual({
      membership: mockMembership,
      grantAudits: [],
      affectedTeamIds: ["team1"],
    });

    expect(tx.membership.update).toHaveBeenCalled();
    expect(prisma.membership.update).not.toHaveBeenCalled();
    expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
    expect(reconcileTeamWorkspaceRelationships).not.toHaveBeenCalled();
  });
});
