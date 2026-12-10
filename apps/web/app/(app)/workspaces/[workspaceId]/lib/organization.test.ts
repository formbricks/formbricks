import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError, ValidationError } from "@formbricks/types/errors";
import { lookupAuthorizedOrganizationIds } from "@/lib/authorization/resource-list";
import { getOrganizationsByUserId } from "./organization";

vi.mock("@formbricks/database", () => ({
  prisma: {
    organization: {
      findMany: vi.fn(),
    },
  },
}));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedOrganizationIds: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue(["org1", "org2"]);
});

describe("Organization", () => {
  describe("getOrganizationsByUserId", () => {
    test("returns only organizations allowed by the central authorization lookup", async () => {
      const mockOrganizations = [
        { id: "org1", name: "Organization 1" },
        { id: "org2", name: "Organization 2" },
      ];

      vi.mocked(prisma.organization.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockOrganizations
      );

      const result = await getOrganizationsByUserId("user1");

      expect(prisma.organization.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["org1", "org2"] },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          name: true,
        },
      });
      expect(result).toEqual(mockOrganizations);
    });

    test("should skip PostgreSQL when authorization returns no organizations", async () => {
      vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue([]);

      await expect(getOrganizationsByUserId("user-without-organizations")).resolves.toEqual([]);
      expect(prisma.organization.findMany).not.toHaveBeenCalled();
    });

    test("should throw ResourceNotFoundError when organizations is null", async () => {
      vi.mocked(prisma.organization.findMany).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof prisma.organization.findMany>>
      );

      await expect(getOrganizationsByUserId("user1")).rejects.toThrow(
        new ResourceNotFoundError("Organizations by UserId", "user1")
      );
    });

    test("should throw DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });

      vi.mocked(prisma.organization.findMany).mockRejectedValue(prismaError);

      await expect(getOrganizationsByUserId("user1")).rejects.toThrow(new DatabaseError("Database error"));
    });

    test("should re-throw unknown errors", async () => {
      const unknownError = new Error("Unknown error");
      vi.mocked(prisma.organization.findMany).mockRejectedValue(unknownError);

      await expect(getOrganizationsByUserId("user1")).rejects.toThrow(unknownError);
    });

    test("should validate inputs correctly", async () => {
      await expect(
        getOrganizationsByUserId(null as unknown as Parameters<typeof getOrganizationsByUserId>[0])
      ).rejects.toThrow(ValidationError);
    });

    test("should validate userId input with invalid type", async () => {
      await expect(
        getOrganizationsByUserId(123 as unknown as Parameters<typeof getOrganizationsByUserId>[0])
      ).rejects.toThrow(ValidationError);
    });
  });
});
