import { lockedAccount, mockUser, runInTransaction, targetMembership } from "./__mocks__/users-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma, type Team } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { TGetUsersFilter } from "@/modules/api/v2/organizations/[organizationId]/users/types/users";
import { createUser, getUsers, updateUser } from "../users";

type TExistingTeam = Pick<Team, "id" | "name">;

/** The columns every query here selects: the response's, and the membership in this organization. */
const expectedApiUserSelect = (organizationId: string) => ({
  id: true,
  createdAt: true,
  updatedAt: true,
  email: true,
  name: true,
  lastLoginAt: true,
  isActive: true,
  memberships: { where: { organizationId }, select: { role: true } },
});

const expectedTeamUsersSelect = (organizationId: string) => ({
  where: { team: { organizationId } },
  select: { team: { select: { id: true, name: true } } },
  orderBy: { team: { name: "asc" } },
});

describe("Users Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getUsers", () => {
    test("returns users with meta on success", async () => {
      const usersArray = [mockUser];
      vi.mocked(prisma.$transaction).mockResolvedValueOnce([usersArray, usersArray.length]);
      const result = await getUsers("org456", { limit: 10, skip: 0 } as TGetUsersFilter);
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.data).toStrictEqual([
          {
            id: mockUser.id,
            email: mockUser.email,
            name: mockUser.name,
            lastLoginAt: expect.any(Date),
            isActive: true,
            role: mockUser.role,
            teams: ["Test Team"],
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
        ]);
        expect(result.data.data[0]).not.toHaveProperty("password");
        expect(result.data.data[0]).not.toHaveProperty("twoFactorSecret");
        expect(result.data.data[0]).not.toHaveProperty("backupCodes");
        expect(result.data.data[0]).not.toHaveProperty("identityProviderAccountId");
      }
    });

    test("selects only this organization's teams and membership, and no credentials (ENG-6698)", async () => {
      vi.mocked(prisma.$transaction).mockResolvedValueOnce([[mockUser], 1]);
      await getUsers("org456", { limit: 10, skip: 0 } as TGetUsersFilter);

      const args = vi.mocked(prisma.user.findMany).mock.calls[0]?.[0];
      expect(args).not.toHaveProperty("include");
      expect(args?.select).toStrictEqual({
        ...expectedApiUserSelect("org456"),
        teamUsers: expectedTeamUsersSelect("org456"),
      });
    });

    test("reports the role from the membership the query returns", async () => {
      vi.mocked(prisma.$transaction).mockResolvedValueOnce([
        [{ ...mockUser, memberships: [{ role: "manager" }], teamUsers: [] }],
        1,
      ]);
      const result = await getUsers("org456", { limit: 10, skip: 0 } as TGetUsersFilter);
      expect(result.ok && result.data.data[0]).toMatchObject({ role: "manager", teams: [] });
    });

    test("returns internal_server_error if prisma fails", async () => {
      vi.mocked(prisma.$transaction).mockRejectedValueOnce(new Error("Transaction error"));
      const result = await getUsers("org456", { limit: 10, skip: 0 } as TGetUsersFilter);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.type).toBe("internal_server_error");
      }
    });
  });

  describe("createUser", () => {
    test("creates user and revalidates caches", async () => {
      const existingTeams = [{ id: "team123", name: "Test Team" }] satisfies TExistingTeam[];

      vi.mocked(prisma.team.findMany).mockResolvedValueOnce(existingTeams as never);
      vi.mocked(prisma.user.create, { partial: true }).mockResolvedValueOnce(mockUser);
      const result = await createUser(
        { name: "Test User", email: "test@example.com", role: "member", teams: ["Test Team"] },
        "org456"
      );
      const createArgs = vi.mocked(prisma.user.create).mock.calls[0]?.[0];
      expect(createArgs).not.toHaveProperty("include");
      expect(createArgs?.select).toStrictEqual(expectedApiUserSelect("org456"));
      expect(prisma.team.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { name: { in: ["Test Team"] }, organizationId: "org456" },
          orderBy: { name: "asc" },
        })
      );
      expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org456", mockUser.id);
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
        teamMemberships: [{ teamId: "team123", userId: mockUser.id }],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.id).toBe(mockUser.id);
        expect(result.data).not.toHaveProperty("password");
        expect(result.data).not.toHaveProperty("twoFactorSecret");
        expect(result.data).not.toHaveProperty("backupCodes");
        expect(result.data).not.toHaveProperty("identityProviderAccountId");
      }
    });

    test("returns internal_server_error if creation fails", async () => {
      vi.mocked(prisma.user.create).mockRejectedValueOnce(new Error("Create error"));
      const result = await createUser({ name: "fail", email: "fail@example.com", role: "manager" }, "org456");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.type).toBe("internal_server_error");
      }
    });

    test("returns conflict error if user with email already exists", async () => {
      // Real Prisma 7 + adapter-pg P2002 shape: NO meta.target; columns nested under
      // driverAdapterError.cause.constraint.fields. This is the shape that shipped the 500 bug.
      vi.mocked(prisma.user.create).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: PrismaErrorType.UniqueConstraintViolation,
          clientVersion: "1.0.0",
          meta: {
            modelName: "User",
            driverAdapterError: {
              name: "DriverAdapterError",
              cause: { kind: "UniqueConstraintViolation", constraint: { fields: ["email"] } },
            },
          },
        })
      );
      const result = await createUser(
        { name: "Duplicate", email: "test@example.com", role: "member" },
        "org456"
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.type).toBe("conflict");
        expect(result.error.details).toEqual([
          { field: "email", issue: "A user with this email already exists" },
        ]);
      }
    });

    test("maps a driver-adapter P2002 with no recoverable fields to conflict, never 500 (ENG-1801)", async () => {
      // Degrade-safe: even when neither meta.target nor constraint.fields is present, a P2002 on
      // this create (email is the only unique key) must return 409, not fall through to a 500.
      vi.mocked(prisma.user.create).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: PrismaErrorType.UniqueConstraintViolation,
          clientVersion: "1.0.0",
          meta: { modelName: "User", driverAdapterError: { cause: { kind: "UniqueConstraintViolation" } } },
        })
      );
      const result = await createUser(
        { name: "Duplicate", email: "test@example.com", role: "member" },
        "org456"
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.type).toBe("conflict");
      }
    });
  });

  describe("updateUser", () => {
    test("updates user and revalidates caches", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst, { partial: true }).mockResolvedValueOnce(mockUser);
      lockedAccount();
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, name: "Updated User" } as never);
      const result = await updateUser({ email: mockUser.email, name: "Updated User" }, "org456");
      expect(prisma.user.findFirst).toHaveBeenCalled();
      expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org456", mockUser.id);
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
        teamMemberships: [{ teamId: "team123", userId: mockUser.id }],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.name).toBe("Updated User");
        expect(result.data).not.toHaveProperty("password");
        expect(result.data).not.toHaveProperty("twoFactorSecret");
        expect(result.data).not.toHaveProperty("backupCodes");
        expect(result.data).not.toHaveProperty("identityProviderAccountId");
      }
    });

    test("returns not_found if user doesn't exist", async () => {
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(null);
      const result = await updateUser({ email: "unknown@example.com" }, "org456");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.type).toBe("not_found");
      }
    });

    test("scopes the lookup to a membership in the authenticated organization", async () => {
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(null);

      const result = await updateUser(
        { email: "outsider@example.com", isActive: false, teams: [] },
        "org456"
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.type).toBe("not_found");
      }

      // The lookup MUST filter by both email and an organization membership; otherwise a
      // caller could mutate a user that belongs only to another organization.
      const lookupArgs = vi.mocked(prisma.user.findFirst).mock.calls[0]?.[0];
      expect(lookupArgs?.where).toEqual({
        email: "outsider@example.com",
        memberships: { some: { organizationId: "org456" } },
      });
      // No write should happen when the user is not in the caller's organization.
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    test("only loads teamUsers for the authenticated organization", async () => {
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({
        ...mockUser,
        teamUsers: [],
      } as unknown as Awaited<ReturnType<typeof prisma.user.findFirst>>);
      vi.mocked(prisma.team.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.$transaction).mockResolvedValueOnce([{ ...mockUser, name: mockUser.name }]);

      await updateUser({ email: mockUser.email, teams: [] }, "org456");

      const lookupArgs = vi.mocked(prisma.user.findFirst).mock.calls[0]?.[0];
      expect(lookupArgs).not.toHaveProperty("include");
      expect(lookupArgs?.select).toStrictEqual({ id: true, teamUsers: expectedTeamUsersSelect("org456") });
      // This request takes the batched `$transaction` path; its write selects the same columns.
      const updateArgs = vi.mocked(prisma.user.update).mock.calls[0]?.[0];
      expect(updateArgs).not.toHaveProperty("include");
      expect(updateArgs?.select).toStrictEqual(expectedApiUserSelect("org456"));
    });

    test("writes the user selecting only this organization's membership, and no credentials", async () => {
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({
        ...mockUser,
        teamUsers: [],
      } as unknown as Awaited<ReturnType<typeof prisma.user.findFirst>>);
      runInTransaction();
      lockedAccount();
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, name: "Renamed" } as never);

      await updateUser({ email: mockUser.email, name: "Renamed" }, "org456");

      const updateArgs = vi.mocked(prisma.user.update).mock.calls[0]?.[0];
      expect(updateArgs).not.toHaveProperty("include");
      expect(updateArgs?.select).toStrictEqual(expectedApiUserSelect("org456"));
    });

    test("updates the user by id rather than email", async () => {
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({
        ...mockUser,
        teamUsers: [],
      } as unknown as Awaited<ReturnType<typeof prisma.user.findFirst>>);
      runInTransaction();
      lockedAccount();
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, name: "Renamed" } as never);

      await updateUser({ email: mockUser.email, name: "Renamed" }, "org456");

      // Find the user.update call inside the transaction args.
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: mockUser.id } })
      );
      // The email it was found by is never written back: it is the account's, not this organization's.
      expect(vi.mocked(prisma.user.update).mock.calls[0][0].data).not.toHaveProperty("email");
    });

    test("returns internal_server_error if update fails", async () => {
      vi.mocked(prisma.user.findFirst, { partial: true }).mockResolvedValueOnce(mockUser);
      vi.mocked(prisma.$transaction).mockRejectedValueOnce(new Error("Update error"));
      const result = await updateUser({ email: mockUser.email }, "org456");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.type).toBe("internal_server_error");
      }
    });

    test("blocks demoting the organization's last owner", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ ...mockUser, teamUsers: [] } as never);
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);

      const result = await updateUser({ email: mockUser.email, role: "member" }, "org456");

      expect(result).toEqual({
        ok: false,
        error: {
          type: "conflict",
          details: [{ field: "role", issue: "Cannot remove the last owner of the organization" }],
        },
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    test("allows demoting an owner when the organization has another owner", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ ...mockUser, teamUsers: [] } as never);
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(2);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({
        ...mockUser,
        memberships: [{ organizationId: "org456", role: "member" }],
      } as never);

      const result = await updateUser({ email: mockUser.email, role: "member" }, "org456");

      expect(result).toMatchObject({ ok: true, data: { role: "member" } });
    });

    test("allows demoting an already-inactive owner without checking the owner count", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({
        ...mockUser,
        isActive: false,
        teamUsers: [],
      } as never);
      targetMembership("owner", false);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({
        ...mockUser,
        isActive: false,
        memberships: [{ organizationId: "org456", role: "member" }],
      } as never);

      const result = await updateUser({ email: mockUser.email, role: "member" }, "org456");

      expect(result.ok).toBe(true);
      expect(prisma.membership.count).not.toHaveBeenCalled();
    });

    test("reports the role as the rejected field when the request also deactivates the last owner", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ ...mockUser, teamUsers: [] } as never);
      lockedAccount();
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);

      const result = await updateUser({ email: mockUser.email, role: "member", isActive: false }, "org456");

      expect(result).toMatchObject({
        ok: false,
        error: { type: "conflict", details: [{ field: "role" }] },
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    test("decides on the role read inside the transaction, not the one looked up before it", async () => {
      // Looked up as a member, but an owner by the time the owners are locked: still the last one.
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({
        ...mockUser,
        memberships: [{ organizationId: "org456", role: "member" }],
        teamUsers: [],
      } as never);
      targetMembership("owner");
      vi.mocked(prisma.membership.count).mockResolvedValueOnce(1);

      const result = await updateUser({ email: mockUser.email, role: "manager" }, "org456");

      expect(result).toMatchObject({ ok: false, error: { type: "conflict" } });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    test("leaves the owners unlocked for an update that cannot remove one", async () => {
      runInTransaction();
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ ...mockUser, teamUsers: [] } as never);
      lockedAccount();
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockUser, name: "Renamed" } as never);

      await updateUser({ email: mockUser.email, name: "Renamed", role: "owner", isActive: true }, "org456");

      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.membership.findUnique).not.toHaveBeenCalled();
    });
  });
});
