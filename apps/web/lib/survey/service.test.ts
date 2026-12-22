import "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { DatabaseError, ValidationError } from "@formbricks/types/errors";
import { selectSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { evaluateLogic } from "@/lib/surveyLogic/utils";
import { testInputValidation } from "@/vitestSetup";
import {
  mockId,
  mockSurveyOutput,
  mockSurveyWithLogic,
  mockTransformedSurveyOutput,
} from "./__mock__/survey.mock";
import {
  getSurvey,
  getSurveys,
  getSurveysByActionClassId,
  getSurveysByIds,
  getSurveysWithCustomCssAndOwnerName,
  selectSurveyWithCustomCss,
} from "./service";

describe("evaluateLogic with mockSurveyWithLogic", () => {
  test("should return true when q1 answer is blue", () => {
    const data = { q1: "blue" };
    const variablesData = {};

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![0].conditions,
      "default"
    );
    expect(result).toBe(true);
  });

  test("should return false when q1 answer is not blue", () => {
    const data = { q1: "red" };
    const variablesData = {};

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![0].conditions,
      "default"
    );
    expect(result).toBe(false);
  });

  test("should return true when q1 is blue and q2 is pizza", () => {
    const data = { q1: "blue", q2: "pizza" };
    const variablesData = {};

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![1].conditions,
      "default"
    );
    expect(result).toBe(true);
  });

  test("should return false when q1 is blue but q2 is not pizza", () => {
    const data = { q1: "blue", q2: "burger" };
    const variablesData = {};

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![1].conditions,
      "default"
    );
    expect(result).toBe(false);
  });

  test("should return true when q2 is pizza or q3 is Inception", () => {
    const data = { q2: "pizza", q3: "Inception" };
    const variablesData = {};

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![2].conditions,
      "default"
    );
    expect(result).toBe(true);
  });

  test("should return true when var1 is equal to single select question value", () => {
    const data = { q4: "lmao" };
    const variablesData = { siog1dabtpo3l0a3xoxw2922: "lmao" };

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![3].conditions,
      "default"
    );
    expect(result).toBe(true);
  });

  test("should return false when var1 is not equal to single select question value", () => {
    const data = { q4: "lol" };
    const variablesData = { siog1dabtpo3l0a3xoxw2922: "damn" };

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![3].conditions,
      "default"
    );
    expect(result).toBe(false);
  });

  test("should return true when var2 is greater than 30 and less than open text number value", () => {
    const data = { q5: "40" };
    const variablesData = { km1srr55owtn2r7lkoh5ny1u: 35 };

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![4].conditions,
      "default"
    );
    expect(result).toBe(true);
  });

  test("should return false when var2 is not greater than 30 or greater than open text number value", () => {
    const data = { q5: "40" };
    const variablesData = { km1srr55owtn2r7lkoh5ny1u: 25 };

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![4].conditions,
      "default"
    );
    expect(result).toBe(false);
  });

  test("should return for complex condition", () => {
    const data = { q6: ["lmao", "XD"], q1: "green", q2: "pizza", q3: "inspection", name: "pizza" };
    const variablesData = { siog1dabtpo3l0a3xoxw2922: "tokyo" };

    const result = evaluateLogic(
      mockSurveyWithLogic,
      data,
      variablesData,
      mockSurveyWithLogic.blocks[0].logic![5].conditions,
      "default"
    );
    expect(result).toBe(true);
  });
});

