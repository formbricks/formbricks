import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { TeamDashboardLimitsInvalidError } from "@/modules/ee/dashboard-access/lib/team-dashboard-limits";
import {
  TeamAssignmentOutsideOrganizationError,
  TeamNameTakenError,
} from "@/modules/ee/teams/team-list/lib/errors";
import { TTeamSettingsFormSchema } from "@/modules/ee/teams/team-list/types/team";
import {
  createTeam,
  deleteTeam,
  getOtherTeams,
  getTeamDetails,
  getTeams,
  getTeamsByOrganizationId,
  getUserTeams,
  updateTeamDetails,
} from "./team";

/** What `@prisma/adapter-pg` 7.10+ raises when `@@unique([organizationId, name])` refuses a write. */
const teamNameP2002 = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "7.10.0",
    meta: {
      modelName: "Team",
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: {
          kind: "UniqueConstraintViolation",
          originalCode: "23505",
          constraint: { index: "Team_organizationId_name_key" },
          table: "Team",
        },
      },
    },
  });

const dashboardLimits = vi.hoisted(() => ({ replaceInTransaction: vi.fn() }));

vi.mock("@/modules/ee/dashboard-access/lib/team-dashboard-limits", async (importActual) => ({
  ...(await importActual<typeof import("@/modules/ee/dashboard-access/lib/team-dashboard-limits")>()),
  replaceTeamDashboardLimitsInTransaction: dashboardLimits.replaceInTransaction,
}));

const lockedMemberships = vi.hoisted(() => ({
  rows: [] as Array<{ role: string }>,
  queryRaw: undefined as unknown,
}));

vi.mock("@formbricks/database", () => {
  const queryRaw = vi.fn(() => Promise.resolve(lockedMemberships.rows));
  lockedMemberships.queryRaw = queryRaw;
  const prisma = {
    // The admin check and the write share one transaction (C10): the tx locks the admins' memberships.
    $transaction: vi.fn((callback: (tx: unknown) => Promise<unknown>) =>
      callback({ $queryRaw: queryRaw, team: prisma.team })
    ),
    team: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    teamUser: {
      findMany: vi.fn(),
    },
    membership: { findUnique: vi.fn(), count: vi.fn() },
    workspace: { count: vi.fn() },
  };
  return { prisma };
});

vi.mock("@/lib/authzed/team-workspace", () => ({
  reconcileTeamWorkspaceRelationships: vi.fn(),
}));

const mockTeams = [
  {
    id: "t1",
    name: "Team 1",
    organizationId: "org1",
    createdAt: new Date(),
    updatedAt: new Date(),
    dashboardLimited: false,
  },
  {
    id: "t2",
    name: "Team 2",
    organizationId: "org1",
    createdAt: new Date(),
    updatedAt: new Date(),
    dashboardLimited: false,
  },
];
const mockUserTeams = [
  {
    id: "t1",
    name: "Team 1",
    organizationId: "org1",
    createdAt: new Date(),
    updatedAt: new Date(),
    dashboardLimited: false,
    teamUsers: [{ role: "admin" }],
    _count: { teamUsers: 2 },
  },
];
const mockOtherTeams = [
  {
    id: "t2",
    name: "Team 2",
    organizationId: "org1",
    createdAt: new Date(),
    updatedAt: new Date(),
    dashboardLimited: false,
    _count: { teamUsers: 3 },
  },
];
const mockMembership = {
  userId: "u1",
  accepted: true,
  role: "owner" as const,
  organizationId: "org1",
};
const mockTeamDetails = {
  id: "t1",
  name: "Team 1",
  organizationId: "org1",
  createdAt: new Date(),
  updatedAt: new Date(),
  dashboardLimited: false,
  teamUsers: [
    { userId: "u1", role: "admin", user: { name: "User 1" } },
    { userId: "u2", role: "member", user: { name: "User 2" } },
  ],
  workspaceTeams: [{ workspaceId: "p1", workspace: { name: "Workspace 1" }, permission: "manage" }],
};

describe("getTeamsByOrganizationId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("returns mapped teams", async () => {
    vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockTeams);
    const result = await getTeamsByOrganizationId("org1");
    expect(result).toEqual([
      { id: "t1", name: "Team 1" },
      { id: "t2", name: "Team 2" },
    ]);
  });
  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.team.findMany).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("fail", { code: "P2002", clientVersion: "1.0.0" })
    );
    await expect(getTeamsByOrganizationId("org1")).rejects.toThrow(DatabaseError);
  });
});

describe("getUserTeams", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("returns mapped user teams", async () => {
    vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockUserTeams);

    const result = await getUserTeams("u1", "org1");
    expect(result).toEqual([{ id: "t1", name: "Team 1", userRole: "admin", memberCount: 2 }]);
  });
  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.team.findMany).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("fail", { code: "P2002", clientVersion: "1.0.0" })
    );
    await expect(getUserTeams("u1", "org1")).rejects.toThrow(DatabaseError);
  });
});

