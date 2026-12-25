import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { InvalidInputError, ResourceNotFoundError, ValidationError } from "@formbricks/types/errors";
import { mockUser } from "./mock-data";
import { createUser, getUser, getUserByEmail, updateUser, updateUserLastLoginAt } from "./user";

const mockPrismaUser = {
  ...mockUser,
  password: "password",
  identityProviderAccountId: "identityProviderAccountId",
  twoFactorSecret: "twoFactorSecret",
  backupCodes: "backupCodes",
  groupId: "groupId",
  isBootstrapAdmin: null,
  reactivatedAt: null,
  lastActiveAt: null,
};

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    user: {
      create: vi.fn(),
      update: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

describe("User Management", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
      callback({
        $queryRaw: vi.fn(),
        user: {
          update: vi.mocked(prisma.user.update),
        },
      } as unknown as Parameters<typeof callback>[0])
    );
  });

  describe("createUser", () => {
    test("creates a user successfully", async () => {
      vi.mocked(prisma.user.create).mockResolvedValueOnce(mockPrismaUser);

      const result = await createUser({
        email: mockUser.email,
        name: mockUser.name,
        locale: mockUser.locale,
      });

      expect(result).toEqual(mockPrismaUser);
    });

    test("creates a user with an Azure AD enterprise display name", async () => {
      const enterpriseDisplayName = "Lastname,Firstname (DEPT) COMPANY-CITY";
      vi.mocked(prisma.user.create).mockResolvedValueOnce({
        ...mockPrismaUser,
        name: enterpriseDisplayName,
      });

      const result = await createUser({
        email: mockUser.email,
        name: enterpriseDisplayName,
        locale: mockUser.locale,
      });

      expect(result.name).toBe(enterpriseDisplayName);
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: enterpriseDisplayName,
          }),
        })
      );
    });

    test("rejects display names with newline characters", async () => {
      await expect(
        createUser({
          email: mockUser.email,
          name: "Lastname,Firstname\n(DEPT) COMPANY-CITY",
          locale: mockUser.locale,
        })
      ).rejects.toThrow(ValidationError);

      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    test("throws InvalidInputError when email already exists", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.user.create).mockRejectedValueOnce(errToThrow);

      await expect(
        createUser({
          email: mockUser.email,
          name: mockUser.name,
          locale: mockUser.locale,
        })
      ).rejects.toThrow(InvalidInputError);
    });

    test("throws DatabaseError on a non-unique Prisma error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.user.create).mockRejectedValueOnce(errToThrow);

      await expect(
        createUser({
          email: mockUser.email,
          name: mockUser.name,
          locale: mockUser.locale,
        })
      ).rejects.toMatchObject({ name: "DatabaseError" });
    });

    test("rethrows non-Prisma errors", async () => {
      vi.mocked(prisma.user.create).mockRejectedValueOnce(new Error("boom"));

      await expect(
        createUser({
          email: mockUser.email,
          name: mockUser.name,
          locale: mockUser.locale,
        })
      ).rejects.toThrow("boom");
    });
  });

  describe("updateUser", () => {
    const mockUpdateData = { name: "Updated Name" };

    test("updates a user successfully", async () => {
      vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...mockPrismaUser, name: mockUpdateData.name });

      const result = await updateUser(mockUser.id, mockUpdateData);

      expect(result).toEqual({ ...mockPrismaUser, name: mockUpdateData.name });
    });

    test("throws ResourceNotFoundError when user doesn't exist", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.RecordNotFound,
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.user.update).mockRejectedValueOnce(errToThrow);

      await expect(updateUser(mockUser.id, mockUpdateData)).rejects.toThrow(ResourceNotFoundError);
    });

    test("rethrows non-Prisma errors", async () => {
      vi.mocked(prisma.user.update).mockRejectedValueOnce(new Error("boom"));

      await expect(updateUser(mockUser.id, mockUpdateData)).rejects.toThrow("boom");
    });
  });

  describe("updateUserLastLoginAt", () => {
    test("updates a user successfully and returns the previous login timestamp", async () => {
      const previousLastLoginAt = new Date("2025-04-16T10:00:00.000Z");
      vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback) =>
        callback({
          $queryRaw: vi.fn().mockResolvedValue([{ id: mockUser.id, lastLoginAt: previousLastLoginAt }]),
          user: {
            update: vi.fn().mockResolvedValue({ ...mockPrismaUser, lastLoginAt: new Date() }),
          },
        } as unknown as Parameters<typeof callback>[0])
      );

      const result = await updateUserLastLoginAt(mockUser.email);

      expect(result).toEqual(previousLastLoginAt);
    });

    test("locks with FOR NO KEY UPDATE, not FOR UPDATE (sign-in FK deadlock, ENG-2038)", async () => {
      const queryRaw = vi.fn().mockResolvedValue([{ id: mockUser.id, lastLoginAt: null }]);
      vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback) =>
        callback({
          $queryRaw: queryRaw,
          user: {
            update: vi.fn().mockResolvedValue({ ...mockPrismaUser, lastLoginAt: new Date() }),
          },
        } as unknown as Parameters<typeof callback>[0])
      );

      await updateUserLastLoginAt(mockUser.email);

      // $queryRaw is a tagged template: the first call arg is the array of string literals.
      const sql = (queryRaw.mock.calls[0][0] as string[]).join(" ").replace(/\s+/g, " ");
      expect(sql).toContain("FOR NO KEY UPDATE");
      // FOR UPDATE conflicts with the FK FOR KEY SHARE lock — a revert must fail this test.
      expect(sql).not.toContain("FOR UPDATE");
    });

    test("throws ResourceNotFoundError when user doesn't exist", async () => {
      vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback) =>
        callback({
          $queryRaw: vi.fn().mockResolvedValue([]),
          user: {
            update: vi.fn(),
          },
        } as unknown as Parameters<typeof callback>[0])
      );

      await expect(updateUserLastLoginAt(mockUser.email)).rejects.toThrow(ResourceNotFoundError);
    });

    test("throws ResourceNotFoundError on a RecordNotFound Prisma error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.RecordNotFound,
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.$transaction).mockRejectedValueOnce(errToThrow);

      await expect(updateUserLastLoginAt(mockUser.email)).rejects.toThrow(ResourceNotFoundError);
    });

    test("rethrows non-Prisma errors", async () => {
      vi.mocked(prisma.$transaction).mockRejectedValueOnce(new Error("boom"));

      await expect(updateUserLastLoginAt(mockUser.email)).rejects.toThrow("boom");
    });

    test("retries on a deadlock (P2034) and succeeds on the next attempt (ENG-2038)", async () => {
      const previousLastLoginAt = new Date("2025-04-16T10:00:00.000Z");
      const deadlock = new Prisma.PrismaClientKnownRequestError("deadlock", {
        code: "P2034",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.$transaction)
        .mockRejectedValueOnce(deadlock)
        .mockImplementationOnce(async (callback) =>
          callback({
            $queryRaw: vi.fn().mockResolvedValue([{ id: mockUser.id, lastLoginAt: previousLastLoginAt }]),
            user: { update: vi.fn().mockResolvedValue({ ...mockPrismaUser, lastLoginAt: new Date() }) },
          } as unknown as Parameters<typeof callback>[0])
        );

      const result = await updateUserLastLoginAt(mockUser.email);

      expect(result).toEqual(previousLastLoginAt);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });

    test("gives up after the max attempts when a deadlock persists", async () => {
      // A driver-adapter deadlock surfaces as a plain Error with this message (the ENG-2038 shape).
      vi.mocked(prisma.$transaction).mockRejectedValue(new Error("deadlock detected"));

      await expect(updateUserLastLoginAt(mockUser.email)).rejects.toThrow("deadlock detected");
      expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    });

    test("does not retry a non-deadlock error", async () => {
      vi.mocked(prisma.$transaction).mockRejectedValue(new Error("boom"));

      await expect(updateUserLastLoginAt(mockUser.email)).rejects.toThrow("boom");
      // Non-deadlock errors propagate on the first attempt — no retry.
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe("getUserByEmail", () => {
    const mockEmail = "test@example.com";

    test("retrieves a user by email successfully", async () => {
      const existingUser = {
        id: "user123",
        email: mockEmail,
        locale: "en",
        emailVerified: false,
      };
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(
        existingUser as Awaited<ReturnType<typeof prisma.user.findFirst>>
      );

      const result = await getUserByEmail(mockEmail);

      expect(result).toEqual(existingUser);
    });

    // ENG-3257. Cheap guard in the fast suite for what the integration test proves for real: the query
    // is keyed on the canonical address, so a caller passing the form input through untouched still
    // matches the stored row. Postgres compares `text` case-sensitively and Better Auth looks up
    // `email.toLowerCase()`, so an un-normalized key here means the password-reset lookup and the
    // framework it feeds disagree, and the user is silently mailed nothing.
    test("queries by the lowercased address when the caller passes mixed case", async () => {
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(null);

      await getUserByEmail("Test@Example.COM");

      expect(prisma.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { email: mockEmail } })
      );
    });

    test("rethrows an error that is not a known Prisma request error unchanged", async () => {
      const error = new Error("Database error");
      vi.mocked(prisma.user.findFirst).mockRejectedValueOnce(error);

      await expect(getUserByEmail(mockEmail)).rejects.toBe(error);
    });

    test("throws DatabaseError on a known Prisma request error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.user.findFirst).mockRejectedValueOnce(errToThrow);

      await expect(getUserByEmail(mockEmail)).rejects.toMatchObject({ name: "DatabaseError" });
    });
  });

  describe("getUser", () => {
    const mockUserId = "cm5xj580r00000cmgdj9ohups";

    test("retrieves a user by id successfully", async () => {
      const existingUser = {
        id: mockUserId,
      };
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(
        existingUser as Awaited<ReturnType<typeof prisma.user.findUnique>>
      );

      const result = await getUser(mockUserId);

      expect(result).toEqual(existingUser);
    });

    test("returns null when user doesn't exist", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null);

      const result = await getUser(mockUserId);

      expect(result).toBeNull();
    });

    test("rethrows an error that is not a known Prisma request error unchanged", async () => {
      const error = new Error("Database error");
      vi.mocked(prisma.user.findUnique).mockRejectedValueOnce(error);

      await expect(getUser(mockUserId)).rejects.toBe(error);
    });

    test("throws DatabaseError on a known Prisma request error", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: "P2010",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.user.findUnique).mockRejectedValueOnce(errToThrow);

      await expect(getUser(mockUserId)).rejects.toMatchObject({ name: "DatabaseError" });
    });
  });
});
