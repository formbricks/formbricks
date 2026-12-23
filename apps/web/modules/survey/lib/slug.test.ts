import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { getSurveysWithSlugsByOrganizationId } from "./slug";

vi.mock("server-only", () => ({}));

// Mock prisma
vi.mock("@formbricks/database", () => ({
  prisma: {
    survey: {
      findMany: vi.fn(),
    },
  },
}));

describe("Slug Library Tests", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("getSurveysWithSlugsByOrganizationId", () => {
    test("should return surveys with slugs", async () => {
      const mockSurveys = [
        {
          id: "survey_1",
          name: "Survey 1",
          slug: "slug-1",
          status: "inProgress",
          createdAt: new Date(),
          workspace: { id: "proj_1", name: "Workspace 1", organizationId: "org_123" },
        },
      ];
      vi.mocked(prisma.survey.findMany).mockResolvedValueOnce(mockSurveys as never);

      const result = await getSurveysWithSlugsByOrganizationId("org_123", {
        OR: [
          {
            visibility: "workspace",
            OR: [
              { visibilityPending: false },
              { visibilityVersion: 0, visibilityProjectedVersion: { lt: 0 } },
            ],
          },
          { ownerId: "user_1" },
        ],
      });
      expect(result).toEqual(mockSurveys);
      expect(prisma.survey.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            slug: { not: null },
            workspace: { organizationId: "org_123" },
            AND: [
              {
                OR: [
                  {
                    visibility: "workspace",
                    OR: [
                      { visibilityPending: false },
                      { visibilityVersion: 0, visibilityProjectedVersion: { lt: 0 } },
                    ],
                  },
                  { ownerId: "user_1" },
                ],
              },
            ],
          },
        })
      );
    });

    test("should throw DatabaseError when prisma fails", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P1001",
        clientVersion: "0.0.1",
      });
      vi.mocked(prisma.survey.findMany).mockRejectedValueOnce(prismaError);

      await expect(getSurveysWithSlugsByOrganizationId("org_123", {})).rejects.toThrow(DatabaseError);
    });

    test("should rethrow non-prisma errors", async () => {
      vi.mocked(prisma.survey.findMany).mockRejectedValueOnce(new Error("boom"));

      await expect(getSurveysWithSlugsByOrganizationId("org_123", {})).rejects.toThrow("boom");
    });
  });
});
