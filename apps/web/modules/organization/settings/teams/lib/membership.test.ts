import { beforeEach, describe, expect, test, vi } from "vitest";
import { mockDeep } from "vitest-mock-extended";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { DatabaseError, UnknownError, ValidationError } from "@formbricks/types/errors";
import type { TOrganizationRole } from "@formbricks/types/memberships";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { lockUserActiveState } from "@/lib/user/reactivation";
import { finishRevokedMcpGrants, revokeAllUserOAuthGrants } from "@/modules/auth/lib/mcp-grant-revocation";
import {
  deleteMembership,
  getMembersByOrganizationId,
  getMembershipByOrganizationId,
  getMembershipsByUserId,
} from "./membership";

vi.mock("@formbricks/database", () => ({
  prisma: {
    membership: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      delete: vi.fn(),
    },
    teamUser: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    invite: {
      updateMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));
vi.mock("@/lib/constants", () => ({ ITEMS_PER_PAGE: 2 }));
vi.mock("@/lib/utils/validate", () => ({ validateInputs: vi.fn() }));
vi.mock("react", () => ({ cache: <T>(fn: T) => fn }));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/lib/authzed/organization-membership", () => ({
  reconcileOrganizationMembership: vi.fn(),
}));
vi.mock("@/lib/authzed/team-workspace", () => ({
  reconcileTeamWorkspaceRelationships: vi.fn(),
}));
vi.mock("@/modules/auth/lib/mcp-grant-revocation", () => ({
  revokeAllUserOAuthGrants: vi.fn(),
  finishRevokedMcpGrants: vi.fn(),
}));
vi.mock("@/lib/user/reactivation", () => ({ lockUserActiveState: vi.fn() }));

const organizationId = "org-1";
/** The owner who removes the member: the actor of the ended grants' audit entries. */
const ACTOR_ID = "owner-1";
const userId = "user-1";
const teamId = "team-1";
const mockMember = {
  user: { name: "Test", email: "test@example.com", isActive: true, lastLoginAt: new Date("2026-09-01") },
  userId,
  organizationId,
  accepted: true,
  role: "member" as const,
};
const mockMembership = { userId, organizationId, role: "member" as const, accepted: true };
const mockTeamMembership = {
  userId,
  role: "contributor" as const,
  teamId,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("getMembershipByOrganizationId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("returns members", async () => {
    vi.mocked(prisma.membership.findMany).mockResolvedValue([mockMember]);
    const result = await getMembershipByOrganizationId(organizationId, 1);
    expect(result[0].userId).toBe(userId);
    expect(result[0].name).toBe("Test");
    expect(result[0].email).toBe("test@example.com");
    expect(result[0].isActive).toBe(true);
    expect(result[0].lastLoginAt).toEqual(new Date("2026-09-01"));
  });
  test("throws DatabaseError on prisma error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("db", {
      code: "P2002",
      clientVersion: "1.0.0",
    });
    vi.mocked(prisma.membership.findMany).mockRejectedValue(prismaError);
    await expect(getMembershipByOrganizationId(organizationId, 1)).rejects.toThrow(DatabaseError);
  });
  test("throws UnknownError on unknown error", async () => {
    vi.mocked(prisma.membership.findMany).mockRejectedValue({});
    await expect(getMembershipByOrganizationId(organizationId, 1)).rejects.toThrow(UnknownError);
  });
});

