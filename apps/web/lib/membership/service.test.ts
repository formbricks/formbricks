import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, UnknownError } from "@formbricks/types/errors";
import { TMembership } from "@formbricks/types/memberships";
import { reconcileOrganizationMembership } from "../authzed/organization-membership";
import { createMembership, getMembershipByUserIdOrganizationId } from "./service";

vi.mock("@formbricks/database", () => ({
  prisma: {
    membership: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("../authzed/organization-membership", () => ({
  reconcileOrganizationMembership: vi.fn(),
}));

describe("Membership Service", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("getMembershipByUserIdOrganizationId", () => {
    const mockUserId = "user123";
    const mockOrgId = "org123";

    test("returns membership when found", async () => {
      const mockMembership: TMembership = {
        organizationId: mockOrgId,
        userId: mockUserId,
        accepted: true,
        role: "owner",
      };

      vi.mocked(prisma.membership.findUnique).mockResolvedValue(mockMembership);

      const result = await getMembershipByUserIdOrganizationId(mockUserId, mockOrgId);
      expect(result).toEqual(mockMembership);
      expect(prisma.membership.findUnique).toHaveBeenCalledWith({
        where: {
          userId_organizationId: {
            userId: mockUserId,
            organizationId: mockOrgId,
          },
        },
      });
    });

    test("returns null when membership not found", async () => {
      vi.mocked(prisma.membership.findUnique).mockResolvedValue(null);

      const result = await getMembershipByUserIdOrganizationId(mockUserId, mockOrgId);
      expect(result).toBeNull();
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.membership.findUnique).mockRejectedValue(prismaError);

      await expect(getMembershipByUserIdOrganizationId(mockUserId, mockOrgId)).rejects.toThrow(DatabaseError);
    });

    test("throws UnknownError on unknown error", async () => {
      vi.mocked(prisma.membership.findUnique).mockRejectedValue(new Error("Unknown error"));

      await expect(getMembershipByUserIdOrganizationId(mockUserId, mockOrgId)).rejects.toThrow(UnknownError);
    });

    test("uses the transaction client directly when provided", async () => {
      const mockMembership: TMembership = {
        organizationId: mockOrgId,
        userId: mockUserId,
        accepted: true,
        role: "owner",
      };
      const tx = {
        membership: {
          findUnique: vi.fn().mockResolvedValue(mockMembership),
        },
      } as unknown as Parameters<typeof getMembershipByUserIdOrganizationId>[2];

      const result = await getMembershipByUserIdOrganizationId(mockUserId, mockOrgId, tx);

      expect(result).toEqual(mockMembership);
      expect(tx?.membership.findUnique).toHaveBeenCalledWith({
        where: {
          userId_organizationId: {
            userId: mockUserId,
            organizationId: mockOrgId,
          },
        },
      });
      expect(prisma.membership.findUnique).not.toHaveBeenCalled();
    });
  });

  describe("createMembership", () => {
    const mockUserId = "user123";
    const mockOrgId = "org123";
    const mockMembershipData: Partial<TMembership> = {
      accepted: true,
      role: "member",
    };

    test("creates new membership when none exists", async () => {
      vi.mocked(prisma.membership.findUnique).mockResolvedValue(null);

      const mockCreatedMembership = {
        organizationId: mockOrgId,
        userId: mockUserId,
        accepted: true,
        role: "member",
      } as TMembership;

      vi.mocked(prisma.membership.create).mockResolvedValue(mockCreatedMembership);

      const result = await createMembership(mockOrgId, mockUserId, mockMembershipData);
      expect(result).toEqual(mockCreatedMembership);
      expect(prisma.membership.create).toHaveBeenCalledWith({
        data: {
          userId: mockUserId,
          organizationId: mockOrgId,
          accepted: mockMembershipData.accepted,
          role: mockMembershipData.role,
        },
      });
      expect(reconcileOrganizationMembership).toHaveBeenCalledWith(mockOrgId, mockUserId);
    });

    test("returns existing membership if role matches", async () => {
      const existingMembership = {
        organizationId: mockOrgId,
        userId: mockUserId,
        accepted: true,
        role: "member",
      } as TMembership;

      vi.mocked(prisma.membership.findUnique).mockResolvedValue(existingMembership);

      const result = await createMembership(mockOrgId, mockUserId, mockMembershipData);
      expect(result).toEqual(existingMembership);
      expect(prisma.membership.create).not.toHaveBeenCalled();
      expect(prisma.membership.update).not.toHaveBeenCalled();
      expect(reconcileOrganizationMembership).toHaveBeenCalledWith(mockOrgId, mockUserId);
    });

    test("keeps an existing membership with another role when asked to", async () => {
      const existingMembership = {
        organizationId: mockOrgId,
        userId: mockUserId,
        accepted: true,
        role: "owner",
      } as TMembership;
      vi.mocked(prisma.membership.findUnique).mockResolvedValue(existingMembership);

      const result = await createMembership(mockOrgId, mockUserId, mockMembershipData, {
        projection: "deferred",
        transaction: prisma,
        keepExisting: true,
      });

      expect(result).toEqual(existingMembership);
      expect(prisma.membership.create).not.toHaveBeenCalled();
      expect(prisma.membership.update).not.toHaveBeenCalled();
    });

    test("updates existing membership if role differs", async () => {
      const existingMembership = {
        organizationId: mockOrgId,
        userId: mockUserId,
        accepted: true,
        role: "member",
      } as TMembership;

      const updatedMembership = {
        ...existingMembership,
        role: "owner",
      } as TMembership;

      vi.mocked(prisma.membership.findUnique).mockResolvedValue(existingMembership);
      vi.mocked(prisma.membership.update).mockResolvedValue(updatedMembership);

      const result = await createMembership(mockOrgId, mockUserId, { ...mockMembershipData, role: "owner" });
      expect(result).toEqual(updatedMembership);
      expect(prisma.membership.update).toHaveBeenCalledWith({
        where: {
          userId_organizationId: {
            userId: mockUserId,
            organizationId: mockOrgId,
          },
        },
        data: {
          accepted: mockMembershipData.accepted,
          role: "owner",
        },
      });
      expect(reconcileOrganizationMembership).toHaveBeenCalledWith(mockOrgId, mockUserId);
    });

    test("defers projection when the membership participates in an outer transaction", async () => {
      const createdMembership = {
        organizationId: mockOrgId,
        userId: mockUserId,
        accepted: true,
        role: "member",
      } as TMembership;
      const transaction = {
        membership: {
          create: vi.fn().mockResolvedValue(createdMembership),
          findUnique: vi.fn().mockResolvedValue(null),
          update: vi.fn(),
        },
        // Only the delegates the call uses.
      } as unknown as Prisma.TransactionClient;

      await expect(
        createMembership(mockOrgId, mockUserId, mockMembershipData, {
          projection: "deferred",
          transaction,
        })
      ).resolves.toEqual(createdMembership);

      expect(transaction.membership.create).toHaveBeenCalled();
      expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.membership.findUnique).mockRejectedValue(prismaError);

      await expect(createMembership(mockOrgId, mockUserId, mockMembershipData)).rejects.toThrow(
        DatabaseError
      );
    });
  });
});
