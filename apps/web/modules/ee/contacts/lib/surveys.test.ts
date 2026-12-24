import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { getPublishedLinkSurveys } from "./surveys";

vi.mock("@formbricks/database", () => ({
  prisma: {
    survey: {
      findMany: vi.fn(),
    },
  },
}));

const workspaceId = "cm123456789012345678901237";

describe("getPublishedLinkSurveys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns published link surveys with the Survey link their invites go on", async () => {
    const mockSurveys = [
      { id: "survey1", name: "Customer Feedback Survey", distributions: [{ id: "link1" }] },
      { id: "survey2", name: "Product Survey", distributions: [{ id: "link2" }] },
      { id: "survey3", name: "NPS Survey", distributions: [{ id: "link3" }] },
    ];

    vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue(mockSurveys);

    const result = await getPublishedLinkSurveys(workspaceId, {});

    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(3);
    expect(result[0]).toEqual({ id: "survey1", name: "Customer Feedback Survey", surveyLinkId: "link1" });
    expect(result[1]).toEqual({ id: "survey2", name: "Product Survey", surveyLinkId: "link2" });
    expect(result[2]).toEqual({ id: "survey3", name: "NPS Survey", surveyLinkId: "link3" });

    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { workspaceId: workspaceId, status: "inProgress", type: "link", archivedAt: null },
      select: {
        id: true,
        name: true,
        distributions: { where: { isSurveyLink: true, status: "active" }, select: { id: true }, take: 1 },
      },
    });
  });

  test("leaves out a survey whose Survey link is paused: its invite links open nothing", async () => {
    const surveys = [
      { id: "survey1", name: "Paused link", distributions: [] },
      { id: "survey2", name: "Product Survey", distributions: [{ id: "link2" }] },
    ];
    vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue(surveys);

    expect(await getPublishedLinkSurveys(workspaceId, {})).toEqual([
      { id: "survey2", name: "Product Survey", surveyLinkId: "link2" },
    ]);
  });

  test("returns empty array if no published link surveys", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([]);

    const result = await getPublishedLinkSurveys(workspaceId, {});

    expect(result).toEqual([]);
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(0);
  });

  test("throws DatabaseError on Prisma error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("DB error", {
      code: "P2002",
      clientVersion: "1.0.0",
    });

    vi.mocked(prisma.survey.findMany).mockRejectedValue(prismaError);

    await expect(getPublishedLinkSurveys(workspaceId, {})).rejects.toThrow(DatabaseError);
    await expect(getPublishedLinkSurveys(workspaceId, {})).rejects.toThrow("DB error");
  });

  test("throws original error on unknown error", async () => {
    const genericError = new Error("Unknown error");

    vi.mocked(prisma.survey.findMany).mockRejectedValue(genericError);

    await expect(getPublishedLinkSurveys(workspaceId, {})).rejects.toThrow(genericError);
    await expect(getPublishedLinkSurveys(workspaceId, {})).rejects.toThrow("Unknown error");
  });

  test("filters surveys by status inProgress", async () => {
    const mockSurveys = [{ id: "survey1", name: "Active Survey", distributions: [{ id: "link1" }] }];

    vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue(mockSurveys);

    await getPublishedLinkSurveys(workspaceId, {});

    expect(prisma.survey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "inProgress",
        }),
      })
    );
  });

  test("filters surveys by type link", async () => {
    const mockSurveys = [{ id: "survey1", name: "Link Survey", distributions: [{ id: "link1" }] }];

    vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue(mockSurveys);

    await getPublishedLinkSurveys(workspaceId, {});

    expect(prisma.survey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          type: "link",
        }),
      })
    );
  });

  test("leaves out a survey that has no Survey link to invite on", async () => {
    const mockSurveys = [{ id: "survey1", name: "No link", distributions: [] }];

    vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue(mockSurveys);

    expect(await getPublishedLinkSurveys(workspaceId, {})).toEqual([]);
  });
});
