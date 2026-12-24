import { lockedAccount, mockUser, runInTransaction, targetMembership } from "./__mocks__/users-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { lockUserActiveState, reactivateLockedUser } from "@/lib/user/reactivation";
import { createUser, updateUser } from "../users";

describe("Users Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("updateUser deactivating an owner", () => {
    const owner = { ...mockUser, memberships: [{ organizationId: "org456", role: "owner" }], teamUsers: [] };

    test("blocks deactivating the organization's last active owner", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(owner as never);
      lockedAccount();
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);

      const result = await updateUser({ email: mockUser.email, isActive: false }, "org456");

      expect(result).toEqual({
        ok: false,
        error: {
          type: "conflict",
          details: [{ field: "isActive", issue: "Cannot remove the last owner of the organization" }],
        },
      });
      expect(prisma.membership.count).toHaveBeenCalledWith({
        where: { organizationId: "org456", role: "owner", user: { isActive: true } },
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
    });

    test("allows deactivating an owner when the organization has another active owner", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(owner as never);
      lockedAccount();
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(2);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...owner, isActive: false } as never);

      const result = await updateUser({ email: mockUser.email, isActive: false }, "org456");

      expect(result).toMatchObject({ ok: true, data: { isActive: false, role: "owner" } });
    });

    test("skips the owner count when the owner is already inactive under the lock", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(owner as never);
      lockedAccount({ isActive: false });
      targetMembership("owner", false);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...owner, isActive: false } as never);

      const result = await updateUser({ email: mockUser.email, isActive: false }, "org456");

      expect(result.ok).toBe(true);
      expect(prisma.membership.count).not.toHaveBeenCalled();
    });

    test("does not count owners when deactivating a non-owner", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({
        ...mockUser,
        memberships: [{ organizationId: "org456", role: "member" }],
        teamUsers: [],
      } as never);
      lockedAccount();
      targetMembership("member");
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, isActive: false } as never);

      const result = await updateUser({ email: mockUser.email, isActive: false }, "org456");

      expect(result.ok).toBe(true);
      expect(prisma.membership.count).not.toHaveBeenCalled();
    });

    test("reports the last owner before the other-organizations rule when both apply", async () => {
      // The owner check runs first, under the owners' lock and before the user row's, so it wins.
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(owner as never);
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);
      lockedAccount({ otherOrganizations: ["org789"] });

      const result = await updateUser({ email: mockUser.email, isActive: false }, "org456");

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: "conflict",
          details: [{ field: "isActive", issue: "Cannot remove the last owner of the organization" }],
        },
      });
      expect(lockUserActiveState).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    test("answers a deadlock that outlasts every retry with a 500, without writing", async () => {
      const deadlock = new Prisma.PrismaClientKnownRequestError("deadlock", {
        code: PrismaErrorType.TransactionConflict,
        clientVersion: "1.0.0",
      });
      // Once per attempt, so nothing carries over to the next test if an assertion below fails.
      vi.mocked(prisma.$transaction)
        .mockRejectedValueOnce(deadlock)
        .mockRejectedValueOnce(deadlock)
        .mockRejectedValueOnce(deadlock);
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(owner as never);

      const result = await updateUser({ email: mockUser.email, isActive: false }, "org456");

      expect(result).toMatchObject({ ok: false, error: { type: "internal_server_error" } });
      expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    });
  });

  describe("updateUser reactivating a user", () => {
    const inactiveUser = { ...mockUser, isActive: false, teamUsers: [] };
    const lookup = (user: typeof inactiveUser) =>
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(user as never);

    test("turns an inactive account back on through the shared reactivation, in the same transaction", async () => {
      runInTransaction();
      lookup(inactiveUser);
      lockedAccount({ isActive: false });
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, isActive: true } as never);

      const result = await updateUser({ email: mockUser.email, isActive: true }, "org456");

      expect(result.ok).toBe(true);
      // Decided under the user row's lock, then the clock restarts and the members notices go, so the
      // sweep doesn't deactivate them again the next night without a warning.
      expect(lockUserActiveState).toHaveBeenCalledWith(prisma, mockUser.id);
      expect(reactivateLockedUser).toHaveBeenCalledWith(prisma, mockUser.id);
      expect(vi.mocked(reactivateLockedUser).mock.invocationCallOrder[0]).toBeGreaterThan(
        vi.mocked(prisma.user.update).mock.invocationCallOrder[0]
      );
    });

    test("restarts nothing for an account that is already active under the lock", async () => {
      runInTransaction();
      lookup(inactiveUser);
      lockedAccount({ isActive: true });
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, isActive: true } as never);

      await expect(updateUser({ email: mockUser.email, isActive: true }, "org456")).resolves.toMatchObject({
        ok: true,
      });
      expect(reactivateLockedUser).not.toHaveBeenCalled();
    });

    test("never reactivates for any other update", async () => {
      runInTransaction();
      lookup(inactiveUser);
      lockedAccount({ isActive: false });
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, isActive: false } as never);

      await updateUser({ email: mockUser.email, isActive: false }, "org456");

      expect(reactivateLockedUser).not.toHaveBeenCalled();
    });
  });

  describe("updateUser on a user who also belongs to other organizations", () => {
    // Locking the account takes the user's row, which a Revoke or a bulk end of the user's MCP grants can
    // hold while it waits behind a reconciling pass: that transaction allows Revoke's timeout.
    test("locks the account on Revoke's transaction timeout", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ ...mockUser, teamUsers: [] } as never);
      lockedAccount({ otherOrganizations: ["org789"] });

      await updateUser({ email: mockUser.email, isActive: false, name: "Other" }, "org456");

      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 35_000 });
    });

    // A role-only change still updates the user's row, so it waits behind the same Revoke.
    test("gives a role-only change Revoke's transaction timeout too", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ ...mockUser, teamUsers: [] } as never);
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(2);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({
        ...mockUser,
        memberships: [{ organizationId: "org456", role: "member" }],
      } as never);

      await updateUser({ email: mockUser.email, role: "member" }, "org456");

      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 35_000 });
    });

    test("decides under the user row's lock, counting only other organizations' memberships", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ ...mockUser, teamUsers: [] } as never);
      lockedAccount({ otherOrganizations: ["org789"] });

      const result = await updateUser({ email: mockUser.email, isActive: false, name: "Other" }, "org456");

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: "conflict",
          details: [{ field: "isActive" }, { field: "name" }],
        },
      });
      expect(lockUserActiveState).toHaveBeenCalledWith(prisma, mockUser.id);
      expect(vi.mocked(lockUserActiveState).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prisma.user.findUniqueOrThrow).mock.invocationCallOrder[0]
      );
      expect(prisma.user.findUniqueOrThrow).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockUser.id },
          select: expect.objectContaining({
            memberships: expect.objectContaining({ where: { organizationId: { not: "org456" } } }),
          }),
        })
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
    });

    test("demotes an owner and changes their account fields in one transaction, owners locked first", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({
        ...mockUser,
        memberships: [{ organizationId: "org456", role: "owner" }],
        teamUsers: [],
      } as never);
      lockedAccount();
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(2);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({
        ...mockUser,
        name: "Renamed",
        memberships: [{ organizationId: "org456", role: "member" }],
      } as never);

      const result = await updateUser({ email: mockUser.email, role: "member", name: "Renamed" }, "org456");

      expect(result.ok).toBe(true);
      // Owners before the user row, the order the data retention members sweep takes them in, so the
      // two cannot deadlock.
      expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(lockUserActiveState).mock.invocationCallOrder[0]
      );
      expect(lockUserActiveState).toHaveBeenCalledWith(prisma, mockUser.id);
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
    });

    test("lets the stored values through unchanged", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ ...mockUser, teamUsers: [] } as never);
      lockedAccount({ otherOrganizations: ["org789"] });
      vi.mocked(prisma.user.update).mockResolvedValueOnce(mockUser as never);

      const result = await updateUser(
        { email: mockUser.email, isActive: true, name: mockUser.name, role: "member" },
        "org456"
      );

      expect(result.ok).toBe(true);
    });
  });

  describe("createUser with teams", () => {
    test("creates user with existing teams", async () => {
      vi.mocked(prisma.team.findMany).mockResolvedValueOnce([
        { id: "team123", name: "MyTeam" },
      ] as unknown as Awaited<ReturnType<typeof prisma.team.findMany>>);
      vi.mocked(prisma.user.create).mockResolvedValueOnce({
        ...mockUser,
        teamUsers: [{ team: { id: "team123", name: "MyTeam" } }],
      } as unknown as Awaited<ReturnType<typeof prisma.user.create>>);

      const result = await createUser(
        { name: "Test", email: "team@example.com", role: "manager", teams: ["MyTeam"], isActive: true },
        "org456"
      );

      expect(prisma.user.create).toHaveBeenCalled();
      expect(result.ok).toBe(true);
    });
  });

  describe("updateUser with team changes", () => {
    test("removes a team and adds new team", async () => {
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({
        ...mockUser,
        teamUsers: [{ team: { id: "team123", name: "OldTeam" } }],
      } as unknown as Awaited<ReturnType<typeof prisma.user.findFirst>>);
      vi.mocked(prisma.team.findMany).mockResolvedValueOnce([
        { id: "team456", name: "NewTeam" },
      ] as unknown as Awaited<ReturnType<typeof prisma.team.findMany>>);
      runInTransaction();
      lockedAccount();
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, name: "Updated Name" } as never);

      const result = await updateUser(
        { email: mockUser.email, name: "Updated Name", teams: ["NewTeam"] },
        "org456"
      );

      expect(prisma.user.findFirst).toHaveBeenCalled();
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.teams).toContain("NewTeam");
        expect(result.data.name).toBe("Updated Name");
      }
    });
  });
});