describe("deleteMembership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(async (transaction) => {
      if (typeof transaction !== "function") {
        throw new Error("Expected an interactive transaction");
      }

      return transaction(prisma);
    });
    vi.mocked(prisma.membership.delete).mockResolvedValue({ role: "member" } as never);
    vi.mocked(prisma.membership.findMany).mockResolvedValue([]);
  });
  test("deletes membership and returns deleted team memberships", async () => {
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([mockTeamMembership]);
    const result = await deleteMembership(userId, organizationId, ACTOR_ID);
    expect(result[0].teamId).toBe(teamId);
    // A removal can end the user's MCP grants, which may wait on a reconciling pass: the Revoke timeout.
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 35_000 });
    expect(prisma.teamUser.deleteMany).toHaveBeenCalledWith({
      where: {
        userId,
        team: {
          organizationId,
        },
      },
    });
    expect(prisma.membership.delete).toHaveBeenCalledWith({
      where: {
        userId_organizationId: {
          organizationId,
          userId,
        },
      },
    });
    expect(reconcileOrganizationMembership).toHaveBeenCalledWith(organizationId, userId);
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamMemberships: [{ teamId, userId }],
    });
  });
  test("projects the removal to SpiceDB before finishing the grants it ended", async () => {
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([mockTeamMembership]);

    await deleteMembership(userId, organizationId, ACTOR_ID);

    const finishedAt = vi.mocked(finishRevokedMcpGrants).mock.invocationCallOrder[0];
    expect(vi.mocked(reconcileOrganizationMembership).mock.invocationCallOrder[0]).toBeLessThan(finishedAt);
    expect(vi.mocked(reconcileTeamWorkspaceRelationships).mock.invocationCallOrder[0]).toBeLessThan(
      finishedAt
    );
  });

  const removeWithRoles = async (
    removedRole: TOrganizationRole,
    remainingRoles: readonly TOrganizationRole[]
  ) => {
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);
    vi.mocked(prisma.membership.findUnique).mockResolvedValue({ ...mockMember, role: removedRole });
    vi.mocked(prisma.membership.findMany, { partial: true, deep: true }).mockResolvedValue(
      remainingRoles.map((role) => ({ role }))
    );
    const grantAudits = [{ action: "deleted" as const, before: { id: "grant-1" }, after: null }];
    vi.mocked(revokeAllUserOAuthGrants, { partial: true, deep: true }).mockResolvedValue({ grantAudits });

    await deleteMembership(userId, organizationId, ACTOR_ID);

    // Decided under the user's row lock, so a removal from another organization at the same moment has
    // committed by then (proven in dashboard-viewer-oauth.integration.test.ts).
    expect(lockUserActiveState).toHaveBeenCalledWith(prisma, userId);
    return grantAudits;
  };

  const expectRemainingRolesReadUnderLock = () => {
    expect(lockUserActiveState).toHaveBeenCalledBefore(vi.mocked(prisma.membership.findMany));
    expect(prisma.membership.findMany).toHaveBeenCalledWith({
      where: { userId, organizationId: { not: organizationId } },
      select: { role: true },
    });
  };

  test("revokes OAuth grants before deleting the last non-viewer membership when viewers remain (S13)", async () => {
    const grantAudits = await removeWithRoles("member", ["dashboard_viewer"]);
    expectRemainingRolesReadUnderLock();
    expect(revokeAllUserOAuthGrants).toHaveBeenCalledWith(prisma, userId);
    expect(revokeAllUserOAuthGrants).toHaveBeenCalledBefore(vi.mocked(prisma.membership.delete));
    expect(finishRevokedMcpGrants).toHaveBeenCalledWith(grantAudits, { actorUserId: ACTOR_ID });
  });

  test.each([
    ["another non-viewer membership remains", ["dashboard_viewer", "owner"]],
    ["no membership remains", []],
  ] as const)("keeps OAuth grants when %s (S13)", async (_label, remainingRoles) => {
    await removeWithRoles("member", remainingRoles);
    expectRemainingRolesReadUnderLock();
    expect(revokeAllUserOAuthGrants).not.toHaveBeenCalled();
    expect(finishRevokedMcpGrants).toHaveBeenCalledWith([], { actorUserId: ACTOR_ID });
  });

  test("keeps OAuth grants when the removed membership was a Dashboard viewer (S13)", async () => {
    await removeWithRoles("dashboard_viewer", ["dashboard_viewer"]);
    expect(revokeAllUserOAuthGrants).not.toHaveBeenCalled();
    expect(finishRevokedMcpGrants).toHaveBeenCalledWith([], { actorUserId: ACTOR_ID });
  });

  test("audits only the grants the attempt that commits ended, when an earlier attempt is retried", async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError("deadlock", {
      code: PrismaErrorType.TransactionConflict,
      clientVersion: "1.0.0",
    });
    const rolledBack = [{ action: "deleted", before: { id: "grant-rolled-back" }, after: null }];
    const committed = [{ action: "deleted", before: { id: "grant-1" }, after: null }];
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);
    vi.mocked(prisma.membership.findUnique).mockResolvedValue({
      role: "member",
      user: { isActive: true, email: "member@example.com" },
    } as never);
    vi.mocked(prisma.membership.findMany).mockResolvedValue([{ role: "dashboard_viewer" }] as never);
    vi.mocked(revokeAllUserOAuthGrants)
      .mockResolvedValueOnce({ grantAudits: rolledBack } as never)
      .mockResolvedValueOnce({ grantAudits: committed } as never);
    // The first attempt runs to its end, then Postgres aborts it.
    vi.mocked(prisma.$transaction).mockImplementationOnce(async (transaction) => {
      await (transaction as (client: unknown) => Promise<unknown>)(prisma);
      throw conflict;
    });

    await deleteMembership(userId, organizationId, ACTOR_ID);

    expect(revokeAllUserOAuthGrants).toHaveBeenCalledTimes(2);
    expect(finishRevokedMcpGrants).toHaveBeenCalledTimes(1);
    expect(finishRevokedMcpGrants).toHaveBeenCalledWith(committed, { actorUserId: ACTOR_ID });
  });
  test("expires the pending invites the removed member sent or was sent in that organization", async () => {
    const now = new Date("2026-10-08T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    try {
      vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);
      vi.mocked(prisma.membership.findUnique).mockResolvedValue({
        role: "member",
        user: { isActive: true, email: "in_vitee@example.com" },
      } as never);

      await deleteMembership(userId, organizationId, ACTOR_ID);

      expect(prisma.invite.updateMany).toHaveBeenCalledWith({
        where: {
          organizationId,
          OR: [
            { creatorId: userId },
            // Escaped, or `_` would match any character (ENG-8359).
            { email: { equals: String.raw`in\_vitee@example.com`, mode: "insensitive" } },
          ],
          expiresAt: { gt: now },
        },
        data: { expiresAt: now },
      });
    } finally {
      vi.useRealTimers();
    }
  });
  test("retries a transaction conflict up to a successful attempt", async () => {
    const transactionConflict = new Prisma.PrismaClientKnownRequestError("transaction conflict", {
      code: PrismaErrorType.TransactionConflict,
      clientVersion: "1.0.0",
    });
    vi.mocked(prisma.$transaction).mockRejectedValueOnce(transactionConflict);
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([mockTeamMembership]);

    await expect(deleteMembership(userId, organizationId, ACTOR_ID)).resolves.toEqual([mockTeamMembership]);

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(reconcileOrganizationMembership).toHaveBeenCalledTimes(1);
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledTimes(1);
  });
  test("stops retrying a transaction conflict after three attempts", async () => {
    const transactionConflict = new Prisma.PrismaClientKnownRequestError("transaction conflict", {
      code: PrismaErrorType.TransactionConflict,
      clientVersion: "1.0.0",
    });
    vi.mocked(prisma.$transaction).mockRejectedValue(transactionConflict);

    await expect(deleteMembership(userId, organizationId, ACTOR_ID)).rejects.toThrow(DatabaseError);

    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
    expect(reconcileTeamWorkspaceRelationships).not.toHaveBeenCalled();
  });
  test("throws DatabaseError on prisma error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("db", {
      code: "P2002",
      clientVersion: "1.0.0",
    });
    vi.mocked(prisma.teamUser.findMany).mockRejectedValue(prismaError);
    await expect(deleteMembership(userId, organizationId, ACTOR_ID)).rejects.toThrow(DatabaseError);
  });
  test("throws original error on unknown error", async () => {
    vi.mocked(prisma.teamUser.findMany).mockRejectedValue(new Error("unknown failure"));
    await expect(deleteMembership(userId, organizationId, ACTOR_ID)).rejects.toThrowError("unknown failure");
  });

  // The last-owner guard used to be a cached count read in the action, before the delete's transaction,
  // so two owners removed at once could both pass it.
  describe("last-owner guard", () => {
    const owner = (isActive: boolean) => ({
      role: "owner" as const,
      user: { isActive, email: "owner@example.com" },
    });

    test("refuses to delete the only active owner, reading the count inside the transaction", async () => {
      // A transaction client of its own, so a guard read outside the transaction would miss these.
      const tx = mockDeep<Prisma.TransactionClient>({
        membership: {
          findUnique: vi.fn().mockResolvedValue(owner(true)),
          count: vi.fn().mockResolvedValue(1),
          delete: vi.fn(),
        },
        teamUser: { findMany: vi.fn(), deleteMany: vi.fn() },
        invite: { updateMany: vi.fn() },
        $queryRaw: vi.fn(),
      });
      vi.mocked(prisma.$transaction).mockImplementation((transaction) => transaction(tx));

      await expect(deleteMembership(userId, organizationId, ACTOR_ID)).rejects.toThrow(ValidationError);

      expect(prisma.membership.count).not.toHaveBeenCalled();
      expect(tx.membership.delete).not.toHaveBeenCalled();
      expect(tx.membership.count).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ organizationId, role: "owner" }) })
      );
      // The owners are locked before the target and the count are read, so a concurrent owner change has
      // committed by then (proven against real Postgres in last-owner-race.integration.test.ts).
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.membership.findUnique.mock.invocationCallOrder[0]
      );
      expect(prisma.membership.delete).not.toHaveBeenCalled();
      expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
    });

    test("deletes an owner while another active owner remains", async () => {
      vi.mocked(prisma.membership.findUnique).mockResolvedValue(owner(true) as never);
      vi.mocked(prisma.membership.count).mockResolvedValue(2);
      vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);

      await expect(deleteMembership(userId, organizationId, ACTOR_ID)).resolves.toEqual([]);
      expect(prisma.membership.delete).toHaveBeenCalled();
    });

    test("deletes a deactivated owner when the one active owner is someone else", async () => {
      vi.mocked(prisma.membership.findUnique).mockResolvedValue(owner(false) as never);
      vi.mocked(prisma.membership.count).mockResolvedValue(1);
      vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);

      await expect(deleteMembership(userId, organizationId, ACTOR_ID)).resolves.toEqual([]);
      expect(prisma.membership.delete).toHaveBeenCalled();
    });

    test("retries a conflict raised by the owner count, instead of wrapping it", async () => {
      const conflict = new Prisma.PrismaClientKnownRequestError("conflict", {
        code: PrismaErrorType.TransactionConflict,
        clientVersion: "1.0.0",
      });
      vi.mocked(prisma.membership.findUnique).mockResolvedValue(owner(true) as never);
      vi.mocked(prisma.membership.count).mockRejectedValueOnce(conflict).mockResolvedValueOnce(2);
      vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);

      await expect(deleteMembership(userId, organizationId, ACTOR_ID)).resolves.toEqual([]);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });

    test("does not count owners when removing a non-owner", async () => {
      vi.mocked(prisma.membership.findUnique).mockResolvedValue({
        role: "member",
        user: { isActive: true, email: "member@example.com" },
      } as never);
      vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);

      await deleteMembership(userId, organizationId, ACTOR_ID);
      expect(prisma.membership.count).not.toHaveBeenCalled();
    });
  });
});

