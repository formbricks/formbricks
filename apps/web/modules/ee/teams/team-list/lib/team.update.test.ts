import {
  dashboardLimits,
  lockedMemberships,
  mockTeamDetails,
  mockUserTeams,
  teamNameP2002,
} from "./__mocks__/team-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { TeamDashboardLimitsInvalidError } from "@/modules/ee/dashboard-access/lib/team-dashboard-limits";
import {
  TeamAssignmentOutsideOrganizationError,
  TeamNameTakenError,
} from "@/modules/ee/teams/team-list/lib/errors";
import { TTeamSettingsFormSchema } from "@/modules/ee/teams/team-list/types/team";
import { updateTeamDetails } from "./team";

describe("updateTeamDetails", () => {
  const data: TTeamSettingsFormSchema = {
    name: "Team 1 Updated",
    members: [{ userId: "u1", role: "admin" }],
    workspaces: [{ workspaceId: "p1", permission: "manage" }],
  };
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("updates team details and revalidates caches", async () => {
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce({
      id: "t1",
      organizationId: "org1",
      name: "Team 1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
    });
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce(mockTeamDetails);
    vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockUserTeams);

    vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.team.update).mockResolvedValueOnce({
      id: "t1",
      name: "Team 1 Updated",
      organizationId: "org1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
    });
    const result = await updateTeamDetails("t1", data);
    expect(result).toEqual({ dashboardLimits: null });
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamIds: ["t1"],
      teamMemberships: [
        { teamId: "t1", userId: "u1" },
        { teamId: "t1", userId: "u2" },
      ],
      workspaceTeamGrants: [{ teamId: "t1", workspaceId: "p1" }],
    });
  });
  test("gives a team with no members workspace access", async () => {
    vi.mocked(prisma.team.findUnique)
      .mockResolvedValueOnce({
        id: "t1",
        organizationId: "org1",
        name: "Team 1",
        createdAt: new Date(),
        updatedAt: new Date(),
        dashboardLimited: false,
      })
      .mockResolvedValueOnce({ ...mockTeamDetails, teamUsers: [], workspaceTeams: [] } as never);
    vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.team.update).mockResolvedValueOnce({ id: "t1" } as never);

    await expect(updateTeamDetails("t1", { ...data, members: [] })).resolves.toEqual({
      dashboardLimits: null,
    });
    expect(prisma.membership.count).not.toHaveBeenCalled();
    // The team had no grant before, so the update itself has to write it.
    expect(prisma.team.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: expect.objectContaining({
        workspaceTeams: expect.objectContaining({
          upsert: [expect.objectContaining({ create: { workspaceId: "p1", permission: "manage" } })],
        }),
      }),
    });
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamIds: ["t1"],
      teamMemberships: [],
      workspaceTeamGrants: [{ teamId: "t1", workspaceId: "p1" }],
    });
  });
  test("does not change a successful update result when projection unexpectedly rejects", async () => {
    vi.mocked(prisma.team.findUnique)
      .mockResolvedValueOnce({
        id: "t1",
        organizationId: "org1",
        name: "Team 1",
        createdAt: new Date(),
        updatedAt: new Date(),
        dashboardLimited: false,
      })
      .mockResolvedValueOnce(mockTeamDetails);
    vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.team.update).mockResolvedValueOnce({ id: "t1" } as never);
    vi.mocked(reconcileTeamWorkspaceRelationships).mockRejectedValueOnce(new Error("private"));

    await expect(updateTeamDetails("t1", data)).resolves.toEqual({ dashboardLimits: null });
  });
  test("writes the dashboard limit in the team's transaction, after the grants, only when one is sent", async () => {
    const arrange = () => {
      vi.mocked(prisma.team.findUnique)
        .mockResolvedValueOnce({ id: "t1", organizationId: "org1", name: "Team 1" } as never)
        .mockResolvedValueOnce(mockTeamDetails);
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);
      vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
      vi.mocked(prisma.team.update).mockResolvedValueOnce({ id: "t1" } as never);
    };

    arrange();
    await expect(updateTeamDetails("t1", data)).resolves.toEqual({ dashboardLimits: null });
    expect(dashboardLimits.replaceInTransaction).not.toHaveBeenCalled();

    arrange();
    // The write's own before and after snapshots come back for the audit.
    const change = {
      before: { teamId: "t1", limited: false, dashboardIds: [] },
      after: { teamId: "t1", limited: true, dashboardIds: ["d1"] },
    };
    dashboardLimits.replaceInTransaction.mockResolvedValueOnce(change);
    await expect(updateTeamDetails("t1", data, ["d1"])).resolves.toEqual({ dashboardLimits: change });
    expect(dashboardLimits.replaceInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ team: prisma.team }),
      "org1",
      "t1",
      ["d1"]
    );
    expect(vi.mocked(prisma.team.update).mock.invocationCallOrder[1]).toBeLessThan(
      dashboardLimits.replaceInTransaction.mock.invocationCallOrder[0]
    );
  });
  test("lets a refused dashboard limit fail the whole save, before the projection", async () => {
    vi.mocked(prisma.team.findUnique)
      .mockResolvedValueOnce({ id: "t1", organizationId: "org1", name: "Team 1" } as never)
      .mockResolvedValueOnce(mockTeamDetails);
    vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.team.update).mockResolvedValueOnce({ id: "t1" } as never);
    const refused = new TeamDashboardLimitsInvalidError(["d1"]);
    dashboardLimits.replaceInTransaction.mockRejectedValueOnce(refused);

    await expect(updateTeamDetails("t1", data, ["d1"])).rejects.toBe(refused);
    expect(reconcileTeamWorkspaceRelationships).not.toHaveBeenCalled();
  });
  test("throws ResourceNotFoundError if team not found", async () => {
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce(null);
    await expect(updateTeamDetails("t1", data)).rejects.toThrow(ResourceNotFoundError);
  });
  test("refuses to make a Dashboard viewer a team admin inside the write's transaction, and writes nothing", async () => {
    vi.mocked(prisma.team.findUnique)
      .mockResolvedValueOnce({
        id: "t1",
        organizationId: "org1",
        name: "Team 1",
        createdAt: new Date(),
        updatedAt: new Date(),
        dashboardLimited: false,
      })
      .mockResolvedValueOnce(mockTeamDetails);
    vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
    lockedMemberships.rows = [{ role: "dashboard_viewer" }];

    await expect(updateTeamDetails("t1", data)).rejects.toThrow("A Dashboard viewer can't be a team admin");
    // Read with the memberships locked (FOR UPDATE), so a concurrent role change can't slip in between.
    const [query] = vi.mocked(lockedMemberships.queryRaw as () => unknown).mock.calls[0] as unknown as [
      { strings: string[]; values: unknown[] },
    ];
    expect(query.strings.join("?")).toMatch(/FOR UPDATE/);
    expect(query.values).toEqual(expect.arrayContaining(["org1", "u1"]));
    expect(prisma.team.update).not.toHaveBeenCalled();
    lockedMemberships.rows = [];
  });
  test("throws error if getTeamDetails returns null", async () => {
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce({
      id: "t1",
      organizationId: "org1",
      name: "Team 1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
    });
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce(null);
    await expect(updateTeamDetails("t1", data)).rejects.toThrow("Team with ID t1 not found");
  });
  test("throws error if user not in org membership", async () => {
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce({
      id: "t1",
      organizationId: "org1",
      name: "Team 1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
    });
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce({
      id: "t1",
      name: "Team 1",
      organizationId: "org1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
      teamUsers: [],
      workspaceTeams: [],
    } as Awaited<ReturnType<typeof prisma.team.findUnique>>);
    vi.mocked(prisma.membership.count).mockResolvedValueOnce(0);
    await expect(updateTeamDetails("t1", data)).rejects.toThrow(
      new TeamAssignmentOutsideOrganizationError("members")
    );
  });
  test("throws error if workspace not in org", async () => {
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce({
      id: "t1",
      organizationId: "org1",
      name: "Team 1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
    });
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce({
      id: "t1",
      name: "Team 1",
      organizationId: "org1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
      teamUsers: [],
      workspaceTeams: [],
    } as Awaited<ReturnType<typeof prisma.team.findUnique>>);
    vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.workspace.count).mockResolvedValueOnce(0);
    await expect(
      updateTeamDetails("t1", {
        name: "x",
        members: data.members,
        workspaces: [{ workspaceId: "p1", permission: "manage" }],
      })
    ).rejects.toThrow(new TeamAssignmentOutsideOrganizationError("workspaces"));
  });
  test("throws TeamNameTakenError when the rename hits another team's name", async () => {
    vi.mocked(prisma.team.findUnique)
      .mockResolvedValueOnce({
        id: "t1",
        organizationId: "org1",
        name: "Team 1",
        createdAt: new Date(),
        updatedAt: new Date(),
        dashboardLimited: false,
      })
      .mockResolvedValueOnce(mockTeamDetails);
    vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.workspace.count).mockResolvedValueOnce(1);
    vi.mocked(prisma.team.update).mockRejectedValueOnce(teamNameP2002());
    await expect(updateTeamDetails("t1", data)).rejects.toThrow(TeamNameTakenError);
  });
  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.team.findUnique).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("fail", { code: "P2002", clientVersion: "1.0.0" })
    );
    await expect(updateTeamDetails("t1", data)).rejects.toThrow(DatabaseError);
  });
});
