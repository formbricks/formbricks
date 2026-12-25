import { vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";

/** What `@prisma/adapter-pg` 7.10+ raises when `@@unique([organizationId, name])` refuses a write. */
export const teamNameP2002 = () =>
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
export const mockUserTeams = [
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
export const mockTeamDetails = {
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

export { dashboardLimits, lockedMemberships };
