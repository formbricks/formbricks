import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import {
  getFinishedResponseCountBySurveyId,
  getResponseCountBySurveyId,
  getResponseCountsBySurveyId,
} from "./response";

vi.mock("react", async () => {
  const actual = await vi.importActual("react");
  return {
    ...actual,
    cache: vi.fn(<T>(fn: T) => fn), // Mock react's cache to just return the function
  };
});

vi.mock("@formbricks/database", () => ({
  prisma: {
    response: {
      count: vi.fn(),
      groupBy: vi.fn(),
    },
  },
}));

const surveyId = "test-survey-id";

describe("getResponseCountBySurveyId", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("should return the response count for a survey", async () => {
    const mockCount = 5;
    vi.mocked(prisma.response.count).mockResolvedValue(mockCount);

    const result = await getResponseCountBySurveyId(surveyId);

    expect(result).toBe(mockCount);
    expect(prisma.response.count).toHaveBeenCalledWith({
      where: { surveyId },
    });
  });

  test("should throw DatabaseError if PrismaClientKnownRequestError occurs", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
      code: "P2002",
      clientVersion: "2.0.0",
    });
    vi.mocked(prisma.response.count).mockRejectedValue(prismaError);

    await expect(getResponseCountBySurveyId(surveyId)).rejects.toThrow(DatabaseError);
    expect(prisma.response.count).toHaveBeenCalledWith({
      where: { surveyId },
    });
  });

  test("should throw generic error if an unknown error occurs", async () => {
    const genericError = new Error("Test Generic Error");
    vi.mocked(prisma.response.count).mockRejectedValue(genericError);

    await expect(getResponseCountBySurveyId(surveyId)).rejects.toThrow(genericError);
    expect(prisma.response.count).toHaveBeenCalledWith({
      where: { surveyId },
    });
  });
});

describe("getFinishedResponseCountBySurveyId", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("should count only finished responses, excluding partial starts", async () => {
    vi.mocked(prisma.response.count).mockResolvedValue(3);

    const result = await getFinishedResponseCountBySurveyId(surveyId);

    expect(result).toBe(3);
    expect(prisma.response.count).toHaveBeenCalledWith({
      where: { surveyId, finished: true },
    });
  });

  test("should throw DatabaseError if PrismaClientKnownRequestError occurs", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
      code: "P2002",
      clientVersion: "2.0.0",
    });
    vi.mocked(prisma.response.count).mockRejectedValue(prismaError);

    await expect(getFinishedResponseCountBySurveyId(surveyId)).rejects.toThrow(DatabaseError);
  });

  test("should throw generic error if an unknown error occurs", async () => {
    const genericError = new Error("Test Generic Error");
    vi.mocked(prisma.response.count).mockRejectedValue(genericError);

    await expect(getFinishedResponseCountBySurveyId(surveyId)).rejects.toThrow(genericError);
  });
});

describe("getResponseCountsBySurveyId", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const mockGroups = (groups: { finished: boolean; _count: { _all: number } }[]) =>
    // The grouped row holds only `finished` and `_count`, which the mock's full-row signature cannot model.
    vi.mocked(prisma.response.groupBy).mockResolvedValue(groups as never);

  test("reads the total and the finished count in one grouped query", async () => {
    mockGroups([
      { finished: true, _count: { _all: 3 } },
      { finished: false, _count: { _all: 4 } },
    ]);

    const result = await getResponseCountsBySurveyId(surveyId);

    expect(result).toEqual({ responseCount: 7, finishedResponseCount: 3 });
    expect(prisma.response.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.response.groupBy).toHaveBeenCalledWith({
      by: ["finished"],
      where: { surveyId },
      _count: { _all: true },
    });
    expect(prisma.response.count).not.toHaveBeenCalled();
  });

  test("returns zero for both counts when the survey has no responses", async () => {
    mockGroups([]);

    expect(await getResponseCountsBySurveyId(surveyId)).toEqual({
      responseCount: 0,
      finishedResponseCount: 0,
    });
  });

  test("counts only partial starts as unfinished", async () => {
    mockGroups([{ finished: false, _count: { _all: 2 } }]);

    expect(await getResponseCountsBySurveyId(surveyId)).toEqual({
      responseCount: 2,
      finishedResponseCount: 0,
    });
  });

  test("should throw DatabaseError if PrismaClientKnownRequestError occurs", async () => {
    vi.mocked(prisma.response.groupBy).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Test Prisma Error", { code: "P2002", clientVersion: "2.0.0" })
    );

    await expect(getResponseCountsBySurveyId(surveyId)).rejects.toThrow(DatabaseError);
  });
});

describe("getResponseCountsBySurveyId errors", () => {
  test("passes an unknown error through unchanged", async () => {
    const genericError = new Error("Test Generic Error");
    vi.mocked(prisma.response.groupBy).mockRejectedValue(genericError);

    await expect(getResponseCountsBySurveyId(surveyId)).rejects.toThrow(genericError);
  });
});
