import { mockTeamDetails, mockUserTeams, teamNameP2002 } from "./__mocks__/team-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { TeamNameTakenError } from "@/modules/ee/teams/team-list/lib/errors";
import {
  createTeam,
  deleteTeam,
  getOtherTeams,
  getTeamDetails,
  getTeams,
  getTeamsByOrganizationId,
  getUserTeams,
} from "./team";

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
