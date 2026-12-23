import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError } from "@formbricks/types/errors";
import { TSurvey } from "@formbricks/types/surveys/types";
import { selectSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { selectSurvey } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import { validateInputs } from "@/lib/utils/validate";
import { getSurveys } from "./surveys";

// Mock dependencies
vi.mock("@/lib/survey/utils");
vi.mock("@/lib/utils/validate");
vi.mock("@formbricks/database", () => ({
  prisma: {
    survey: {
      findMany: vi.fn(),
    },
  },
}));
vi.mock("@formbricks/logger");
vi.mock("react", async () => {
  const actual = await vi.importActual("react");
  return {
    ...actual,
    cache: vi.fn(<T>(fn: T) => fn), // Mock reactCache to just execute the function
  };
});

const workspaceId1 = "env1";
const workspaceId2 = "env2";
const surveyId1 = "survey1";
const surveyId2 = "survey2";
const surveyId3 = "survey3";

type PrismaSurvey = Awaited<ReturnType<typeof prisma.survey.findMany>>[number];

const mockSurveyPrisma1 = {
  id: surveyId1,
  workspaceId: workspaceId1,
  name: "Survey 1",
  updatedAt: new Date(),
} as unknown as PrismaSurvey;
const mockSurveyPrisma2 = {
  id: surveyId2,
  workspaceId: workspaceId1,
  name: "Survey 2",
  updatedAt: new Date(),
} as unknown as PrismaSurvey;
const mockSurveyPrisma3 = {
  id: surveyId3,
  workspaceId: workspaceId2,
  name: "Survey 3",
  updatedAt: new Date(),
} as unknown as PrismaSurvey;

const mockSurveyTransformed1: TSurvey = {
  ...mockSurveyPrisma1,
  displayPercentage: null,
  segment: null,
} as unknown as TSurvey;
const mockSurveyTransformed2: TSurvey = {
  ...mockSurveyPrisma2,
  displayPercentage: null,
  segment: null,
} as unknown as TSurvey;
const mockSurveyTransformed3: TSurvey = {
  ...mockSurveyPrisma3,
  displayPercentage: null,
  segment: null,
} as unknown as TSurvey;

describe("getSurveys (Management API)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(transformPrismaSurvey).mockImplementation(
      (survey) =>
        ({
          ...survey,
          displayPercentage: null,
          segment: null,
        }) as TSurvey
    );
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  test("should return surveys for a single workspace ID with limit and offset", async () => {
    const limit = 1;
    const offset = 1;
    vi.mocked(prisma.survey.findMany).mockResolvedValue([mockSurveyPrisma2]);

    const surveys = await getSurveys([workspaceId1], limit, offset);

    expect(validateInputs).toHaveBeenCalledWith(
      [[workspaceId1], expect.any(Object)],
      [limit, expect.any(Object)],
      [offset, expect.any(Object)]
    );
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { workspaceId: { in: [workspaceId1] } },
      select: selectSurvey,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: limit,
      skip: offset,
    });
    expect(transformPrismaSurvey).toHaveBeenCalledTimes(1);
    expect(transformPrismaSurvey).toHaveBeenCalledWith(mockSurveyPrisma2);
    expect(surveys).toEqual([mockSurveyTransformed2]);
  });

  test("should return surveys for multiple workspace IDs without limit and offset", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([
      mockSurveyPrisma1,
      mockSurveyPrisma2,
      mockSurveyPrisma3,
    ]);

    const surveys = await getSurveys([workspaceId1, workspaceId2], 250, 0);

    expect(validateInputs).toHaveBeenCalledWith(
      [[workspaceId1, workspaceId2], expect.any(Object)],
      [expect.any(Number), expect.any(Object)],
      [expect.any(Number), expect.any(Object)]
    );
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { workspaceId: { in: [workspaceId1, workspaceId2] } },
      select: selectSurvey,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: 250,
      skip: 0,
    });
    expect(transformPrismaSurvey).toHaveBeenCalledTimes(3);
    expect(surveys).toEqual([mockSurveyTransformed1, mockSurveyTransformed2, mockSurveyTransformed3]);
  });

  test("should return an empty array if no surveys are found", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([]);

    const surveys = await getSurveys([workspaceId1], 250, 0);

    expect(prisma.survey.findMany).toHaveBeenCalled();
    expect(transformPrismaSurvey).not.toHaveBeenCalled();
    expect(surveys).toEqual([]);
  });

  test("should handle PrismaClientKnownRequestError", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("DB error", {
      code: "P2021",
      clientVersion: "4.0.0",
    });
    vi.mocked(prisma.survey.findMany).mockRejectedValue(prismaError);

    await expect(getSurveys([workspaceId1], 250, 0)).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "PrismaClientKnownRequestError" }),
      "Error getting surveys"
    );
  });

  test("should handle generic errors", async () => {
    const genericError = new Error("Something went wrong");
    vi.mocked(prisma.survey.findMany).mockRejectedValue(genericError);

    await expect(getSurveys([workspaceId1], 250, 0)).rejects.toThrow(genericError);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("should throw validation error for invalid input", async () => {
    const invalidEnvId = "invalid-env";
    const validationError = new Error("Validation failed");
    vi.mocked(validateInputs).mockImplementation(() => {
      throw validationError;
    });

    await expect(getSurveys([invalidEnvId], 250, 0)).rejects.toThrow(validationError);
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });
});

/**
 * ENG-1838. `GET /api/v1/management/surveys` is a public contract: external integrations read
 * `variables` and `hiddenFields` off it. ENG-2404 dropped the columns they came from, so both are now
 * derived from the Embedded Data rows `selectSurvey` joins — by `transformPrismaSurvey`, which this
 * file otherwise mocks. v2 reads the same constant.
 */
describe("legacy Embedded Data shape on the wire (ENG-1838)", () => {
  test("selectSurvey carries the rows the two keys are derived from", () => {
    expect(selectSurvey.embeddedDataLinks).toEqual(selectSurveyEmbeddedDataLinks);
  });

  test("transformPrismaSurvey derives variables and hiddenFields from those rows", async () => {
    const actual = await vi.importActual<typeof import("@/lib/survey/utils")>("@/lib/survey/utils");
    const survey = actual.transformPrismaSurvey<TSurvey>({
      id: surveyId1,
      embeddedDataLinks: [
        {
          storageKey: "clx000000000000000000001",
          embeddedData: {
            id: "ed_1",
            key: null,
            name: "score",
            source: "computed",
            dataType: "number",
            defaultValue: 7,
            locked: false,
          },
        },
        {
          storageKey: "plan",
          embeddedData: {
            id: "ed_2",
            key: null,
            name: "plan",
            source: "ingested",
            dataType: "string",
            defaultValue: null,
            locked: false,
          },
        },
      ],
    });

    expect(survey.variables).toEqual([
      { id: "clx000000000000000000001", name: "score", type: "number", value: 7 },
    ]);
    expect(survey.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
  });
});