describe("getOtherTeams", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("returns mapped other teams", async () => {
    vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockOtherTeams);
    const result = await getOtherTeams("u1", "org1");
    expect(result).toEqual([{ id: "t2", name: "Team 2", memberCount: 3 }]);
  });
  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.team.findMany).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("fail", { code: "P2002", clientVersion: "1.0.0" })
    );
    await expect(getOtherTeams("u1", "org1")).rejects.toThrow(DatabaseError);
  });
});

describe("getTeams", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("returns userTeams and otherTeams", async () => {
    vi.mocked(prisma.membership.findUnique).mockResolvedValueOnce(mockMembership);
    vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockUserTeams);
    vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockOtherTeams);
    const result = await getTeams("u1", "org1");
    expect(result).toEqual({
      userTeams: [{ id: "t1", name: "Team 1", userRole: "admin", memberCount: 2 }],
      otherTeams: [{ id: "t2", name: "Team 2", memberCount: 3 }],
    });
  });
  test("throws ResourceNotFoundError if membership not found", async () => {
    vi.mocked(prisma.membership.findUnique).mockResolvedValueOnce(null);
    await expect(getTeams("u1", "org1")).rejects.toThrow(ResourceNotFoundError);
  });
});

describe("createTeam", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("creates and returns team id", async () => {
    vi.mocked(prisma.team.findFirst).mockResolvedValueOnce(null);
    vi.mocked(prisma.team.create).mockResolvedValueOnce({
      id: "t1",
      name: "Team 1",
      organizationId: "org1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
    });
    const result = await createTeam("org1", "Team 1");
    expect(result).toBe("t1");
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({ teamIds: ["t1"] });
  });
  test("throws TeamNameTakenError if team exists", async () => {
    vi.mocked(prisma.team.findFirst).mockResolvedValueOnce({
      id: "t1",
      name: "Team 1",
      organizationId: "org1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
    });
    await expect(createTeam("org1", "Team 1")).rejects.toThrow(TeamNameTakenError);
  });
  // The existence check reads before it writes: a concurrent create of the same name reaches the
  // constraint instead, and must be the same refusal, not a DatabaseError.
  test("throws TeamNameTakenError when the name constraint refuses the create", async () => {
    vi.mocked(prisma.team.findFirst).mockResolvedValueOnce(null);
    vi.mocked(prisma.team.create).mockRejectedValueOnce(teamNameP2002());
    await expect(createTeam("org1", "Team 1")).rejects.toThrow(TeamNameTakenError);
  });
  test("throws InvalidInputError if name too short", async () => {
    vi.mocked(prisma.team.findFirst).mockResolvedValueOnce(null);
    await expect(createTeam("org1", "")).rejects.toThrow(InvalidInputError);
  });
  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.team.findFirst).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("fail", { code: "P2002", clientVersion: "1.0.0" })
    );
    await expect(createTeam("org1", "Team 1")).rejects.toThrow(DatabaseError);
  });
});

describe("getTeamDetails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("returns mapped team details", async () => {
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce(mockTeamDetails);
    const result = await getTeamDetails("t1");
    expect(result).toEqual({
      id: "t1",
      name: "Team 1",
      organizationId: "org1",
      members: [
        { userId: "u1", name: "User 1", role: "admin" },
        { userId: "u2", name: "User 2", role: "member" },
      ],
      workspaces: [{ workspaceId: "p1", workspaceName: "Workspace 1", permission: "manage" }],
    });
  });
  test("returns null if team not found", async () => {
    vi.mocked(prisma.team.findUnique).mockResolvedValueOnce(null);
    const result = await getTeamDetails("t1");
    expect(result).toBeNull();
  });
  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.team.findUnique).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("fail", { code: "P2002", clientVersion: "1.0.0" })
    );
    await expect(getTeamDetails("t1")).rejects.toThrow(DatabaseError);
  });
});

describe("deleteTeam", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("deletes team and revalidates caches", async () => {
    const mockTeam = {
      id: "t1",
      organizationId: "org1",
      name: "Team 1",
      createdAt: new Date(),
      updatedAt: new Date(),
      dashboardLimited: false,
      workspaceTeams: [{ workspaceId: "p1" }],
    };
    vi.mocked(prisma.team.delete).mockResolvedValueOnce(mockTeam);
    const result = await deleteTeam("t1");
    expect(result).toBe(true);
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({ teamIds: ["t1"] });
  });
  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.team.delete).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("fail", { code: "P2002", clientVersion: "1.0.0" })
    );
    await expect(deleteTeam("t1")).rejects.toThrow(DatabaseError);
  });
});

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