describe("Tests for getSurvey", () => {
  describe("Happy Path", () => {
    test("Returns a survey", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      const survey = await getSurvey(mockId);
      expect(survey).toEqual(mockTransformedSurveyOutput);
    });

    test("Returns null if survey is not found", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(null);
      const survey = await getSurvey(mockId);
      expect(survey).toBeNull();
    });

    /**
     * ENG-1845: `getSurvey` feeds all three server ingest boundaries, and the contract's allow-list
     * is the joined rows and nothing else (ENG-2412). A select that loses the join therefore reads
     * as a survey with no fields, and every ingested value is dropped rather than stored — so the
     * join belongs in a test rather than only in a comment.
     */
    test("selects the Embedded Data join every ingest boundary resolves its allow-list from", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);

      await getSurvey(mockId);

      expect(prisma.survey.findUnique.mock.calls[0][0].select).toEqual(
        expect.objectContaining({ embeddedDataLinks: selectSurveyEmbeddedDataLinks })
      );
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getSurvey, "123#");

    test("should throw a DatabaseError error if there is a PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.survey.findUnique.mockRejectedValue(errToThrow);
      await expect(getSurvey(mockId)).rejects.toThrow(DatabaseError);
    });

    test("should throw an error if there is an unknown error", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.survey.findUnique.mockRejectedValue(new Error(mockErrorMessage));
      await expect(getSurvey(mockId)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getSurveysByActionClassId", () => {
  describe("Happy Path", () => {
    test("Returns an array of surveys for a given actionClassId", async () => {
      prisma.survey.findMany.mockResolvedValueOnce([mockSurveyOutput]);
      const surveys = await getSurveysByActionClassId(mockId, mockId, {});
      expect(surveys).toEqual([mockTransformedSurveyOutput]);
    });

    test("Returns an empty array if no surveys are found", async () => {
      prisma.survey.findMany.mockResolvedValueOnce([]);
      const surveys = await getSurveysByActionClassId(mockId, mockId, {});
      expect(surveys).toEqual([]);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getSurveysByActionClassId, "123#");

    test("should throw an error if there is an unknown error", async () => {
      const mockErrorMessage = "Unknown error occurred";
      prisma.survey.findMany.mockRejectedValue(new Error(mockErrorMessage));
      await expect(getSurveysByActionClassId(mockId, mockId, {})).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getSurveys", () => {
  describe("Happy Path", () => {
    test("Returns an array of surveys for a given workspaceId, limit(optional) and offset(optional)", async () => {
      prisma.survey.findMany.mockResolvedValueOnce([mockSurveyOutput]);
      const surveys = await getSurveys(mockId, {});
      expect(surveys).toEqual([mockTransformedSurveyOutput]);
    });

    test("Returns an empty array if no surveys are found", async () => {
      prisma.survey.findMany.mockResolvedValueOnce([]);

      const surveys = await getSurveys(mockId, {});
      expect(surveys).toEqual([]);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getSurveysByActionClassId, "123#");

    test("should throw a DatabaseError error if there is a PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.survey.findMany.mockRejectedValue(errToThrow);
      await expect(getSurveys(mockId, {})).rejects.toThrow(DatabaseError);
    });

    test("should throw an error if there is an unknown error", async () => {
      const mockErrorMessage = "Unknown error occurred";
      prisma.survey.findMany.mockRejectedValue(new Error(mockErrorMessage));
      await expect(getSurveys(mockId, {})).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getSurveysByIds (ENG-7961)", () => {
  const surveyIds = ["clsurveyref0000000000001", "clsurveyref0000000000002"];
  const visibleWhere = { visibility: "workspace" as const };

  test("queries only the referenced surveys, inside the workspace, unarchived and visible to the caller", async () => {
    prisma.survey.findMany.mockResolvedValueOnce([mockSurveyOutput]);

    const surveys = await getSurveysByIds(mockId, surveyIds, visibleWhere);

    expect(surveys).toEqual([mockTransformedSurveyOutput]);
    expect(prisma.survey.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.survey.findMany.mock.calls[0][0]?.where).toEqual({
      id: { in: surveyIds },
      workspaceId: mockId,
      archivedAt: null,
      AND: [visibleWhere],
    });
  });

  test("adds no visibility clause, but keeps the archive filter, when the caller is unrestricted", async () => {
    prisma.survey.findMany.mockResolvedValueOnce([]);

    await getSurveysByIds(mockId, surveyIds, {});

    expect(prisma.survey.findMany.mock.calls[0][0]?.where).toEqual({
      id: { in: surveyIds },
      workspaceId: mockId,
      archivedAt: null,
    });
  });

  test("runs no query when no survey is referenced", async () => {
    const surveys = await getSurveysByIds(mockId, [], visibleWhere);

    expect(surveys).toEqual([]);
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("rejects a malformed survey id before querying", async () => {
    await expect(getSurveysByIds(mockId, ["123#"], visibleWhere)).rejects.toThrow(ValidationError);
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("should throw a DatabaseError error if there is a PrismaClientKnownRequestError", async () => {
    prisma.survey.findMany.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      })
    );

    await expect(getSurveysByIds(mockId, surveyIds, visibleWhere)).rejects.toThrow(DatabaseError);
  });
});

describe("Tests for getSurveysWithCustomCssAndOwnerName (ENG-6861)", () => {
  const visibleWhere = { visibility: "workspace" as const };

  test("reads the batch in one query scoped to the workspace and the caller's visibility", async () => {
    const surveyIds = [createId(), createId()];
    mockedPrisma(prisma).survey.findMany.mockResolvedValueOnce([
      { ...mockSurveyOutput, owner: { name: "Grace" } },
    ]);

    const surveys = await getSurveysWithCustomCssAndOwnerName(mockId, surveyIds, visibleWhere);

    expect(surveys).toEqual([{ survey: mockTransformedSurveyOutput, ownerName: "Grace" }]);
    expect(prisma.survey.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { id: { in: surveyIds }, workspaceId: mockId, AND: [visibleWhere] },
      select: { ...selectSurveyWithCustomCss, owner: { select: { name: true } } },
    });
  });

  test("adds no visibility clause when enforcement contributes none, and reads a missing owner as null", async () => {
    const surveyIds = [createId()];
    mockedPrisma(prisma).survey.findMany.mockResolvedValueOnce([{ ...mockSurveyOutput, owner: null }]);

    const surveys = await getSurveysWithCustomCssAndOwnerName(mockId, surveyIds, {});

    expect(surveys).toEqual([{ survey: mockTransformedSurveyOutput, ownerName: null }]);
    expect(vi.mocked(prisma.survey.findMany).mock.calls[0]?.[0]?.where).toEqual({
      id: { in: surveyIds },
      workspaceId: mockId,
    });
  });

  test("answers an empty batch without querying", async () => {
    expect(await getSurveysWithCustomCssAndOwnerName(mockId, [], visibleWhere)).toEqual([]);
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("rejects a malformed survey id", async () => {
    await expect(getSurveysWithCustomCssAndOwnerName(mockId, ["123#"], visibleWhere)).rejects.toThrow(
      ValidationError
    );
  });

  test("maps a known Prisma error to a DatabaseError", async () => {
    prisma.survey.findMany.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      })
    );
    await expect(getSurveysWithCustomCssAndOwnerName(mockId, [createId()], visibleWhere)).rejects.toThrow(
      DatabaseError
    );
  });
});
