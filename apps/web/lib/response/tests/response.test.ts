import {
  mockResponse,
  mockResponseWithQuotas,
  mockSingleUseId,
  mockSurvey,
  mockSurveyId,
  mockSurveySummaryOutput,
} from "./__mocks__/data.mock";
import { expectedResponseWithoutPerson } from "./__mocks__/response-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { describe, expect, test } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { DatabaseError, ValidationError } from "@formbricks/types/errors";
import { getSurveySummary } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/surveySummary";
import { testInputValidation } from "@/vitestSetup";
import { mockContactAttributeKey, mockSurveyOutput } from "../../survey/__mock__/survey.mock";
import { getResponses } from "../response-reads";
import { getResponse, getResponseBySingleUseId, getResponseWithQuotas } from "../service";
import { openStandardExport } from "../standard-export";

describe("Tests for getResponsesBySingleUseId", () => {
  describe("Happy Path", () => {
    test("Retrieves responses linked to a specific single-use ID", async () => {
      const responses = await getResponseBySingleUseId(mockSurveyId, mockSingleUseId);
      expect(responses).toEqual(expectedResponseWithoutPerson);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getResponseBySingleUseId, "123#", "123#");

    test("Throws DatabaseError on PrismaClientKnownRequestError occurrence", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.response.findUnique.mockRejectedValue(errToThrow);

      await expect(getResponseBySingleUseId(mockSurveyId, mockSingleUseId)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for other exceptions", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.response.findUnique.mockRejectedValue(new Error(mockErrorMessage));

      await expect(getResponseBySingleUseId(mockSurveyId, mockSingleUseId)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getResponse service", () => {
  describe("Happy Path", () => {
    test("Retrieves a specific response by its ID", async () => {
      const response = await getResponse(mockResponse.id);
      expect(response).toEqual(expectedResponseWithoutPerson);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getResponse, "123#");

    test("Throws ResourceNotFoundError if no response is found", async () => {
      prisma.response.findUnique.mockResolvedValue(null);
      const response = await getResponse(mockResponse.id);
      expect(response).toBeNull();
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.response.findUnique.mockRejectedValue(errToThrow);

      await expect(getResponse(mockResponse.id)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for other unexpected issues", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.response.findUnique.mockRejectedValue(new Error(mockErrorMessage));

      await expect(getResponse(mockResponse.id)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getResponseWithQuotas service", () => {
  // The card reads the survey's workspace and type; an app survey's response names no distribution.
  const APP_SURVEY = { workspaceId: "workspace1", type: "app" as const };

  describe("Happy Path", () => {
    test("Returns the response with screened-in quotas", async () => {
      prisma.response.findUnique.mockResolvedValue({
        ...mockResponseWithQuotas,
        survey: APP_SURVEY,
      } as Awaited<ReturnType<typeof prisma.response.findUnique>>);

      const result = await getResponseWithQuotas(mockResponseWithQuotas.id);

      expect(result).toEqual({
        ...expectedResponseWithoutPerson,
        quotas: mockResponseWithQuotas.quotaLinks.map(
          (ql: { quota: { id: string; name: string } }) => ql.quota
        ),
      });
    });

    test("Returns an empty quotas array when no quotaLinks are screened in", async () => {
      mockedPrisma(prisma).response.findUnique.mockResolvedValue({
        ...mockResponse,
        quotaLinks: [],
        survey: APP_SURVEY,
      });

      const result = await getResponseWithQuotas(mockResponse.id);

      expect(result).toEqual({ ...expectedResponseWithoutPerson, quotas: [] });
    });

    test("Selects only screened-in quotaLinks", async () => {
      mockedPrisma(prisma).response.findUnique.mockResolvedValue({
        ...mockResponse,
        quotaLinks: [],
        survey: APP_SURVEY,
      });

      await getResponseWithQuotas(mockResponse.id);

      const findUniqueCall = prisma.response.findUnique.mock.calls.at(-1)?.[0];
      expect(findUniqueCall?.select?.quotaLinks).toEqual({
        where: { status: "screenedIn" },
        include: { quota: { select: { id: true, name: true } } },
      });
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getResponseWithQuotas, "123#");

    test("Returns null when no response is found", async () => {
      prisma.response.findUnique.mockResolvedValue(null);

      const result = await getResponseWithQuotas(mockResponse.id);
      expect(result).toBeNull();
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.response.findUnique.mockRejectedValue(errToThrow);

      await expect(getResponseWithQuotas(mockResponse.id)).rejects.toThrow(DatabaseError);
    });

    test("Rethrows generic errors", async () => {
      prisma.response.findUnique.mockRejectedValue(new Error("boom"));

      await expect(getResponseWithQuotas(mockResponse.id)).rejects.toThrow("boom");
    });
  });
});

describe("Tests for getSurveySummary service", () => {
  describe("Happy Path", () => {
    test("Returns a summary of the survey responses", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);
      prisma.response.findMany.mockResolvedValue([mockResponse]);
      prisma.contactAttributeKey.findMany.mockResolvedValueOnce([mockContactAttributeKey]);
      prisma.surveyQuota.findMany.mockResolvedValue([]);

      const summary = await getSurveySummary(mockSurveyId);
      expect(summary).toEqual(mockSurveySummaryOutput);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getSurveySummary, 1);

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);
      prisma.response.findMany.mockRejectedValue(errToThrow);
      prisma.contactAttributeKey.findMany.mockResolvedValueOnce([mockContactAttributeKey]);

      await expect(getSurveySummary(mockSurveyId)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for unexpected problems", async () => {
      const mockErrorMessage = "Mock error message";

      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);
      prisma.response.findMany.mockRejectedValue(new Error(mockErrorMessage));
      prisma.contactAttributeKey.findMany.mockResolvedValueOnce([mockContactAttributeKey]);

      await expect(getSurveySummary(mockSurveyId)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for openStandardExport", () => {
  // The survey read by the id the export was opened with.
  const exportedSurvey = { ...mockSurveyOutput, id: mockSurveyId };

  const readRows = async (exported: Awaited<ReturnType<typeof openStandardExport>>) => {
    const rows: Record<string, string | number>[] = [];
    for await (const batch of exported.rows()) rows.push(...batch);
    return rows;
  };

  describe("Happy Path", () => {
    test("Opens the export of a survey with its header row, its response count and its rows", async () => {
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      prisma.response.findMany.mockResolvedValue([mockResponseWithQuotas]);
      prisma.surveyQuota.findMany.mockResolvedValue([]);

      const exported = await openStandardExport({ surveyId: mockSurveyId });

      expect(exported.responseCount).toBe(1);
      expect(exported.headers).toContain("Response ID");
      const rows = await readRows(exported);
      expect(rows).toHaveLength(1);
      expect(rows[0]["Response ID"]).toBe(mockResponseWithQuotas.id);
    });

    test("Reads the survey once, not again for each batch of rows", async () => {
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      prisma.response.findMany.mockResolvedValue([mockResponseWithQuotas]);
      prisma.surveyQuota.findMany.mockResolvedValue([]);

      const rows = await readRows(await openStandardExport({ surveyId: mockSurveyId }));

      expect(rows).toHaveLength(1);
      expect(prisma.survey.findUnique).toHaveBeenCalledOnce();
    });

    test("Leaves the switched-off Include columns out of the header row", async () => {
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      prisma.response.findMany.mockResolvedValue([mockResponseWithQuotas]);

      const exported = await openStandardExport({ surveyId: mockSurveyId, excludedColumns: ["tags"] });

      expect(exported.headers).not.toContain("Tags");
      expect(exported.headers).toContain("Response ID");
    });
  });

  describe("Sad Path", () => {
    test("Refuses an id that is not a survey id", async () => {
      await expect(openStandardExport({ surveyId: "123#" })).rejects.toThrow(ValidationError);
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError, when the contact attribute pass fails", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      // The responses dated ahead of now are asked for first, then the contact attributes.
      prisma.response.findMany.mockResolvedValueOnce([]).mockRejectedValueOnce(errToThrow);

      await expect(openStandardExport({ surveyId: mockSurveyId })).rejects.toThrow(DatabaseError);
      expect(prisma.response.findMany).toHaveBeenCalledTimes(2);
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError, when the count fails", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockRejectedValue(errToThrow);

      await expect(openStandardExport({ surveyId: mockSurveyId })).rejects.toThrow(DatabaseError);
    });

    test("Throws DatabaseError when reading the rows fails part way", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      // The responses dated ahead of now are asked for first, then the contact attributes; the rows come after.
      prisma.response.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([mockResponseWithQuotas])
        .mockRejectedValueOnce(errToThrow);

      const exported = await openStandardExport({ surveyId: mockSurveyId });

      await expect(readRows(exported)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for unexpected problems", async () => {
      // error from getSurvey
      prisma.survey.findUnique.mockRejectedValue(new Error("Mock error message"));

      await expect(openStandardExport({ surveyId: mockSurveyId })).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getResponses", () => {
  test("refuses a survey passed in for another survey's responses", async () => {
    await expect(
      getResponses(mockSurveyId, 10, 0, undefined, undefined, {
        survey: { ...mockSurvey, id: "clotherSurvey00000000000" },
      })
    ).rejects.toThrow("not the one whose responses are read");
    expect(prisma.response.findMany).not.toHaveBeenCalled();
  });
});