describe("getMembershipsByUserId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("returns memberships", async () => {
    vi.mocked(prisma.membership.findMany).mockResolvedValue([mockMembership]);
    const result = await getMembershipsByUserId(userId, 1);
    expect(result[0].userId).toBe(userId);
    expect(result[0].organizationId).toBe(organizationId);
  });
  test("throws DatabaseError on prisma error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("db", {
      code: "P2002",
      clientVersion: "1.0.0",
    });
    vi.mocked(prisma.membership.findMany).mockRejectedValue(prismaError);
    await expect(getMembershipsByUserId(userId, 1)).rejects.toThrow(DatabaseError);
  });

  test("throws UnknownError on unknown error", async () => {
    vi.mocked(prisma.membership.findMany).mockRejectedValue(new Error("unknown"));
    await expect(getMembershipsByUserId(userId, 1)).rejects.toThrow(Error);
  });
});

describe("getMembersByOrganizationId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  test("returns members", async () => {
    vi.mocked(prisma.membership.findMany).mockResolvedValue([
      { user: { name: "Test" }, role: "member", userId },
    ] as unknown as Awaited<ReturnType<typeof prisma.membership.findMany>>);
    const result = await getMembersByOrganizationId(organizationId);
    expect(result[0].id).toBe(userId);
    expect(result[0].name).toBe("Test");
    expect(result[0].role).toBe("member");
  });
  test("throws DatabaseError on prisma error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("db", {
      code: "P2002",
      clientVersion: "1.0.0",
    });
    vi.mocked(prisma.membership.findMany).mockRejectedValue(prismaError);
    await expect(getMembersByOrganizationId(organizationId)).rejects.toThrow(DatabaseError);
  });
  test("throws original on unknown error", async () => {
    vi.mocked(prisma.membership.findMany).mockRejectedValue(new Error("unknown"));
    await expect(getMembersByOrganizationId(organizationId)).rejects.toThrow(Error);
  });
});
