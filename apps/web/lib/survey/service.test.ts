import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { createId } from "@paralleldrive/cuid2";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ActionClass, Prisma, Survey } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TActionClass } from "@formbricks/types/action-classes";
import { toDesiredEmbeddedFields } from "@formbricks/types/embedded-data-mapping";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import {
  MAX_RAW_FILTER_NESTING,
  MAX_SEGMENT_FILTERS_PER_TREE,
  MAX_SEGMENT_FILTER_DEPTH,
  MAX_SEGMENT_SURVEYS,
  TBaseFilters,
} from "@formbricks/types/segment";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurveyFollowUp } from "@formbricks/types/surveys/follow-up";
import { TSurvey, TSurveyCreateInput, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { selectSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { scheduleFeedbackSourceReconciliation } from "@/lib/feedback-source/mapping-reconciliation";
import { getMembershipByUserIdOrganizationId } from "@/lib/membership/service";
import {
  getOrganizationByWorkspaceId,
  subscribeOrganizationMembersToSurveyResponses,
} from "@/lib/organization/service";
import { evaluateLogic } from "@/lib/surveyLogic/utils";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { holdSegmentFilterAttributeKeys } from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import {
  SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { lockSavedSegmentTarget } from "@/modules/ee/contacts/segments/lib/segment-target-lock";
import { getIsContactsEnabled, getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { handleTriggerUpdates } from "@/modules/survey/lib/trigger-updates";
import { testInputValidation } from "@/vitestSetup";
import {
  mockActionClass,
  mockId,
  mockOrganizationOutput,
  mockSurveyLanguages,
  mockSurveyOutput,
  mockSurveyWithLogic,
  mockTransformedSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import {
  SurveyChangedWhileSavingError,
  SurveySegmentChangedError,
  createSurvey,
  getSurvey,
  getSurveyCount,
  getSurveys,
  getSurveysByActionClassId,
  getSurveysByIds,
  getSurveysBySegmentId,
  getSurveysWithCustomCssAndOwnerName,
  loadNewSegmentInSurvey,
  selectSurveyWithCustomCss,
  updateSurvey,
  updateSurveyInternal,
} from "./service";

const WORKSPACE_CREATION_FACTS = { ownerId: null, visibility: "workspace" } as const;
const OWNER_TARGETING_ACTOR = {
  enforced: true,
  isOrganizationAdmin: true,
  kind: "user",
  userId: "owner",
} as const;
const MEMBER_TARGETING_ACTOR = {
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: "member",
} as const;

const SURVEY_SERVICE_TEST_TIMEOUT_MS = 30_000;

// Mock organization service
vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: vi.fn().mockResolvedValue({
    id: "org123",
  }),
  subscribeOrganizationMembersToSurveyResponses: vi.fn(),
}));

// Mock membership lookup: createSurvey checks `createdBy` belongs to the survey's organization.
vi.mock("@/lib/membership/service", () => ({
  getMembershipByUserIdOrganizationId: vi.fn(),
}));

// Mock actionClass service
// Every workspace here is on one contact directory, which its segments belong to (decision 24).
const mockDirectoryId = "cldirectory0000000000001";
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  CONTACT_DIRECTORY_MISSING_MESSAGE: "A contact directory needs to be set up for this workspace.",
  getWorkspaceContactDirectoryId: vi.fn(() => Promise.resolve(mockDirectoryId)),
  // Read by the recursion check's batched segment lookup (`getSegmentsByIds`).
  getWorkspaceContactDirectory: vi.fn(() => Promise.resolve({ id: mockDirectoryId, matchingKey: "email" })),
}));

// ENG-7746: the keys a save's filters name, held in its transaction; every key exists unless a test says so.
vi.mock("@/modules/ee/contacts/segments/lib/attribute-key-use", () => ({
  holdSegmentFilterAttributeKeys: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/modules/ee/contacts/segments/lib/segment-target-lock", () => ({
  lockSavedSegmentTarget: vi.fn(),
}));

vi.mock("@/lib/actionClass/service", () => ({
  getActionClasses: vi.fn(),
}));

// The reconciliation itself is covered in lib/feedback-source/mapping-reconciliation.test.ts; here we only pin
// what updateSurveyInternal hands it and when.
vi.mock("@/lib/feedback-source/mapping-reconciliation", () => ({
  scheduleFeedbackSourceReconciliation: vi.fn(),
}));

vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsQuotasEnabled: vi.fn(),
  getIsContactsEnabled: vi.fn(),
}));

/** ENG-6957: the private segment an app survey is targeted with, used by that survey alone. */
const OWN_PRIVATE_SEGMENT = {
  id: "clownsegment000000000001",
  title: updateSurveyInput.id,
  description: null,
  isPrivate: true,
  filters: [],
  workspaceId: updateSurveyInput.workspaceId,
  surveys: [updateSurveyInput.id],
  createdAt: new Date(),
  updatedAt: new Date(),
};

/** The stored draft survey, as `getSurvey` reads it, on its own private segment (or `overrides` of it). */
const draftSurveyWithOwnPrivateSegment = (
  overrides: Partial<{ isPrivate: boolean; surveys: { id: string }[] }> = {}
) => ({
  ...mockSurveyOutput,
  status: "draft" as const,
  segment: {
    ...OWN_PRIVATE_SEGMENT,
    surveys: OWN_PRIVATE_SEGMENT.surveys.map((id) => ({ id })),
    ...overrides,
  },
});

beforeEach(() => {
  vi.mocked(getMembershipByUserIdOrganizationId).mockResolvedValue({ role: "owner" } as never);
  vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
  vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
  // The own-private-segment write checks how many rows it updated (ENG-6957).
  prisma.segment.updateMany.mockResolvedValue({ count: 1 });
  prisma.survey.count.mockResolvedValue(1);
  // ENG-7269: no other segment nests the survey's private segment.
  prisma.$queryRaw.mockResolvedValue([]);
  // createSurvey and updateSurveyInternal wrap their core writes in prisma.$transaction; run the
  // callback with the same mocked client so per-test prisma.survey/segment mocks still apply inside
  // the transaction.
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  // Both paths also reconcile the Embedded Data tables (ENG-1978). Start every test with no existing
  // links so that reconcile is a no-op; the behaviour itself is covered by its own unit and
  // integration tests.
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
  mockedPrisma(prisma).embeddedData.create.mockResolvedValue({ id: "ed_1" });
  mockedPrisma(prisma).surveyEmbeddedData.create.mockResolvedValue({});
  // `updateSurveyInternal` re-reads the survey after its Embedded Data reconcile (ENG-3228), so that
  // read has to be answered too. Echo the last thing `survey.update` actually resolved to, which is
  // each test's own fixture for what got persisted.
  mockedPrisma(prisma).survey.findUniqueOrThrow.mockImplementation(async () => {
    const updates = mockedPrisma(prisma).survey.update.mock.results;
    for (const update of updates.toReversed()) {
      const updated = update.type === "return" ? await update.value : undefined;
      if (updated) return updated;
    }
    throw new Error("No survey.update call resolved to a survey");
  });
});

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

describe("Tests for updateSurvey", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  describe("Happy Path", () => {
    test("Updates a survey successfully", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);
      const updatedSurvey = await updateSurvey(updateSurveyInput);
      expect(updatedSurvey).toEqual(mockTransformedSurveyOutput);
    });

    test("does not persist workspaceId or id from the payload on update — pinned to the existing survey (ENG-1749)", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateSurvey(updateSurveyInput);

      const updateArg = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0];
      // workspaceId/id are the survey's tenant anchors: they must come from the existing record,
      // never the client payload, so an authorized editor cannot re-point their survey to another
      // workspace/organization on update.
      expect(updateArg?.data).not.toHaveProperty("workspaceId");
      expect(updateArg?.data).not.toHaveProperty("id");
      // …and the `where` carries the tenant anchor rather than the id alone, so the write is scoped
      // by workspace the way every other query in this file is. The value is the stored survey's,
      // never the payload's — that is what the two assertions above keep true.
      // A published survey's write also lands only on the revision it read (ADR 0069).
      expect(updateArg?.where).toEqual({
        id: updateSurveyInput.id,
        workspaceId: mockSurveyOutput.workspaceId,
        purgingAt: null,
        updatedAt: mockSurveyOutput.updatedAt,
      });
    });

    test("fills the question and answer codes the editor payload lacks before writing blocks (ENG-6782)", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateSurvey(updateSurveyInput);

      const written = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data.blocks as {
        elements: { type: string; code?: string; choices?: { code?: string }[] }[];
      }[];
      const elements = written.flatMap((block) => block.elements);
      const coded = elements.filter((element) => element.type !== "cta");
      expect(coded.length).toBeGreaterThan(0);
      expect(coded.map((element) => element.code)).toEqual(coded.map((_, index) => `q${index + 1}`));
      for (const element of coded) {
        element.choices?.forEach((choice, index) => expect(choice.code).toBe(String(index + 1)));
      }
    });

    test("keeps the stored code of an element a payload re-sends without one (ENG-6782)", async () => {
      const [firstBlock, ...otherBlocks] = mockSurveyOutput.blocks as unknown as {
        elements: Record<string, unknown>[];
      }[];
      const [firstElement, ...otherElements] = firstBlock.elements;
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
        ...mockSurveyOutput,
        blocks: [
          { ...firstBlock, elements: [{ ...firstElement, code: "age" }, ...otherElements] },
          ...otherBlocks,
        ],
      });
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateSurvey(updateSurveyInput);

      const written = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data.blocks as {
        elements: { id: string; code?: string }[];
      }[];
      expect(written[0].elements.find((element) => element.id === firstElement.id)?.code).toBe("age");
    });

    test("deletes a removed language even when it was enabled", async () => {
      // The current survey carries en (default) and de, both enabled; the update keeps only en.
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.language.findMany.mockResolvedValueOnce([mockSurveyLanguages[0].language]);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateSurvey({ ...updateSurveyInput, languages: [mockSurveyLanguages[0]] });

      const updateArg = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0];
      expect(updateArg?.data.languages).toEqual(
        expect.objectContaining({
          deleteMany: [{ languageId: mockSurveyLanguages[1].language.id }],
          updateMany: expect.arrayContaining([
            {
              where: { languageId: mockSurveyLanguages[0].language.id },
              data: { default: true, enabled: true },
            },
          ]),
        })
      );
    });

    describe("the quotas' matrix conditions (ENG-6934)", () => {
      const matrixBlock = {
        id: "clmatrixblock0000000000001",
        name: "Grid",
        elements: [
          {
            id: "grid",
            type: "matrix",
            headline: { default: "Rate" },
            required: false,
            shuffleOption: "none",
            rows: [{ id: "netflix", label: { default: "Netflix" } }],
            columns: [{ id: "good", label: { default: "Good" } }],
          },
        ],
      };
      const withMatrix = {
        ...updateSurveyInput,
        blocks: [...updateSurveyInput.blocks, matrixBlock],
      } as unknown as TSurvey;

      test("follows a matrix reorder where quotas are licensed", async () => {
        prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
        prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);
        prisma.surveyQuota.findMany.mockResolvedValueOnce([]);

        await updateSurvey(withMatrix);

        expect(getIsQuotasEnabled).toHaveBeenCalledWith(mockOrganizationOutput.id);
        expect(prisma.surveyQuota.findMany).toHaveBeenCalled();
      });

      test("leaves the quotas alone where quotas are not licensed", async () => {
        vi.mocked(getIsQuotasEnabled).mockResolvedValue(false);
        prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
        prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

        await updateSurvey(withMatrix);

        expect(prisma.surveyQuota.findMany).not.toHaveBeenCalled();
      });
    });

    // Note: Language handling tests (for languages.length > 0 fix) are covered in
    // apps/web/modules/survey/editor/lib/survey.test.ts where we have better control
    // over the test mocks. The key fix ensures languages.length > 0 (not > 1) is used.
  });

  describe("Sad Path", () => {
    test(
      "throws a ValidationError if the inputs are invalid",
      async () => {
        await expect(updateSurvey("123#" as unknown as TSurvey)).rejects.toThrow(ValidationError);
      },
      SURVEY_SERVICE_TEST_TIMEOUT_MS
    );

    test("Throws ResourceNotFoundError if the survey does not exist", async () => {
      prisma.survey.findUnique.mockRejectedValueOnce(
        new ResourceNotFoundError("Survey", updateSurveyInput.id)
      );
      await expect(updateSurvey(updateSurveyInput)).rejects.toThrow(ResourceNotFoundError);
    });

    test("should throw a DatabaseError error if there is a PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockRejectedValue(errToThrow);
      await expect(updateSurvey(updateSurveyInput)).rejects.toThrow(DatabaseError);
    });

    test("should throw an error if there is an unknown error", async () => {
      const mockErrorMessage = "Unknown error occurred";
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockRejectedValue(new Error(mockErrorMessage));
      await expect(updateSurvey(updateSurveyInput)).rejects.toThrow(Error);
    });

    // ENG-1749 sibling: the update path must not update/delete a segment from another workspace
    // even when the caller is authorized for the survey being updated.
    test("rejects a segment that belongs to another workspace", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.segment.findUnique.mockResolvedValueOnce({
        id: "clseg123456789012345678901",
        title: "Segment",
        description: null,
        isPrivate: true,
        filters: [],
        workspaceId: "clotherworkspace1234567890",
        directoryId: "clotherdirectory12345678",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await expect(
        updateSurvey({
          ...updateSurveyInput,
          type: "app",
          segment: {
            id: "clseg123456789012345678901",
            title: "Segment",
            description: null,
            isPrivate: true,
            filters: [],
            workspaceId: updateSurveyInput.workspaceId,
            surveys: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        })
      ).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.segment.delete).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    // ENG-1749 sibling: the update path (incl. drafts, skipValidation=true) must not link a language
    // from another workspace. The guard resolves the language's workspace from the DB, so a request
    // that LIES about language.workspaceId (claiming this survey's workspace) is still rejected.
    test("rejects a language whose real (DB) workspace differs, even when the input claims otherwise", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      vi.mocked(prisma.language.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        { id: "cllangforeign00000000001", workspaceId: "clforeignws0000000000001" },
      ]);

      await expect(
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            languages: [
              {
                language: {
                  id: "cllangforeign00000000001",
                  createdAt: new Date(),
                  updatedAt: new Date(),
                  code: "de",
                  alias: null,
                  workspaceId: updateSurveyInput.workspaceId, // the lie: claims the survey's own workspace
                },
                default: true,
                enabled: true,
              },
            ],
          },
          true
        )
      ).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.language.findMany).toHaveBeenCalledWith({
        where: { id: { in: ["cllangforeign00000000001"] } },
        select: { id: true, workspaceId: true },
      });
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("rejects a language id that does not exist (absent from the DB result)", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      vi.mocked(prisma.language.findMany, { partial: true, deep: true }).mockResolvedValueOnce([]);

      await expect(
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            languages: [
              {
                language: {
                  id: "cllangmissing0000000001",
                  createdAt: new Date(),
                  updatedAt: new Date(),
                  code: "de",
                  alias: null,
                  workspaceId: updateSurveyInput.workspaceId,
                },
                default: true,
                enabled: true,
              },
            ],
          },
          true
        )
      ).rejects.toThrow(ResourceNotFoundError);
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    // ENG-6957 (and ENG-1749/ENG-1920 before it): segment.surveys comes from the client. A save writes
    // only its own private segment's filters and connects no other survey, whatever workspace it is in.
    test("connects none of the other surveys listed in segment.surveys (app survey update)", async () => {
      // Draft row and draft payload: this exercises the skip-validation path, which the
      // ENG-1939/ENG-2115 guard restricts to draft-to-draft writes.
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      }); // segment.id belongs to the survey workspace's directory (passes the segment guard)
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: {
            ...OWN_PRIVATE_SEGMENT,
            surveys: [updateSurveyInput.id, "clvictimsurvey0000000001", "clforeignsurvey000000001"],
          },
        } as never,
        true
      );

      expect(prisma.survey.findMany).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.segment.updateMany).toHaveBeenCalledWith({
        where: {
          id: OWN_PRIVATE_SEGMENT.id,
          workspaceId: updateSurveyInput.workspaceId,
          isPrivate: true,
          surveys: { some: { id: updateSurveyInput.id }, every: { id: updateSurveyInput.id } },
          filters: { equals: [] },
        },
        data: { filters: [] },
      });
      expect(prisma.survey.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: { segment: expect.anything() } })
      );
    });

    describe("an own segment's new filters hold the keys they name (ENG-7746)", () => {
      const planFilters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
        },
      ] as unknown as TBaseFilters;
      const save = () =>
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: { ...OWN_PRIVATE_SEGMENT, filters: planFilters },
          } as never,
          true
        );

      beforeEach(() => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
        mockedPrisma(prisma).segment.findUnique.mockResolvedValue({ directoryId: mockDirectoryId });
        mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      });

      test("holds them in the save's transaction before writing the filters", async () => {
        await save();

        expect(holdSegmentFilterAttributeKeys).toHaveBeenCalledWith(prisma, {
          directoryId: mockDirectoryId,
          filters: planFilters,
          segmentId: expect.any(String),
        });
        expect(vi.mocked(holdSegmentFilterAttributeKeys).mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(prisma.segment.updateMany).mock.invocationCallOrder[0]
        );
      });

      test("refuses a key deleted since, and writes nothing", async () => {
        vi.mocked(holdSegmentFilterAttributeKeys).mockRejectedValueOnce(
          new InvalidInputError("Contact attribute key 'plan' was not found in this contact directory")
        );

        await expect(save()).rejects.toThrow(InvalidInputError);
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });
    });

    // A v3 targeting write locks the segment, then the survey: the editor's save takes them in the same
    // order, so two saves of one survey wait for each other instead of deadlocking.
    test("writes its own segment's filters before the survey row", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({ directoryId: mockDirectoryId });
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        { ...updateSurveyInput, status: "draft", type: "app", segment: OWN_PRIVATE_SEGMENT } as never,
        true
      );

      const segmentWrittenAt = vi.mocked(prisma.segment.updateMany).mock.invocationCallOrder[0];
      const surveyWrittenAt = vi.mocked(prisma.survey.update).mock.invocationCallOrder[0];
      expect(segmentWrittenAt).toBeLessThan(surveyWrittenAt);
    });

    // ENG-6957: a segment other surveys use is edited through the segment endpoints, which hold
    // `workspace.write`; nor does a save write a segment the survey is not on.
    test.each([
      ["a shared segment the survey is on", { isPrivate: false }],
      [
        "a private segment another survey also uses",
        { surveys: [{ id: updateSurveyInput.id }, { id: "clothersurvey00000000001" }] },
      ],
    ])("does not write %s", async (_case, overrides) => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(
        draftSurveyWithOwnPrivateSegment(overrides)
      );
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        { ...updateSurveyInput, status: "draft", type: "app", segment: OWN_PRIVATE_SEGMENT } as never,
        true
      );

      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    });

    test("does not write a segment the survey is not on, nor link it unless segment.surveys names it", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: { ...OWN_PRIVATE_SEGMENT, id: "clotherssegment000000001", surveys: [] },
        } as never,
        true
      );

      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.segment.findUnique).toHaveBeenCalledTimes(1); // the workspace guard only
      expect(prisma.segment.findFirst).not.toHaveBeenCalled();
    });

    test("ignores a segment without an id, even one that names the survey", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: { ...OWN_PRIVATE_SEGMENT, id: undefined, surveys: [updateSurveyInput.id] },
        } as never,
        true
      );

      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.segment.findUnique).not.toHaveBeenCalled();
      expect(prisma.segment.findFirst).not.toHaveBeenCalled();
    });

    test("refuses the save when the own segment changed since it was read", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      prisma.segment.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", type: "app", segment: OWN_PRIVATE_SEGMENT } as never,
          true
        )
      ).rejects.toThrow(SurveySegmentChangedError);
      // Refused inside the save's transaction, so the survey's write rolls back with it.
      await expect(vi.mocked(prisma.$transaction).mock.results[0].value).rejects.toThrow(
        SurveySegmentChangedError
      );
    });

    test("keeps a failed segment write's error, which can quote the filters, off the thrown one", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      prisma.segment.updateMany.mockRejectedValueOnce(new Error("filters: secret-attribute-value"));

      const error: unknown = await updateSurveyInternal(
        { ...updateSurveyInput, status: "draft", type: "app", segment: OWN_PRIVATE_SEGMENT } as never,
        true
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Error updating survey");
      expect(error).not.toHaveProperty("cause");
    });

    test("links the survey to a shared segment that segment.surveys names it on", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      mockedPrisma(prisma).segment.findFirst.mockResolvedValueOnce({ isPrivate: false, filters: [] });
      mockedPrisma(prisma).survey.update.mockResolvedValue({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: {
            ...OWN_PRIVATE_SEGMENT,
            id: "clsharedsegment000000001",
            isPrivate: false,
            surveys: [updateSurveyInput.id, "clvictimsurvey0000000001"],
          },
        } as never,
        true
      );

      expect(prisma.survey.update).toHaveBeenCalledWith({
        where: { id: updateSurveyInput.id, workspaceId: updateSurveyInput.workspaceId },
        data: {
          segment: {
            connect: {
              id: "clsharedsegment000000001",
              isPrivate: false,
              directoryId: mockDirectoryId,
            },
          },
        },
        select: { id: true },
      });
      // The target is looked up inside the survey workspace's directory (decision 24).
      expect(prisma.segment.findFirst).toHaveBeenCalledWith({
        where: { id: "clsharedsegment000000001", directoryId: mockDirectoryId },
        select: { isPrivate: true, filters: true },
      });
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    });

    test("refuses to link the survey to another survey's private segment", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      mockedPrisma(prisma).segment.findFirst.mockResolvedValueOnce({ isPrivate: true, filters: [] });

      await expect(
        updateSurveyInternal(
          // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              ...OWN_PRIVATE_SEGMENT,
              id: "clotherssegment000000001",
              surveys: [updateSurveyInput.id],
            },
          } as Parameters<typeof updateSurveyInternal>[0],
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    });

    // ENG-6957: leaving app targeting acts on the segment the survey is stored with, not on the one the
    // client sent, and keeps a private segment another survey still uses.
    test("leaving app targeting unlinks the stored segment and deletes it only when unused", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      prisma.survey.updateMany.mockResolvedValueOnce({ count: 1 });
      mockedPrisma(prisma).survey.update.mockResolvedValue({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "link",
          segment: { ...OWN_PRIVATE_SEGMENT, id: "clotherssegment000000001" },
        } as never,
        true
      );

      // The client's segment id is not even looked up: the stored segment decides.
      expect(prisma.segment.findUnique).not.toHaveBeenCalled();
      expect(prisma.survey.updateMany).toHaveBeenCalledWith({
        where: {
          id: updateSurveyInput.id,
          workspaceId: updateSurveyInput.workspaceId,
          segmentId: OWN_PRIVATE_SEGMENT.id,
        },
        data: { segmentId: null },
      });
      // One guarded DELETE: private, no survey left, and (ENG-7269) no other segment nesting it. The other
      // raw call is the survey lock a save writing a link survey takes (no Pop-up may show it).
      const segmentDeletes = vi
        .mocked(prisma.$executeRaw)
        .mock.calls.filter((call) => call.slice(1).includes(OWN_PRIVATE_SEGMENT.id));
      expect(segmentDeletes).toHaveLength(1);
      expect(segmentDeletes[0].slice(1)).toEqual(
        expect.arrayContaining([OWN_PRIVATE_SEGMENT.id, updateSurveyInput.workspaceId])
      );
      expect(prisma.segment.delete).not.toHaveBeenCalled();
    });

    test("leaving app targeting refuses when the survey moved to another segment since it was read", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      prisma.survey.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", type: "link", segment: null } as never,
          true
        )
      ).rejects.toThrow(SurveySegmentChangedError);
      expect(prisma.segment.deleteMany).not.toHaveBeenCalled();
      // Refused inside the save's transaction, so the survey's write rolls back with it.
      await expect(vi.mocked(prisma.$transaction).mock.results[0].value).rejects.toThrow(
        SurveySegmentChangedError
      );
    });

    // ENG-7561: an app survey saved without a segment is linked to a private segment that no other survey
    // uses, never to a shared one, or one of other surveys, that holds its id as title.
    describe("an app survey saved without a segment (ENG-7561)", () => {
      const switchToApp = () =>
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", type: "app", segment: null } as never,
          true
        );
      const connectOrCreateOf = () =>
        vi
          .mocked(prisma.survey.update)
          .mock.calls.map(([args]) => (args.data as { segment?: { connectOrCreate?: unknown } }).segment)
          .find((segment) => segment?.connectOrCreate)?.connectOrCreate as {
          where: Record<string, unknown>;
          create: Record<string, unknown>;
        };

      beforeEach(() => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
          segment: null,
        });
        // The survey row is written first; the segment link is the update after it.
        vi.mocked(prisma.survey.update).mockResolvedValueOnce(mockSurveyOutput);
        vi.mocked(prisma.survey.update).mockResolvedValue(mockSurveyOutput);
        vi.mocked(prisma.segment.findMany).mockResolvedValue([]);
      });

      test("connects only a private segment of its own, or creates one", async () => {
        await switchToApp();

        const { where, create } = connectOrCreateOf();
        expect(where).toMatchObject({
          directoryId_title: { directoryId: mockDirectoryId, title: updateSurveyInput.id },
          isPrivate: true,
          surveys: { every: { id: updateSurveyInput.id } },
        });
        expect(create).toMatchObject({ title: updateSurveyInput.id, isPrivate: true, filters: [] });
      });

      test.each([
        ["a shared segment", { isPrivate: false, directoryId: mockDirectoryId, surveys: [] }],
        [
          "a private segment another survey uses",
          { isPrivate: true, directoryId: mockDirectoryId, surveys: [{ id: "other" }] },
        ],
        [
          "a private segment of another directory (the previous release's workspace index)",
          { isPrivate: true, directoryId: "other-directory", surveys: [] },
        ],
      ])(
        "is refused, as input, before any segment write, when %s holds its id as title",
        async (_label, holder) => {
          mockedPrisma(prisma).segment.findMany.mockResolvedValueOnce([holder]);

          await expect(switchToApp()).rejects.toThrow(
            new InvalidInputError(SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE)
          );
          expect(connectOrCreateOf()).toBeUndefined();
          expect(vi.mocked(prisma.segment.findMany).mock.calls.at(-1)?.[0]).toMatchObject({
            where: {
              title: updateSurveyInput.id,
              OR: [{ workspaceId: mockSurveyOutput.workspaceId }, { directoryId: mockDirectoryId }],
            },
          });
        }
      );

      test("in a workspace without a directory, looks only by workspace and takes its own segment left in a former directory", async () => {
        vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null);
        mockedPrisma(prisma).segment.findMany.mockResolvedValueOnce([
          {
            isPrivate: true,
            directoryId: "former-directory",
            workspaceId: mockSurveyOutput.workspaceId,
            surveys: [],
          },
        ]);

        await switchToApp();

        expect(vi.mocked(prisma.segment.findMany).mock.calls.at(-1)?.[0]).toMatchObject({
          where: { title: updateSurveyInput.id, OR: [{ workspaceId: mockSurveyOutput.workspaceId }] },
        });
        expect(connectOrCreateOf().where).toMatchObject({
          workspaceId_title: { workspaceId: mockSurveyOutput.workspaceId, title: updateSurveyInput.id },
        });
      });

      test("takes its own private segment, no other survey on it", async () => {
        mockedPrisma(prisma).segment.findMany.mockResolvedValueOnce([
          { isPrivate: true, directoryId: mockDirectoryId, surveys: [] },
        ]);

        await switchToApp();

        expect(connectOrCreateOf()).toBeDefined();
      });

      test("answers a clash on a title it read as free as a concurrent save (409), not as input", async () => {
        vi.mocked(prisma.survey.update).mockReset();
        vi.mocked(prisma.survey.update)
          .mockResolvedValueOnce(mockSurveyOutput)
          .mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
              code: "P2002",
              clientVersion: "test",
            })
          );

        await expect(switchToApp()).rejects.toThrow(SurveySegmentChangedError);
      });

      test("keeps any other write failure what it was", async () => {
        const lost = new Error("connection lost");
        vi.mocked(prisma.survey.update).mockReset();
        vi.mocked(prisma.survey.update).mockResolvedValueOnce(mockSurveyOutput).mockRejectedValueOnce(lost);

        const failure = await switchToApp().catch((error: unknown) => error);

        expect(failure).toBe(lost);
      });
    });

    // ENG-2305: the draft save (skipValidation=true) deliberately skips full semantic validation,
    // but the filter tree BOUNDS must hold unconditionally — an over-bounds tree persisted through
    // a draft would break every consumer that parses the row back (publish validation, clone,
    // evaluation).
    test("rejects an over-bounds segment filter tree even when validation is skipped (draft save)", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      }); // segment belongs to the survey's workspace (passes the segment guard)

      // One node over the tree-wide cap. Junk-shaped on purpose: the bounds walk counts raw nodes
      // without requiring valid filter shapes, exactly what an unvalidated draft can carry.
      const overBoundsFilters = Array.from({ length: MAX_SEGMENT_FILTERS_PER_TREE + 1 }, (_, index) => ({
        id: `f_${index}`,
        connector: index === 0 ? null : "and",
        resource: {},
      }));

      await expect(
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: "clownsegment000000000001",
              title: "seg",
              description: null,
              isPrivate: false,
              filters: overBoundsFilters,
              workspaceId: updateSurveyInput.workspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as unknown as Parameters<typeof updateSurveyInternal>[0],
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    // Locks the draft UX the bounds check must not regress: a half-built (semantically invalid,
    // within-bounds) filter tree still saves when validation is skipped.
    test("still saves a draft whose segment filters are within bounds but semantically invalid", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce({
        ...mockSurveyOutput,
        status: "draft",
      });

      // Fails ZSegmentFilters (junk leaf shape, non-cuid id) but is far inside every tree bound.
      const halfBuiltFilters = [{ id: "f1", connector: null, resource: { root: { type: "attribute" } } }];

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: { ...OWN_PRIVATE_SEGMENT, filters: halfBuiltFilters },
        } as never,
        true
      );

      expect(prisma.segment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: OWN_PRIVATE_SEGMENT.id }),
          data: { filters: halfBuiltFilters },
        })
      );
    });

    describe("advanced targeting on a survey save (ENG-7267)", () => {
      const SEGMENT_ID = "clownsegment000000000001";
      const attributeFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "a@b.com",
          },
        },
      ];
      const selfReferencingFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            root: { type: "segment", segmentId: SEGMENT_ID },
            qualifier: { operator: "userIsIn" },
            value: SEGMENT_ID,
          },
        },
      ];
      const SHARED_SEGMENT_ID = createId();
      // The stored survey's own private segment, as `getSurvey` reads it (connected surveys as `{ id }`).
      const ownSegment = (filters: unknown) => ({
        id: SEGMENT_ID,
        title: updateSurveyInput.id,
        description: null,
        isPrivate: true,
        filters,
        workspaceId: updateSurveyInput.workspaceId,
        surveys: [{ id: updateSurveyInput.id }],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const save = (filters: unknown) =>
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: SEGMENT_ID,
              title: updateSurveyInput.id,
              description: null,
              isPrivate: true,
              filters,
              workspaceId: updateSurveyInput.workspaceId,
              surveys: [updateSurveyInput.id],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as TSurvey,
          true
        );

      beforeEach(() => {
        // Since ENG-6957 a save writes filters only to the survey's own private segment, so that is the
        // segment these tests save through.
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
          segment: ownSegment([]),
        });
        mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
          directoryId: mockDirectoryId,
          workspaceId: updateSurveyInput.workspaceId,
        });
        mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      });

      test("refuses new filters when the organization has no Contacts licence", async () => {
        vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(false);

        await expect(save(attributeFilters)).rejects.toThrow(OperationNotAllowedError);

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("saves new filters when the organization has the Contacts licence", async () => {
        await save(attributeFilters);

        expect(getIsContactsEnabled).toHaveBeenCalledWith(mockOrganizationOutput.id);
        expect(prisma.segment.updateMany).toHaveBeenCalled();
      });

      test("refuses filters that add a nested private segment, even as a malformed node (ENG-7269)", async () => {
        const privateSegmentId = "clprivatesegment000000001";
        mockedPrisma(prisma).segment.findMany.mockResolvedValue([
          { id: privateSegmentId, isPrivate: true, filters: [] },
        ]);

        await expect(save([{ type: "segment", segmentId: privateSegmentId }])).rejects.toThrow(
          "A segment filter can't use a survey's own targeting segment"
        );
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses changed filters while another segment nests the survey's segment (ENG-7269)", async () => {
        prisma.$queryRaw.mockResolvedValue([{ nested: true }]);

        await expect(save(attributeFilters)).rejects.toThrow(
          "This survey's targeting is used inside another segment, so changing it would change other surveys' targeting. Remove it from that segment first."
        );
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("keeps saving without asking for the licence when the filters are empty", async () => {
        await save([]);

        expect(getIsContactsEnabled).not.toHaveBeenCalled();
        expect(prisma.segment.updateMany).toHaveBeenCalled();
      });

      test("keeps saving unchanged filters after the licence lapsed", async () => {
        vi.mocked(getIsContactsEnabled).mockResolvedValue(false);
        prisma.survey.findUnique.mockReset();
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
          segment: ownSegment(attributeFilters),
        });

        await save(attributeFilters);

        expect(getIsContactsEnabled).not.toHaveBeenCalled();
        expect(prisma.segment.updateMany).toHaveBeenCalled();
      });

      test("refuses a self-reference nested in a group, and one inside filters that fail the schema", async () => {
        const nested = [{ id: createId(), connector: null, resource: selfReferencingFilters }];
        await expect(save(nested)).rejects.toThrow("Recursive segment filter is not allowed");

        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
          segment: ownSegment([]),
        });
        mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
          directoryId: mockDirectoryId,
          workspaceId: updateSurveyInput.workspaceId,
        });
        const malformed = [
          ...selfReferencingFilters,
          { id: "junk", resource: { root: { type: "attribute" } } },
        ];
        await expect(save(malformed)).rejects.toThrow("Recursive segment filter is not allowed");
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("asks for the licence when half-built draft filters change", async () => {
        vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(false);
        const halfBuilt = [{ id: "f1", connector: null, resource: { root: { type: "attribute" } } }];

        await expect(save(halfBuilt)).rejects.toThrow(OperationNotAllowedError);
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      // Since ENG-6957, linking another segment makes the survey take on that segment's stored filters,
      // whatever filters the client sends with it, so the licence is asked on those.
      test("refuses linking a shared segment with stored filters without the licence, whatever filters are sent", async () => {
        vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(false);
        mockedPrisma(prisma).segment.findFirst.mockResolvedValue({
          isPrivate: false,
          filters: attributeFilters,
        });

        const link = updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: SHARED_SEGMENT_ID,
              title: "shared",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: updateSurveyInput.workspaceId,
              surveys: [updateSurveyInput.id],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          true
        );

        await expect(link).rejects.toThrow(OperationNotAllowedError);
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("refuses filters that name their own segment", async () => {
        await expect(save(selfReferencingFilters)).rejects.toThrow("Recursive segment filter is not allowed");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("refuses an over-deep draft filter tree before walking it", async () => {
        // Deep enough to overflow a recursive walk; the iterative bounds check must refuse it first.
        let deep: unknown = attributeFilters;
        for (let level = 0; level < MAX_SEGMENT_FILTER_DEPTH * 400; level++) {
          deep = [{ id: createId(), connector: null, resource: deep }];
        }

        await expect(save(deep)).rejects.toThrow("nested too deeply");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses an over-deep malformed array, which is not a filter group", async () => {
        let deep: unknown = [];
        for (let level = 0; level < MAX_SEGMENT_FILTER_DEPTH * 400; level++) deep = [deep];

        await expect(save(deep)).rejects.toThrow("nested too deeply");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses a resource-object chain that the array measure cannot see", async () => {
        let resource: unknown = { root: { type: "attribute" } };
        for (let level = 0; level < 20_000; level++) resource = { resource };

        await expect(save([{ id: createId(), connector: null, resource }])).rejects.toThrow(
          "nested too deeply"
        );

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses a draft whose filters are not an array", async () => {
        await expect(save("junk")).rejects.toThrow("Invalid user segment filters");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses null draft filters instead of writing them raw", async () => {
        await expect(save(null)).rejects.toThrow("Invalid user segment filters");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses deeply nested filter values before the equality check", async () => {
        // The draft save compares the tree with `isDeepStrictEqual`, which recurses: a deep value must be
        // refused by the bounds before it reaches that comparison.
        let value: unknown = "x";
        for (let level = 0; level <= MAX_RAW_FILTER_NESTING; level++) value = { value };
        const filters = [{ ...attributeFilters[0], resource: { ...attributeFilters[0].resource, value } }];

        await expect(save(filters)).rejects.toThrow("values are nested too deeply");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses an indirect recursion hidden in filters that fail the schema", async () => {
        const otherSegmentId = createId();
        const referenceToThisSegment = [
          {
            id: createId(),
            connector: null,
            resource: { root: { type: "segment", segmentId: SEGMENT_ID } },
          },
        ];
        mockedPrisma(prisma).segment.findMany.mockResolvedValueOnce([
          { id: otherSegmentId, filters: referenceToThisSegment },
        ]);

        const malformed = [
          {
            id: createId(),
            connector: null,
            resource: { root: { type: "segment", segmentId: otherSegmentId } },
          },
          { id: "junk", resource: { root: { type: "attribute" } } },
        ];

        await expect(save(malformed)).rejects.toThrow("Recursive segment filter is not allowed");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });
    });

    // ENG-2305 sibling of the filter-tree gate: on the draft path segment.surveys is just as
    // unvalidated as the filter tree (ZSurveyDraft.segment is an untyped record), so the id-format
    // rule and MAX_SEGMENT_SURVEYS cap must hold unconditionally — BEFORE the ids drive the batched
    // workspace lookup. An over-limit or junk draft must perform no survey queries at all.
    test("rejects an over-cap segment.surveys list on the draft path without any survey lookup", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });

      // Every id is a valid cuid2 — only the cap can reject this list.
      const overCapSurveys = Array.from({ length: MAX_SEGMENT_SURVEYS + 1 }, () => createId());

      await expect(
        updateSurveyInternal(
          // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: "clownsegment000000000001",
              title: "seg",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: updateSurveyInput.workspaceId,
              surveys: overCapSurveys,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as Parameters<typeof updateSurveyInternal>[0],
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.findMany).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("rejects a non-id junk string in segment.surveys on the draft path without any survey lookup", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });

      await expect(
        updateSurveyInternal(
          // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: "clownsegment000000000001",
              title: "seg",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: updateSurveyInput.workspaceId,
              surveys: ["not-a-survey-id"],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as Parameters<typeof updateSurveyInternal>[0],
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.findMany).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    // Archived surveys are read-only on every write path that flows through updateSurveyInternal
    // (editor save, summary status dropdown, v1/v3 update) — not just the v3 API layer.
    test("rejects updating an archived survey and does not write", async () => {
      vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
        ...mockSurveyOutput,
        archivedAt: new Date(),
      });

      await expect(updateSurveyInternal({ ...updateSurveyInput }, true)).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    describe("default language change", () => {
      const withDefault = (code: string) =>
        mockSurveyLanguages.map((surveyLanguage) => ({
          ...surveyLanguage,
          default: surveyLanguage.language.code === code,
        }));

      test("refuses a default language change when the survey has responses and does not write", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(1);
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );

        await expect(
          updateSurveyInternal({ ...updateSurveyInput, languages: withDefault("de"), status: "draft" }, true)
        ).rejects.toThrow(InvalidInputError);

        expect(prisma.response.count).toHaveBeenCalledWith({ where: { surveyId: mockSurveyOutput.id } });
        // Refused before the transaction, so a targeting edit in the same save is not left committed.
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("compares language ids, so a payload cannot hide a change behind a copied language code", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(1);
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );
        // German's id marked as the default, carrying English's code.
        const forged = mockSurveyLanguages.map((surveyLanguage) => ({
          ...surveyLanguage,
          default: surveyLanguage.language.code === "de",
          language: { ...surveyLanguage.language, code: "en" },
        }));

        await expect(
          updateSurveyInternal({ ...updateSurveyInput, languages: forged, status: "draft" }, true)
        ).rejects.toThrow(InvalidInputError);

        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("refuses a draft payload that lists languages but marks none as the default", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(1);
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );
        // Every flag false: the write would clear the stored default.
        const noDefault = mockSurveyLanguages.map((surveyLanguage) => ({
          ...surveyLanguage,
          default: false,
        }));

        await expect(
          updateSurveyInternal({ ...updateSurveyInput, languages: noDefault, status: "draft" }, true)
        ).rejects.toThrow(InvalidInputError);

        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("refuses in the transaction when the stored default moved after the save read the survey", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );
        // The payload keeps English, but a concurrent save has made German the stored default.
        mockedPrisma(prisma).surveyLanguage.findFirst.mockResolvedValueOnce({
          languageId: mockSurveyLanguages[1].language.id,
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(1);

        await expect(
          updateSurveyInternal({ ...updateSurveyInput, languages: withDefault("en"), status: "draft" }, true)
        ).rejects.toThrow(InvalidInputError);

        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      // The response check locks the survey row; a v3 targeting write locks the segment, then the survey.
      // The save's own segment write goes first, so the two wait for each other rather than deadlock.
      test("writes its own segment's filters before the default language check locks the survey", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...draftSurveyWithOwnPrivateSegment(),
          type: "app",
        });
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );
        mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({ directoryId: mockDirectoryId });
        // The stored default differs from the payload's, so the check locks the survey row.
        mockedPrisma(prisma).surveyLanguage.findFirst.mockResolvedValueOnce({
          languageId: mockSurveyLanguages[1].language.id,
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(0);
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce(mockSurveyOutput);

        await updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: OWN_PRIVATE_SEGMENT,
            languages: withDefault("en"),
          } as never,
          true
        );

        const queries = vi.mocked(prisma.$queryRaw).mock;
        const surveyLockedAt = queries.calls
          .map((call, index) => [(call[0] as unknown as string[]).join(""), index] as const)
          .filter(([sql]) => sql.includes("FOR UPDATE"))
          .map(([, index]) => queries.invocationCallOrder[index]);
        expect(surveyLockedAt).toHaveLength(1);
        expect(vi.mocked(prisma.segment.updateMany).mock.invocationCallOrder[0]).toBeLessThan(
          surveyLockedAt[0]
        );
      });

      test("does not look at responses when the default language stays the same", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce(mockSurveyOutput);
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );

        await updateSurveyInternal(
          { ...updateSurveyInput, languages: withDefault("en"), status: "draft" },
          true
        );

        expect(prisma.response.count).not.toHaveBeenCalled();
      });
    });

    // ENG-3944: a date question's order locks once the survey has responses, checked inside the save.
    describe("date order lock (ENG-3944)", () => {
      const dateElement = (format: string) => ({
        id: "born",
        type: "date",
        headline: { default: "Born on" },
        required: false,
        format,
      });
      const withElement = (element: unknown) => [{ id: "block1", name: "Block 1", elements: [element] }];
      const stored = {
        ...mockSurveyOutput,
        status: "draft" as const,
        blocks: withElement(dateElement("M-d-y")),
      };
      const incoming = (format: string) =>
        ({ ...updateSurveyInput, status: "draft", blocks: withElement(dateElement(format)) }) as never;

      test("refuses a changed order once the survey has responses, after locking the survey row", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(stored);
        vi.mocked(prisma.response.findFirst, { partial: true }).mockResolvedValueOnce({ id: "response-1" });

        await expect(updateSurveyInternal(incoming("y-M-d"))).rejects.toThrow(
          /order of date question "born"/
        );

        const lockQuery = vi
          .mocked(prisma.$queryRaw)
          .mock.calls.find(([sql]) => (sql as unknown as string[]).join("").includes("FOR UPDATE"));
        expect(lockQuery).toBeDefined();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("saves a changed order while the survey has no responses", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(stored);
        vi.mocked(prisma.response.findFirst).mockResolvedValueOnce(null);
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce(mockSurveyOutput);

        await updateSurveyInternal(incoming("y-M-d"));

        expect(prisma.survey.update).toHaveBeenCalled();
      });

      test("does not read responses when no order changes", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(stored);
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce(mockSurveyOutput);

        await updateSurveyInternal(incoming("M-d-y"));

        expect(prisma.response.findFirst).not.toHaveBeenCalled();
      });

      test("compares against the order stored under the lock, not the copy read before the save", async () => {
        // Another save changed the order to y-M-d after this save read the survey; this one sends M-d-y back.
        const storedNow = {
          ...mockSurveyOutput,
          status: "draft" as const,
          blocks: withElement(dateElement("y-M-d")),
        };
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(storedNow);
        vi.mocked(prisma.response.findFirst, { partial: true }).mockResolvedValueOnce({ id: "response-1" });

        await expect(updateSurveyInternal(incoming("M-d-y"))).rejects.toThrow(
          /order of date question "born"/
        );
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });
    });

    // ENG-6783: the published lock holds on the editor save and v1 PUT, which both land here.
    describe("published lock (ENG-6783)", () => {
      const choiceElement = (overrides: Record<string, unknown> = {}) => ({
        id: "fruit",
        type: "multipleChoiceSingle",
        headline: { default: "Pick one" },
        required: false,
        code: "fruit",
        shuffleOption: "none",
        choices: [
          { id: "apple", label: { default: "Apple" }, code: "1" },
          { id: "pear", label: { default: "Pear" }, code: "2" },
          { id: "plum", label: { default: "Plum" }, code: "3" },
        ],
        ...overrides,
      });
      const withElement = (element: unknown) => [{ id: "block1", name: "Block 1", elements: [element] }];
      const stored = (status: Survey["status"]) => ({
        ...mockSurveyOutput,
        status,
        blocks: withElement(choiceElement()),
      });
      const incoming = (element: unknown, status = "inProgress") =>
        ({ ...updateSurveyInput, status, blocks: withElement(element) }) as never;

      test.each([
        ["a question code", { code: "renamed" }, /question code "fruit"/],
        [
          "option text",
          {
            choices: [
              { id: "apple", label: { default: "Apples" }, code: "1" },
              { id: "pear", label: { default: "Pear" }, code: "2" },
              { id: "plum", label: { default: "Plum" }, code: "3" },
            ],
          },
          /text of option "apple"/,
        ],
        [
          "an answer code",
          {
            choices: [
              { id: "apple", label: { default: "Apple" }, code: "7" },
              { id: "pear", label: { default: "Pear" }, code: "2" },
              { id: "plum", label: { default: "Plum" }, code: "3" },
            ],
          },
          /answer code "1"/,
        ],
        [
          "an option deleted",
          {
            choices: [
              { id: "apple", label: { default: "Apple" }, code: "1" },
              { id: "pear", label: { default: "Pear" }, code: "2" },
            ],
          },
          /option "plum".*cannot be deleted/,
        ],
        ["the question type", { type: "multipleChoiceMulti" }, /type of question "fruit"/],
        [
          "an isDraft flag the stored element does not have",
          { isDraft: true, code: "renamed" },
          /question code/,
        ],
      ])("refuses %s on a published survey and does not write", async (_label, change, message) => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored("inProgress"));

        const attempt = updateSurveyInternal(incoming(choiceElement(change)));

        await expect(attempt).rejects.toThrow(InvalidInputError);
        await expect(attempt).rejects.toThrow(/^published_survey_locked: /);
        await expect(attempt).rejects.toThrow(message);
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test.each(["paused", "completed"] as const)("also applies to a %s survey", async (status) => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored(status));

        await expect(
          updateSurveyInternal(incoming(choiceElement({ code: "renamed" }), status))
        ).rejects.toThrow(/^published_survey_locked: /);
      });

      test("does not apply to a draft", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored("draft"));
        mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

        await updateSurveyInternal(incoming(choiceElement({ code: "renamed" }), "draft"), true);

        expect(prisma.survey.update).toHaveBeenCalledTimes(1);
      });

      test("saves an unlocked option text and keeps the replaced one as its earlier text (ADR 0069)", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored("inProgress"));
        prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);
        const renamed = {
          choices: [
            {
              id: "apple",
              label: { default: "Apples" },
              code: "1",
              earlierLabels: { default: ["Sent by client"] },
            },
            { id: "pear", label: { default: "Pear" }, code: "2" },
            { id: "plum", label: { default: "Plum" }, code: "3" },
          ],
        };

        await updateSurveyInternal(incoming(choiceElement(renamed)), false, {
          unlockedOptionTexts: [
            { elementId: "fruit", list: "choices", optionId: "apple", language: "default" },
          ],
        });

        const written = prisma.survey.update.mock.calls[0][0].data.blocks as {
          elements: { choices: Record<string, unknown>[] }[];
        }[];
        expect(written[0].elements[0].choices[0]).toMatchObject({
          id: "apple",
          label: { default: "Apples" },
          earlierLabels: { default: ["Apple"] },
        });
      });

      test("allows adding an option and editing the headline on a published survey", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored("inProgress"));
        prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

        await updateSurveyInternal(
          incoming(
            choiceElement({
              headline: { default: "Pick one, please" },
              choices: [...choiceElement().choices, { id: "fig", label: { default: "Fig" }, code: "4" }],
            })
          )
        );

        expect(prisma.survey.update).toHaveBeenCalledTimes(1);
      });
    });

    describe("Feedback source reconciliation (ENG-2064)", () => {
      // The blocks that come back from prisma.survey.update, deliberately distinguishable from the
      // caller's payload. Reconciling against the payload deletes mappings for questions that are
      // still stored: a partial update that omits blocks leaves them untouched in the database
      // (see the `updatedSurvey.blocks?.length` guard above), so its empty payload must not be read
      // as "this survey has no questions".
      const persistedBlocks: TSurveyBlock[] = [
        {
          id: "persisted-block",
          name: "Persisted",
          elements: [
            {
              id: "el-persisted",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Persisted" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
      ];

      test("reconciles against the persisted blocks, not the caller's payload", async () => {
        // Draft + skipValidation is the survey editor's own save path, and the one that can send a
        // payload whose blocks differ from what ends up stored. ENG-1939/ENG-2115 gate BOTH sides of
        // the transition, so the stored survey and the payload both have to be drafts.
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          blocks: persistedBlocks,
        });

        await updateSurveyInternal({ ...updateSurveyInput, status: "draft", blocks: [] }, true);

        expect(scheduleFeedbackSourceReconciliation).toHaveBeenCalledWith(
          updateSurveyInput.id,
          mockSurveyOutput.workspaceId,
          persistedBlocks
        );
      });

      // Reconciliation runs after the survey row is committed, so it must not be able to turn a
      // successful save into a user-visible error. The helper owns that guarantee (it never
      // rejects — see reconcile.test.ts); this pins the ordering the guarantee depends on.
      test("reconciles only after the survey row has been written", async () => {
        prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
        prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

        await updateSurvey(updateSurveyInput);

        const updateOrder = vi.mocked(prisma.survey.update).mock.invocationCallOrder[0];
        const reconcileOrder = vi.mocked(scheduleFeedbackSourceReconciliation).mock.invocationCallOrder[0];
        expect(reconcileOrder).toBeGreaterThan(updateOrder);
      });
    });
  });

  /**
   * ENG-1839. This is the create-time layer `ZSurveyHiddenFields` deliberately cannot be: the same
   * schema parses surveys loaded from the database, so it has to stay lenient. Without a guard here,
   * `PUT /api/v1/management/surveys/<id>` creates a hidden field that can never receive a value.
   *
   * The grandfather cases are the load-bearing ones: surveys in production already declare
   * `country`, `url`, `source`, `browser`, and this ticket must not rename or break any of them.
   */
  describe("the embeddedFields carrier (ENG-3228)", () => {
    /** One typed, defaulted, locked ingested field — none of which the legacy columns can carry. */
    const typedPlan = {
      field: {
        key: null,
        name: "plan",
        source: "ingested" as const,
        dataType: "number" as const,
        defaultValue: 7,
        locked: true,
      },
      link: { storageKey: "plan" },
    };

    const updateWith = (embeddedFields: unknown[]) =>
      updateSurvey({ ...updateSurveyInput, embeddedFields } as never);

    test("writes authoritative rows and compatible legacy columns in the same transaction", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateWith([
        typedPlan,
        {
          field: {
            key: null,
            name: "score",
            source: "computed" as const,
            dataType: "number" as const,
            defaultValue: 3,
            locked: false,
          },
          link: { storageKey: "varscore0000000000000001" },
        },
      ]);

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: expect.arrayContaining([expect.objectContaining({ name: "score", value: 3 })]),
            hiddenFields: expect.objectContaining({ fieldIds: expect.any(Array) }),
          }),
        })
      );
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: "plan", dataType: "number", defaultValue: 7, locked: true }),
        })
      );
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ storageKey: "varscore0000000000000001" }) })
      );
    });

    test("refuses a payload whose derived columns would not load again", async () => {
      // The columns are re-parsed by `ZSurvey` on every read, so a derived variable name the legacy
      // schema refuses would store a survey that cannot be loaded.
      //
      // Refused twice over since ENG-2628: `surveyRefinement` validates the derived array, so
      // `validateInputs([updatedSurvey, ZSurvey])` raises first on this public entry point, and
      // `assertDerivedLegacyColumnsAreStorable` stays as the guard for the internal callers that
      // reach `updateSurveyInternal` without it. Asserted on the refusal and the absent write
      // rather than on which of the two got there first.
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);

      await expect(
        updateWith([
          {
            field: {
              key: null,
              name: "Not A Legal Variable Name",
              source: "computed" as const,
              dataType: "string" as const,
              defaultValue: "",
              locked: false,
            },
            link: { storageKey: "varbad000000000000000001" },
          },
        ])
      ).rejects.toThrow(/lowercase letters, numbers, and underscores/);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses two derived variables that would share a name", async () => {
      // `ZSurveyVariables` is only an array; the uniqueness rule lives on `ZStoredSurveyVariables`,
      // so a guard parsing the bare array would store a survey `ZSurvey` then refuses to load.
      // A local field and a shared one can reach the same legacy name from different columns.
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);

      await expect(
        updateWith([
          {
            field: {
              key: null,
              name: "plan_tier",
              source: "computed" as const,
              dataType: "string" as const,
              defaultValue: "",
              locked: false,
            },
            link: { storageKey: "varlocal00000000000000001" },
          },
          {
            field: {
              key: null,
              name: "plan_tier",
              source: "computed" as const,
              dataType: "string" as const,
              defaultValue: "",
              locked: false,
            },
            link: { storageKey: "varother00000000000000002" },
          },
        ])
      ).rejects.toThrow(/Variable names must be unique/);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses a shared field with no row id before it writes anything", async () => {
      // `ZLinkedEmbeddedField` lets a shared entry omit `field.id`, and the reconcile refuses it —
      // but inside its transaction, which does not cover the segment writes above. Spending the
      // refusal first is what keeps a rejected update from half-applying. The save carries a segment
      // edit the survey could write (its own private segment), so a segment write before the refusal
      // would show up below.
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValue({
        workspaceId: updateSurveyInput.workspaceId,
      });
      const pendingFilters = [
        {
          id: "clf01234567890123456789099",
          connector: null,
          resource: {
            id: "clf11234567890123456789099",
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "someone@example.com",
          },
        },
      ];

      await expect(
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: { ...OWN_PRIVATE_SEGMENT, filters: pendingFilters },
            embeddedFields: [
              {
                field: {
                  key: "plan_tier",
                  name: "Plan tier",
                  source: "ingested" as const,
                  dataType: "string" as const,
                  defaultValue: null,
                  locked: false,
                },
                link: { storageKey: "plan_tier" },
              },
            ],
          } as never,
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    });

    test("a legacy payload reaches both authoritative rows and the compatible columns", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateSurvey({
        ...updateSurveyInput,
        variables: [{ id: "clx000000000000000000001", name: "score", type: "number", value: 3 }],
      });

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: expect.arrayContaining([expect.objectContaining({ name: "score", value: 3 })]),
            hiddenFields: expect.objectContaining({ fieldIds: expect.any(Array) }),
          }),
        })
      );
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: "score", source: "computed", defaultValue: 3 }),
        })
      );
    });
  });

  // ENG-6935: a legacy write is validated against the rows it leaves the survey with, once they are
  // read. Without that check it is not validated at all.
  test("a legacy write whose logic sets a variable the survey doesn't have is refused, and not written", async () => {
    prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
    const [firstBlock, ...otherBlocks] = updateSurveyInput.blocks;
    // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
    const dangling = {
      ...updateSurveyInput,
      blocks: [
        {
          ...firstBlock,
          logic: [
            {
              id: "cldanglingrule000000000001",
              conditions: { id: "cldanglinggroup00000000001", connector: "and", conditions: [] },
              actions: [
                {
                  id: "cldanglingaction0000000001",
                  objective: "calculate",
                  variableId: "clnosuchvariable0000000001",
                  operator: "assign",
                  value: { type: "static", value: 1 },
                },
              ],
            },
          ],
        },
        ...otherBlocks,
      ],
    } as TSurvey;
    expect(dangling.embeddedFields).toBeUndefined();

    await expect(updateSurvey(dangling)).rejects.toThrow(ValidationError);
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  // ENG-2586: a CTA URL the stored survey already holds stays savable, though today's format check refuses
  // it; a new or changed one, and publishing a draft that holds one, are still refused.
  describe("a CTA URL the stored survey already holds", () => {
    const ctaBlock = (buttonUrl: string) => ({
      id: "clctablock0000000000000001",
      name: "CTA",
      elements: [
        {
          id: "cta_link",
          type: "cta",
          headline: { default: "Find out more" },
          required: false,
          buttonExternal: true,
          buttonUrl,
          ctaButtonLabel: { default: "Open" },
        },
      ],
    });
    const withCta = <T extends { blocks: unknown[] }>(survey: T, buttonUrl: string, status?: string): T => ({
      ...survey,
      ...(status ? { status } : {}),
      blocks: [...survey.blocks, ctaBlock(buttonUrl)],
    });

    test("keeps an unchanged stored URL on an unrelated save", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(
        withCta(mockSurveyOutput, "mailto:support")
      );
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateSurvey({ ...withCta(updateSurveyInput, "mailto:support"), name: "Renamed" });

      expect(prisma.survey.update).toHaveBeenCalled();
    });

    test("refuses a changed URL", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(
        withCta(mockSurveyOutput, "mailto:support")
      );

      await expect(updateSurvey(withCta(updateSurveyInput, "mailto:help"))).rejects.toThrow(
        expect.objectContaining({ name: "ValidationError", message: expect.stringContaining("buttonUrl") })
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses publishing a draft that holds one", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(
        withCta(mockSurveyOutput, "mailto:support", "draft")
      );

      await expect(updateSurvey(withCta(updateSurveyInput, "mailto:support"))).rejects.toThrow(
        expect.objectContaining({ name: "ValidationError", message: expect.stringContaining("buttonUrl") })
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });

  describe("reserved names for newly declared fields", () => {
    test("rejects a save that ADDS a hidden field named after a reserved field, and does not write", async () => {
      vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValueOnce({
        ...mockSurveyOutput,
        hiddenFields: { enabled: true, fieldIds: [] },
      });

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, hiddenFields: { enabled: true, fieldIds: ["country"] } },
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    /**
     * A stored survey's rows, as they would exist beside its columns. ENG-3228 made the naming guard
     * read `existing.embeddedFields`, so a fixture whose rows and columns disagree grandfathers
     * nothing — and every stored survey's rows are reconciled from its columns on every write.
     */
    const withRowsForColumns = <T extends { variables?: unknown; hiddenFields?: unknown }>(survey: T) => ({
      ...survey,
      embeddedDataLinks: toDesiredEmbeddedFields({
        variables: survey.variables as never,
        hiddenFields: survey.hiddenFields as never,
      }).map(({ storageKey, ...field }) => ({ storageKey, embeddedData: field })),
    });

    test("GRANDFATHER: a save on a survey that ALREADY has `country` succeeds and keeps the field", async () => {
      // Draft on both sides: `skipValidation` is restricted to draft-to-draft writes by the
      // ENG-1939/ENG-2115 gate, which runs after this guard. The grandfathering under test is
      // unaffected by the status.
      const grandfathered = {
        ...mockSurveyOutput,
        status: "draft" as const,
        hiddenFields: { enabled: true, fieldIds: ["country"] },
      };
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(withRowsForColumns(grandfathered));
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce(grandfathered);

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", hiddenFields: { enabled: true, fieldIds: ["country"] } },
          true
        )
      ).resolves.toBeDefined();

      // Nothing is renamed or dropped: the field is written back exactly as it was, as a row.
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ storageKey: "country" }) })
      );
    });

    test("GRANDFATHER: a grandfathered survey may still not ADD a second reserved name", async () => {
      vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValueOnce({
        ...mockSurveyOutput,
        hiddenFields: { enabled: true, fieldIds: ["country"] },
      });

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, hiddenFields: { enabled: true, fieldIds: ["country", "browser"] } },
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("GRANDFATHER: a survey that already declares `country` as a VARIABLE keeps it", async () => {
      const variable = { id: "wcfy2mkgc1ky2rzq7pcpjrxk", name: "country", type: "text" as const, value: "" };
      const grandfathered = { ...mockSurveyOutput, status: "draft" as const, variables: [variable] };
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(withRowsForColumns(grandfathered));
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce(grandfathered);

      await expect(
        updateSurveyInternal({ ...updateSurveyInput, status: "draft", variables: [variable] }, true)
      ).resolves.toBeDefined();
    });

    test("accepts adding an ordinary new hidden field name", async () => {
      const draft = { ...mockSurveyOutput, status: "draft" as const };
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draft);
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce(draft);

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", hiddenFields: { enabled: true, fieldIds: ["team_size"] } },
          true
        )
      ).resolves.toBeDefined();

      expect(prisma.survey.update).toHaveBeenCalled();
    });
  });
});

describe("Tests for getSurveyCount service", () => {
  describe("Happy Path", () => {
    test("Counts the total number of surveys for a given workspace ID", async () => {
      const count = await getSurveyCount(mockId);
      expect(count).toEqual(1);
    });

    test("Returns zero count when there are no surveys for a given workspace ID", async () => {
      prisma.survey.count.mockResolvedValue(0);
      const count = await getSurveyCount(mockId);
      expect(count).toEqual(0);
    });

    test("Counts archived surveys too so the onboarding gate stays satisfied", async () => {
      await getSurveyCount(mockId);
      // The onboarding count must be archive-inclusive: no archivedAt filter in the where clause.
      expect(prisma.survey.count).toHaveBeenCalledWith({
        where: { workspaceId: mockId },
      });
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getSurveyCount, "123#");

    test("Throws a generic Error for other unexpected issues", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.survey.count.mockRejectedValue(new Error(mockErrorMessage));

      await expect(getSurveyCount(mockId)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for handleTriggerUpdates", () => {
  const mockWorkspaceId = "env-123";
  const mockActionClassId1 = "action-123";
  const mockActionClassId2 = "action-456";

  const mockActionClasses: ActionClass[] = [
    {
      id: mockActionClassId1,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: mockWorkspaceId,
      name: "Test Action 1",
      description: "Test action description 1",
      type: "code",
      key: "test-action-1",
      noCodeConfig: null,
    },
    {
      id: mockActionClassId2,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: mockWorkspaceId,
      name: "Test Action 2",
      description: "Test action description 2",
      type: "code",
      key: "test-action-2",
      noCodeConfig: null,
    },
  ];

  test("adds new triggers correctly", () => {
    const updatedTriggers = [
      {
        actionClass: {
          id: mockActionClassId1,
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
    ] as TSurvey["triggers"];
    const currentTriggers: TSurvey["triggers"] = [];

    const result = handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses);

    expect(result).toHaveProperty("create");
    expect(result.create).toEqual([{ actionClassId: mockActionClassId1 }]);
  });

  test("removes deleted triggers correctly", () => {
    const updatedTriggers: TSurvey["triggers"] = [];
    const currentTriggers = [
      {
        actionClass: {
          id: mockActionClassId1,
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
    ] as TSurvey["triggers"];

    const result = handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses);

    expect(result).toHaveProperty("deleteMany");
    expect(result.deleteMany).toEqual({ actionClassId: { in: [mockActionClassId1] } });
  });

  test("handles both adding and removing triggers", () => {
    const updatedTriggers = [
      {
        actionClass: {
          id: mockActionClassId2,
          name: "Test Action 2",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-2",
        },
      },
    ] as TSurvey["triggers"];

    const currentTriggers = [
      {
        actionClass: {
          id: mockActionClassId1,
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
    ] as TSurvey["triggers"];

    const result = handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses);

    expect(result).toHaveProperty("create");
    expect(result).toHaveProperty("deleteMany");
    expect(result.create).toEqual([{ actionClassId: mockActionClassId2 }]);
    expect(result.deleteMany).toEqual({ actionClassId: { in: [mockActionClassId1] } });
  });

  test("returns empty object when no triggers provided", () => {
    const result = handleTriggerUpdates(undefined, [], mockActionClasses);
    expect(result).toEqual({});
  });

  test("throws InvalidInputError for invalid trigger IDs", () => {
    const updatedTriggers = [
      {
        actionClass: {
          id: "invalid-action-id",
          name: "Invalid Action",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "invalid-action",
        },
      },
    ] as TSurvey["triggers"];

    const currentTriggers: TSurvey["triggers"] = [];

    expect(() => handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses)).toThrow(
      InvalidInputError
    );
  });

  test("throws InvalidInputError for duplicate trigger IDs", () => {
    const updatedTriggers = [
      {
        actionClass: {
          id: mockActionClassId1,
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
      {
        actionClass: {
          id: mockActionClassId1, // Duplicated ID
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
    ] as TSurvey["triggers"];
    const currentTriggers: TSurvey["triggers"] = [];

    expect(() => handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses)).toThrow(
      InvalidInputError
    );
  });
});

describe("Tests for createSurvey", () => {
  const mockWorkspaceId = "clxxxxxxxxxxxxxxxxxxxxxxxxx";
  const mockUserId = "user123";

  const mockCreateSurveyInput = {
    name: "Test Survey",
    type: "app" as const,
    createdBy: mockUserId,
    status: "draft" as const,
    welcomeCard: {
      enabled: true,
      headline: { default: "Welcome" },
      html: { default: "<p>Welcome to our survey</p>" },
    },
    questions: [
      {
        id: "q1",
        type: TSurveyQuestionTypeEnum.OpenText,
        inputType: "text",
        headline: { default: "What is your favorite color?" },
        required: true,
        charLimit: {
          enabled: false,
        },
      },
      {
        id: "q2",
        type: TSurveyQuestionTypeEnum.OpenText,
        inputType: "text",
        headline: { default: "What is your favorite food?" },
        required: true,
        charLimit: {
          enabled: false,
        },
      },
      {
        id: "q3",
        type: TSurveyQuestionTypeEnum.OpenText,
        inputType: "text",
        headline: { default: "What is your favorite movie?" },
        required: true,
        charLimit: {
          enabled: false,
        },
      },
      {
        id: "q4",
        type: TSurveyQuestionTypeEnum.MultipleChoiceSingle,
        headline: { default: "Select a number:" },
        choices: [
          { id: "mvedaklp0gxxycprpyhhwen7", label: { default: "lol" } },
          { id: "i7ws8uqyj66q5x086vbqtm8n", label: { default: "lmao" } },
          { id: "cy8hbbr9e2q6ywbfjbzwdsqn", label: { default: "XD" } },
          { id: "sojc5wwxc5gxrnuib30w7t6s", label: { default: "hehe" } },
        ],
        required: true,
      },
      {
        id: "q5",
        type: TSurveyQuestionTypeEnum.OpenText,
        inputType: "number",
        headline: { default: "Select your age group:" },
        required: true,
        charLimit: {
          enabled: false,
        },
      },
      {
        id: "q6",
        type: TSurveyQuestionTypeEnum.MultipleChoiceMulti,
        headline: { default: "Select your age group:" },
        required: true,
        choices: [
          { id: "mvedaklp0gxxycprpyhhwen7", label: { default: "lol" } },
          { id: "i7ws8uqyj66q5x086vbqtm8n", label: { default: "lmao" } },
          { id: "cy8hbbr9e2q6ywbfjbzwdsqn", label: { default: "XD" } },
          { id: "sojc5wwxc5gxrnuib30w7t6s", label: { default: "hehe" } },
        ],
      },
    ],
    variables: [],
    hiddenFields: { enabled: false, fieldIds: [] },
    endings: [],
    displayOption: "respondMultiple" as const,
    languages: [],
  } as TSurveyCreateInput;

  const mockActionClasses = [
    {
      id: "action-123",
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: mockWorkspaceId,
      name: "Test Action",
      description: "Test action description",
      type: "code",
      key: "test-action",
      noCodeConfig: null,
    },
  ];

  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValue(mockActionClasses as TActionClass[]);
    // `createSurvey` re-reads the survey after reconciling its Embedded Data rows (ENG-2412), so the
    // mock has to answer that read too. Echoing whatever the test made `survey.create` resolve to
    // keeps each test's own fixture the single source of truth for the created shape.
    mockedPrisma(prisma).survey.findUniqueOrThrow.mockImplementation(async () => {
      const created = mockedPrisma(prisma).survey.create.mock.results.at(-1);
      if (created?.type !== "return") throw new Error("survey.create did not resolve");
      return await created.value;
    });
  });

  describe("Happy Path", () => {
    test("creates a survey successfully", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      const result = await createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
        creationFacts: WORKSPACE_CREATION_FACTS,
        targetingActor: OWNER_TARGETING_ACTOR,
      });

      expect(prisma.survey.create).toHaveBeenCalled();
      expect(result.name).toEqual(mockSurveyOutput.name);
      expect(subscribeOrganizationMembersToSurveyResponses).toHaveBeenCalled();
    });

    test("refuses a createdBy who is not a member of the survey's organization (ENG-7371)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(getMembershipByUserIdOrganizationId).mockResolvedValueOnce(null);

      await expect(
        createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
          creationFacts: WORKSPACE_CREATION_FACTS,
          targetingActor: OWNER_TARGETING_ACTOR,
        })
      ).rejects.toThrow(InvalidInputError);

      expect(getMembershipByUserIdOrganizationId).toHaveBeenCalledWith(
        mockUserId,
        mockOrganizationOutput.id,
        undefined
      );
      expect(prisma.survey.create).not.toHaveBeenCalled();
      expect(subscribeOrganizationMembersToSurveyResponses).not.toHaveBeenCalled();
    });

    test("does not look up a membership when the survey has no createdBy", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });

      await createSurvey(
        mockWorkspaceId,
        { ...mockCreateSurveyInput, createdBy: undefined },
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(getMembershipByUserIdOrganizationId).not.toHaveBeenCalled();
      expect(prisma.survey.create).toHaveBeenCalled();
    });

    test("fills the codes a created survey lacks (ENG-6782)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });

      await createSurvey(
        mockWorkspaceId,
        // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
        {
          ...mockCreateSurveyInput,
          questions: undefined,
          blocks: updateSurveyInput.blocks,
        } as never,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      const { data } = prisma.survey.create.mock.calls[0][0] as {
        data: { blocks: { elements: { type: string; code?: string }[] }[] };
      };
      const coded = data.blocks
        .flatMap((block) => block.elements)
        .filter((element) => element.type !== "cta");
      expect(coded.length).toBeGreaterThan(0);
      expect(coded.map((element) => element.code)).toEqual(coded.map((_, index) => `q${index + 1}`));
    });

    test("stores no earlier texts a client sent, as the new survey has no answers yet (ADR 0069)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "fruit",
              type: "multipleChoiceSingle",
              headline: { default: "Fruit?" },
              required: true,
              choices: [
                { id: "c1", label: { default: "Apple" }, earlierLabels: { default: ["Pear"] } },
                { id: "c2", label: { default: "Banana" } },
              ],
            },
          ],
        },
      ];

      await createSurvey(
        mockWorkspaceId,
        { ...mockCreateSurveyInput, questions: undefined, blocks } as never,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      const { data } = prisma.survey.create.mock.calls[0][0] as {
        data: { blocks: { elements: { choices: Record<string, unknown>[] }[] }[] };
      };
      expect(data.blocks[0].elements[0].choices[0]).not.toHaveProperty("earlierLabels");
    });

    test("writes the visibility and owner it was handed, not anything from the body (ENG-3282)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });

      await createSurvey(
        mockWorkspaceId,
        { ...mockCreateSurveyInput, visibility: "workspace", ownerId: "body-owner" } as never,
        {
          creationFacts: { ownerId: "user-1", visibility: "restricted" },
          targetingActor: OWNER_TARGETING_ACTOR,
        }
      );

      const { data } = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(data).toMatchObject({ owner: { connect: { id: "user-1" } }, visibility: "restricted" });
      expect(data).not.toHaveProperty("ownerId");

      prisma.survey.create.mockClear();
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });
      await createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
        creationFacts: WORKSPACE_CREATION_FACTS,
        targetingActor: OWNER_TARGETING_ACTOR,
      });
      const { data: ownerless } = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(ownerless).toMatchObject({ visibility: "workspace" });
      expect(ownerless).not.toHaveProperty("owner");
    });

    test("returns the survey as it stands AFTER its Embedded Data rows are written", async () => {
      // ENG-2412: `createSurvey` used to return the row it selected before the reconcile, whose
      // `embeddedDataLinks` is necessarily empty — the links do not exist yet. That was survivable
      // only while `getSurveyEmbeddedFields` fell back to the legacy columns; without the fallback it
      // reports a survey that just persisted fields as having none. The read has to happen after.
      //
      // `findUniqueOrThrow` is given links here while `create` is not, so this fails if the return
      // ever goes back to the pre-reconcile object.
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      mockedPrisma(prisma).survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [],
      });
      mockedPrisma(prisma).survey.findUniqueOrThrow.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [
          {
            storageKey: "utm_source",
            embeddedData: {
              name: "utm_source",
              source: "ingested",
              dataType: "string",
              defaultValue: null,
              locked: false,
            },
          },
        ],
      });

      const result = await createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
        creationFacts: WORKSPACE_CREATION_FACTS,
        targetingActor: OWNER_TARGETING_ACTOR,
      });

      expect(result.embeddedFields).toEqual([
        {
          field: {
            name: "utm_source",
            source: "ingested",
            dataType: "string",
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "utm_source" },
        },
      ]);
    });

    test("writes an embeddedFields create payload as rows, never as columns or a nested write", async () => {
      // Both create schemas dropped their `embeddedFields` omission, so `POST /api/v1/management/surveys`
      // reaches this branch. Nothing else passed `embeddedFields` to `createSurvey`, so deleting the
      // derive — or reverting the parsed body to the unvalidated one — used to keep the suite green.
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      mockedPrisma(prisma).survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [],
      });
      mockedPrisma(prisma).survey.findUniqueOrThrow.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [],
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          embeddedFields: [
            {
              field: {
                key: null,
                name: "plan",
                source: "ingested",
                dataType: "string",
                defaultValue: null,
                locked: false,
              },
              link: { storageKey: "plan" },
            },
            {
              field: {
                key: null,
                name: "score",
                source: "computed",
                dataType: "number",
                defaultValue: "0",
                locked: false,
              },
              link: { storageKey: "clx000000000000000000001" },
            },
          ],
        } as never,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      const createArg = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };

      // ENG-2404: the rows are the only place the fields land — `Survey` has no column for either
      // legacy key, so Prisma would refuse both.
      expect(createArg.data).not.toHaveProperty("hiddenFields");
      expect(createArg.data).not.toHaveProperty("variables");
      expect(
        vi.mocked(prisma.surveyEmbeddedData.create).mock.calls.map(([args]) => args.data.storageKey)
      ).toEqual(["plan", "clx000000000000000000001"]);
      // And never as a nested relation write: `Survey` owns `embeddedDataLinks`, so leaving the key
      // on the payload would turn it into one.
      expect(createArg.data).not.toHaveProperty("embeddedFields");
    });

    test("a shared field is checked against the library row on create, not the payload", async () => {
      // The create path refuses an unstorable legacy projection before the transaction, so it has to
      // resolve the link itself — `reconcileEmbeddedData` re-checks it inside, but by then a refusal
      // would be a rolled-back create rather than a 400.
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      // Answers both calls: this path resolves the link before the transaction, and `reconcileEmbeddedData`
      // re-checks it inside.
      mockedPrisma(prisma).embeddedData.findMany.mockResolvedValue([
        {
          id: "clx000000000000000000009",
          key: "plan_tier",
          source: "computed",
          name: "Plan tier",
          dataType: "number",
          defaultValue: 7,
          locked: true,
        },
      ]);
      mockedPrisma(prisma).survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [],
      });
      mockedPrisma(prisma).survey.findUniqueOrThrow.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [],
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          embeddedFields: [
            {
              field: {
                id: "clx000000000000000000009",
                // Every one of these disagrees with the row above, and none of it survives.
                key: "not_the_rows_key",
                name: "Not the row's name",
                source: "computed",
                dataType: "string",
                defaultValue: "made up",
                locked: false,
              },
              link: { storageKey: "clx000000000000000000001" },
            },
          ],
        } as never,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      const createArg = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(createArg.data).not.toHaveProperty("variables");

      // The link goes to the library row the payload named, and nothing about its definition is
      // written back from the payload's made-up claims about it.
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            embeddedDataId: "clx000000000000000000009",
            storageKey: "clx000000000000000000001",
          }),
        })
      );
      expect(prisma.embeddedData.create).not.toHaveBeenCalled();
      expect(prisma.embeddedData.updateMany).not.toHaveBeenCalled();
    });

    test("a shared field's name clash is caught through its library key, not the payload's", async () => {
      // The payload's key disagrees with the row's, so only a check that reads the library row sees
      // the shared field answer to `plan_tier` — the name the local variable already has.
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      mockedPrisma(prisma).embeddedData.findMany.mockResolvedValue([
        {
          id: "clx000000000000000000009",
          key: "plan_tier",
          source: "computed",
          name: "Plan tier",
          dataType: "number",
          defaultValue: 7,
          locked: false,
        },
      ]);

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            embeddedFields: [
              {
                field: {
                  key: null,
                  name: "plan_tier",
                  source: "computed",
                  dataType: "number",
                  defaultValue: 0,
                  locked: false,
                },
                link: { storageKey: "clx000000000000000000002" },
              },
              {
                field: {
                  id: "clx000000000000000000009",
                  key: "other_key",
                  name: "Plan tier",
                  source: "computed",
                  dataType: "number",
                  defaultValue: 7,
                  locked: false,
                },
                link: { storageKey: "clx000000000000000000001" },
              },
            ],
          } as never,
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(/unique/);
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("strips archivedAt from a create payload so a caller can't create a pre-archived survey", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          // archivedAt is not part of the create schema; a supplied value must never reach the DB,
          // otherwise the purge cron would hard-delete the survey with no archive audit or retention window.
          archivedAt: new Date("2020-01-01T00:00:00Z"),
        } as typeof mockCreateSurveyInput,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(prisma.survey.create).toHaveBeenCalledTimes(1);
      const createArg = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(createArg.data).not.toHaveProperty("archivedAt");
    });

    test("throws InvalidInputError when creating a non-draft app survey with no triggers", async () => {
      await expect(
        createSurvey(
          mockWorkspaceId,
          { ...mockCreateSurveyInput, type: "app", status: "inProgress" },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(InvalidInputError);
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("creates a private segment for app surveys", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
        type: "app",
      });

      vi.mocked(prisma.segment.create, { partial: true }).mockResolvedValueOnce({
        id: "segment-123",
        workspaceId: mockWorkspaceId,
        title: mockSurveyOutput.id,
        isPrivate: true,
        filters: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          type: "app",
        },
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(prisma.segment.create).toHaveBeenCalled();
      expect(prisma.survey.update).toHaveBeenCalled();
    });

    // ENG-6870: a new app survey's targeting may only read surveys its creator can see.
    // Decision 3: filters target contacts, and a workspace with no contact directory has none.
    test("refuses seeded targeting in a workspace with no contact directory", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null);
      const filters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
        },
      ] as unknown as TBaseFilters;

      try {
        await expect(
          createSurvey(
            mockWorkspaceId,
            { ...mockCreateSurveyInput, type: "app" },
            {
              creationFacts: WORKSPACE_CREATION_FACTS,
              targetingActor: OWNER_TARGETING_ACTOR,
              privateSegmentFilters: filters,
            }
          )
        ).rejects.toThrow(new InvalidInputError(CONTACT_DIRECTORY_MISSING_MESSAGE));
        expect(prisma.survey.create).not.toHaveBeenCalled();
      } finally {
        vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(mockDirectoryId);
      }
    });

    test("refuses seeded targeting that names a survey hidden from the creator", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({
        id: "clrestricted00000000000001",
      });
      const filters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "surveyInteraction" },
            qualifier: { operator: "haveCompleted" },
            value: {
              surveyScope: "specific",
              surveyIds: ["clrestricted00000000000001"],
              within: { amount: 30, unit: "days" },
            },
          },
        },
      ] as unknown as TBaseFilters;

      await expect(
        createSurvey(
          mockWorkspaceId,
          { ...mockCreateSurveyInput, type: "app" },
          {
            creationFacts: WORKSPACE_CREATION_FACTS,
            targetingActor: MEMBER_TARGETING_ACTOR,
            privateSegmentFilters: filters,
          }
        )
      ).rejects.toThrow(InvalidInputError);
      expect(prisma.survey.create).not.toHaveBeenCalled();
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("refuses to seed the private segment with a key deleted since (ENG-7746)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput, type: "app" });
      vi.mocked(holdSegmentFilterAttributeKeys).mockRejectedValueOnce(
        new InvalidInputError("Contact attribute key 'plan' was not found in this contact directory")
      );
      const filters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
        },
      ] as unknown as TBaseFilters;

      await expect(
        createSurvey(
          mockWorkspaceId,
          { ...mockCreateSurveyInput, type: "app" },
          {
            creationFacts: WORKSPACE_CREATION_FACTS,
            targetingActor: OWNER_TARGETING_ACTOR,
            privateSegmentFilters: filters,
          }
        )
      ).rejects.toThrow(InvalidInputError);
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("seeds the private segment with the provided filters for app surveys", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
        type: "app",
      });
      vi.mocked(prisma.segment.create, { partial: true }).mockResolvedValueOnce({
        id: "segment-123",
        workspaceId: mockWorkspaceId,
        title: mockSurveyOutput.id,
        isPrivate: true,
        filters: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const filters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
        },
      ] as unknown as TBaseFilters;

      await createSurvey(
        mockWorkspaceId,
        { ...mockCreateSurveyInput, type: "app" },
        {
          creationFacts: WORKSPACE_CREATION_FACTS,
          targetingActor: OWNER_TARGETING_ACTOR,
          privateSegmentFilters: filters,
        }
      );

      expect(prisma.segment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ filters, isPrivate: true }),
        })
      );
    });

    test("creates survey with follow-ups", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      const followUp = {
        id: "followup1",
        name: "Follow up 1",
        trigger: { type: "response", properties: null },
        action: {
          type: "send-email",
          properties: {
            to: "abc@example.com",
            attachResponseData: true,
            body: "Hello",
            from: "hello@exmaple.com",
            replyTo: ["hello@example.com"],
            subject: "Follow up",
          },
        },
        surveyId: mockSurveyOutput.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TSurveyFollowUp;

      const surveyWithFollowUps = {
        ...mockCreateSurveyInput,
        followUps: [followUp],
      };

      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      await createSurvey(mockWorkspaceId, surveyWithFollowUps, {
        creationFacts: WORKSPACE_CREATION_FACTS,
        targetingActor: OWNER_TARGETING_ACTOR,
      });

      expect(prisma.survey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            followUps: {
              create: [
                expect.objectContaining({
                  name: "Follow up 1",
                }),
              ],
            },
          }),
        })
      );
    });

    test("creates survey languages from validated language inputs", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(prisma.language.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        { id: "cllang12345678901234567890", workspaceId: mockWorkspaceId },
      ]);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          languages: [
            {
              default: true,
              enabled: true,
              language: {
                id: "cllang12345678901234567890",
                code: "en-US",
                alias: null,
                workspaceId: mockWorkspaceId,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            },
          ],
        },
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(prisma.survey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            languages: {
              create: [
                {
                  language: {
                    connect: {
                      id: "cllang12345678901234567890",
                    },
                  },
                  default: true,
                  enabled: true,
                },
              ],
            },
          }),
        })
      );
    });

    test("preserves an explicitly provided segment relation for existing callers", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.segment.findUnique.mockResolvedValueOnce({
        id: "clseg123456789012345678901",
        title: "Segment",
        description: null,
        isPrivate: false,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: mockDirectoryId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          segment: {
            id: "clseg123456789012345678901",
            title: "Segment",
            description: null,
            isPrivate: false,
            filters: [],
            workspaceId: mockWorkspaceId,
            surveys: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(prisma.survey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            segment: {
              connect: {
                id: "clseg123456789012345678901",
                isPrivate: false,
                directoryId: mockDirectoryId,
              },
            },
          }),
        })
      );
    });

    test("refuses a new survey's own targeting that nests another survey's private segment (ENG-7269)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      const privateSegmentId = "clprivatesegment000000001";
      mockedPrisma(prisma).segment.findMany.mockResolvedValue([
        { id: privateSegmentId, isPrivate: true, filters: [] },
      ]);

      await expect(
        createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
          creationFacts: WORKSPACE_CREATION_FACTS,
          targetingActor: OWNER_TARGETING_ACTOR,
          privateSegmentFilters: [
            {
              id: "clfilter00000000000000001",
              connector: null,
              resource: {
                id: "clresource000000000000001",
                root: { type: "segment", segmentId: privateSegmentId },
                qualifier: { operator: "userIsIn" },
                value: privateSegmentId,
              },
            },
          ] as never,
        })
      ).rejects.toThrow("A segment filter can't use a survey's own targeting segment");
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("refuses linking a new survey to another survey's private segment (ENG-7269)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        workspaceId: mockWorkspaceId,
        directoryId: mockDirectoryId,
        isPrivate: true,
      });

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            segment: {
              id: "clseg123456789012345678901",
              title: "clsurveyother0000000000001",
              description: null,
              isPrivate: true,
              filters: [],
              workspaceId: mockWorkspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(new InvalidInputError("A survey can only be linked to a shared segment"));
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("rejects an explicitly provided segment from another workspace", async () => {
      prisma.segment.findUnique.mockResolvedValueOnce({
        id: "clseg123456789012345678901",
        title: "Segment",
        description: null,
        isPrivate: false,
        filters: [],
        workspaceId: "clotherworkspace1234567890",
        directoryId: "clotherdirectory12345678",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            segment: {
              id: "clseg123456789012345678901",
              title: "Segment",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: mockWorkspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("rejects an explicitly provided segment that does not exist", async () => {
      prisma.segment.findUnique.mockResolvedValueOnce(null);

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            segment: {
              id: "clseg123456789012345678901",
              title: "Segment",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: mockWorkspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.survey.create).not.toHaveBeenCalled();
    });
  });

  describe("Sad Path", () => {
    testInputValidation(createSurvey, "123#", mockCreateSurveyInput, {
      creationFacts: WORKSPACE_CREATION_FACTS,
      targetingActor: OWNER_TARGETING_ACTOR,
    });

    test("throws ResourceNotFoundError if organization not found", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(null);
      await expect(
        createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
          creationFacts: WORKSPACE_CREATION_FACTS,
          targetingActor: OWNER_TARGETING_ACTOR,
        })
      ).rejects.toThrow(ResourceNotFoundError);
    });

    test("rejects survey languages from a different workspace", async () => {
      // The DB says this language belongs to another workspace, regardless of what the input claims.
      vi.mocked(prisma.language.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        { id: "cllang12345678901234567890", workspaceId: "clotherworkspace0000000000" },
      ]);

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            languages: [
              {
                default: true,
                enabled: true,
                language: {
                  id: "cllang12345678901234567890",
                  code: "en-US",
                  alias: null,
                  workspaceId: mockWorkspaceId,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
              },
            ],
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("throws DatabaseError if there is a Prisma error", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      const mockError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "1.0.0",
      });
      prisma.survey.create.mockRejectedValueOnce(mockError);

      await expect(
        createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
          creationFacts: WORKSPACE_CREATION_FACTS,
          targetingActor: OWNER_TARGETING_ACTOR,
        })
      ).rejects.toThrow(DatabaseError);
    });

    // ENG-1839. A create authors every name fresh, so there is nothing to grandfather.
    test("rejects a hidden field named after a reserved field, before writing anything", async () => {
      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            hiddenFields: { enabled: true, fieldIds: ["country"] },
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("rejects a variable named after a reserved field", async () => {
      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            variables: [{ id: "wcfy2mkgc1ky2rzq7pcpjrxk", name: "browser", type: "text", value: "" }],
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("accepts an ordinary new hidden field name", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce(mockSurveyOutput);

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            hiddenFields: { enabled: true, fieldIds: ["team_size"] },
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).resolves.toBeDefined();

      expect(prisma.survey.create).toHaveBeenCalled();
    });
  });
});

describe("Tests for loadNewSegmentInSurvey", () => {
  const loadActor = { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" } as const;
  const mockSurveyId = mockId;
  const mockNewSegmentId = "segment456";
  const mockCurrentSegmentId = "segment-123";
  const mockWorkspaceId = "env-123";

  describe("Happy Path", () => {
    test("loads new segment successfully", async () => {
      // Set up mocks for existing survey
      prisma.survey.findUnique.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });
      // Mock segment exists
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValueOnce({
        id: mockNewSegmentId,
        workspaceId: mockWorkspaceId,
        filters: [],
        title: "Test Segment",
        isPrivate: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        description: "Test Segment Description",
      });
      // Mock survey update
      prisma.survey.update.mockResolvedValueOnce({
        ...mockSurveyOutput,
        segmentId: mockNewSegmentId,
      });
      const result = await loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor);
      expect(prisma.segment.findFirst).toHaveBeenCalledWith({
        where: { id: mockNewSegmentId, directoryId: mockDirectoryId },
        select: { isPrivate: true },
      });
      expect(prisma.survey.update).toHaveBeenCalledWith({
        where: { id: mockSurveyId, workspaceId: mockSurveyOutput.workspaceId },
        data: {
          segment: {
            connect: {
              id: mockNewSegmentId,
              isPrivate: false,
              directoryId: mockDirectoryId,
            },
          },
        },
        select: expect.anything(),
      });
      expect(result).toEqual(
        expect.objectContaining({
          segmentId: mockNewSegmentId,
        })
      );
    });

    test("deletes private segment when changing to a new segment", async () => {
      const mockSegment = {
        id: mockCurrentSegmentId,
        workspaceId: mockWorkspaceId,
        title: mockId, // Private segments have title = surveyId
        isPrivate: true,
        filters: [],
        surveys: [mockSurveyId],
        createdAt: new Date(),
        updatedAt: new Date(),
        description: "Test Segment Description",
      };

      // Set up mocks for existing survey with private segment
      prisma.survey.findUnique.mockResolvedValueOnce({
        ...mockSurveyOutput,
        segment: mockSegment,
      } as Survey);

      // Mock the shared segment being loaded
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValueOnce({
        ...mockSegment,
        id: mockNewSegmentId,
        title: "Test Segment",
        isPrivate: false,
        workspaceId: mockWorkspaceId,
      });

      // Mock survey update
      prisma.survey.update.mockResolvedValueOnce({
        ...mockSurveyOutput,
        segment: {
          id: mockNewSegmentId,
          workspaceId: mockWorkspaceId,
          title: "Test Segment",
          isPrivate: false,
          filters: [],
          surveys: [{ id: mockSurveyId }],
        },
      } as Survey);

      await loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor);

      // ENG-6957 / ENG-7269: deleted only once no survey uses it and no other segment nests it.
      expect(prisma.$executeRaw).toHaveBeenCalledOnce();
      expect(vi.mocked(prisma.$executeRaw).mock.calls[0].slice(1)).toEqual(
        expect.arrayContaining([mockCurrentSegmentId, mockSurveyOutput.workspaceId])
      );
      expect(prisma.segment.delete).not.toHaveBeenCalled();
    });
  });

  describe("Sad Path", () => {
    testInputValidation(loadNewSegmentInSurvey, "123#", "123#", loadActor);

    // ENG-6957: re-loading the survey's current segment writes nothing.
    test("re-loading the survey's current segment returns it and writes nothing", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());

      const result = await loadNewSegmentInSurvey(updateSurveyInput.id, OWN_PRIVATE_SEGMENT.id, loadActor);

      expect(result.segment?.id).toBe(OWN_PRIVATE_SEGMENT.id);
      expect(prisma.segment.findFirst).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
      expect(prisma.segment.deleteMany).not.toHaveBeenCalled();
    });

    test("throws ResourceNotFoundError when survey not found", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(null);

      await expect(loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor)).rejects.toThrow(
        ResourceNotFoundError
      );
    });

    // ENG-6957: a private segment belongs to its own survey.
    test("refuses to load another survey's private segment", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput });
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValueOnce({
        id: mockNewSegmentId,
        workspaceId: mockWorkspaceId,
        filters: [],
        title: "clothersurvey00000000001",
        isPrivate: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        description: null,
      });

      await expect(loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor)).rejects.toThrow(
        InvalidInputError
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
      expect(prisma.segment.deleteMany).not.toHaveBeenCalled();
    });

    // ENG-7798: the attach holds the segment and repeats the caller's sight check inside its transaction.
    test("locks the segment and re-checks it inside the write's transaction, before connecting", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput });
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValueOnce({ isPrivate: false });
      const order: string[] = [];
      vi.mocked(lockSavedSegmentTarget).mockImplementationOnce(() => {
        order.push("lock");
        return Promise.resolve();
      });
      mockedPrisma(prisma).survey.update.mockImplementationOnce(() => {
        order.push("update");
        return Promise.resolve({ ...mockSurveyOutput, segmentId: mockNewSegmentId });
      });

      // A client of its own, so the lock is seen to take the transaction's, not the global one.
      const tx = { survey: prisma.survey, segment: prisma.segment, $executeRaw: prisma.$executeRaw };
      mockedPrisma(prisma).$transaction.mockImplementationOnce(async (callback) => callback(tx));

      await loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor);

      expect(lockSavedSegmentTarget).toHaveBeenCalledWith(tx, {
        workspaceId: mockSurveyOutput.workspaceId,
        segmentId: mockNewSegmentId,
        directoryId: mockDirectoryId,
        actor: loadActor,
      });
      expect(order).toEqual(["lock", "update"]);
    });

    test("connects nothing when the locked segment's filters read a survey the caller can't see", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput });
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValueOnce({ isPrivate: false });
      vi.mocked(lockSavedSegmentTarget).mockRejectedValueOnce(
        new InvalidInputError("You can't target a survey you can't see")
      );

      await expect(loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor)).rejects.toThrow(
        InvalidInputError
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    });

    test("answers a deadlock with a segment write that outlasts the retries as a changed segment", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput });
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValueOnce({ isPrivate: false });
      vi.mocked(lockSavedSegmentTarget).mockRejectedValue(new Error("deadlock detected"));

      await expect(loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor)).rejects.toThrow(
        SegmentSurveysChangedError
      );
      expect(lockSavedSegmentTarget).toHaveBeenCalledTimes(3);
      expect(prisma.survey.update).not.toHaveBeenCalled();
      vi.mocked(lockSavedSegmentTarget).mockReset();
    });

    test("throws ResourceNotFoundError when segment not found", async () => {
      // Set up mock for existing survey
      prisma.survey.findUnique.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      // Segment not found
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValueOnce(null);

      await expect(loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor)).rejects.toThrow(
        ResourceNotFoundError
      );
    });

    test("throws DatabaseError on Prisma error", async () => {
      // Set up mock for existing survey
      prisma.survey.findUnique.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      //   // Mock segment exists
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValueOnce({
        id: mockNewSegmentId,
        workspaceId: mockWorkspaceId,
        filters: [],
        title: "Test Segment",
        isPrivate: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        description: "Test Segment Description",
      });

      // Mock Prisma error on update
      const mockError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "1.0.0",
      });

      prisma.survey.update.mockRejectedValueOnce(mockError);

      await expect(loadNewSegmentInSurvey(mockSurveyId, mockNewSegmentId, loadActor)).rejects.toThrow(
        DatabaseError
      );
    });
  });
});

describe("Tests for getSurveysBySegmentId", () => {
  const mockSegmentId = "segment-123";

  describe("Happy Path", () => {
    test("returns surveys associated with a segment", async () => {
      prisma.survey.findMany.mockResolvedValueOnce([mockSurveyOutput]);

      const result = await getSurveysBySegmentId(mockSegmentId);

      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: { segmentId: mockSegmentId },
        select: expect.anything(),
      });

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(
        expect.objectContaining({
          id: mockSurveyOutput.id,
        })
      );
    });

    test("returns empty array when no surveys found", async () => {
      prisma.survey.findMany.mockResolvedValueOnce([]);

      const result = await getSurveysBySegmentId(mockSegmentId);

      expect(result).toEqual([]);
    });
  });

  describe("Sad Path", () => {
    test("throws DatabaseError on Prisma error", async () => {
      const mockError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "1.0.0",
      });
      prisma.survey.findMany.mockRejectedValueOnce(mockError);

      await expect(getSurveysBySegmentId(mockSegmentId)).rejects.toThrow(DatabaseError);
    });

    test("throws error on unexpected error", async () => {
      prisma.survey.findMany.mockRejectedValueOnce(new Error("Unexpected error"));

      await expect(getSurveysBySegmentId(mockSegmentId)).rejects.toThrow(Error);
    });
  });
});

describe("updateSurveyDraftAction", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValue([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue(mockOrganizationOutput);
  });

  // The persisted survey must be a draft for the skip-validation path (ENG-1939 guard); these
  // cases are about the skipValidation flag, so the stored row is a draft rather than the
  // inProgress default of mockSurveyOutput.
  const mockDraftSurveyOutput = { ...mockSurveyOutput, status: "draft" as const };

  describe("Happy Path", () => {
    test("should save draft with missing translations", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockDraftSurveyOutput);
      prisma.survey.update.mockResolvedValue(mockDraftSurveyOutput);

      // Create a survey with incomplete i18n/fields
      const incompleteSurvey = {
        ...updateSurveyInput,
        status: "draft",
        questions: [
          {
            id: "q1",
            type: TSurveyQuestionTypeEnum.OpenText,
            // Missing headline or other required fields
          },
        ],
      } as unknown as TSurvey;

      // Expect success (skipValidation = true)
      const result = await updateSurveyInternal(incompleteSurvey, true);
      expect(result).toBeDefined();
      expect(prisma.survey.update).toHaveBeenCalled();
    });

    // ENG-7127: the draft path skips `ZSurvey`, so whatever keys reach here must not reach Prisma.
    // The update data is built from an allow-list of columns plus the dedicated handlers.
    test("writes only allow-listed columns, never a relation write or foreign key from the payload", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockDraftSurveyOutput);
      prisma.survey.update.mockResolvedValue(mockDraftSurveyOutput);

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          responses: { connect: [{ id: "clresponse00000000000001" }] },
          segmentId: "clsegment000000000000001",
          workspace: { update: { organization: { update: { name: "x" } } } },
          creator: { update: { email: "x@example.com" } },
          owner: { update: { email: "x@example.com" } },
          createdBy: "cluser000000000000000001",
          createdAt: new Date(0),
          ownerId: "cluser000000000000000001",
          visibility: "restricted",
          archivedAt: new Date(0),
        } as unknown as TSurvey,
        true
      );

      const data = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data ?? {};
      for (const key of [
        "responses",
        "segmentId",
        "workspace",
        "creator",
        "owner",
        "createdBy",
        "createdAt",
        "ownerId",
        "visibility",
        "archivedAt",
        "workspaceId",
        "id",
      ]) {
        expect(data).not.toHaveProperty(key);
      }
      expect(data).toMatchObject({
        name: updateSurveyInput.name,
        status: "draft",
        type: updateSurveyInput.type,
      });
    });

    // ENG-1939 at the write: the guard's read happens outside the transaction, so the write repeats
    // the guards it can enforce at the row: still a draft, still unarchived. A publish or archive that
    // commits in between then wins.
    test("scopes the draft save's write to an unarchived survey that is still a draft", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockDraftSurveyOutput);
      prisma.survey.update.mockResolvedValue(mockDraftSurveyOutput);

      await updateSurveyInternal({ ...updateSurveyInput, status: "draft" }, true);

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: updateSurveyInput.id,
            workspaceId: mockDraftSurveyOutput.workspaceId,
            status: "draft",
            archivedAt: null,
            purgingAt: null,
          },
        })
      );
    });

    test("reports a draft save that loses that race as the guard's refusal, not a database error", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockDraftSurveyOutput);
      prisma.survey.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record to update not found.", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "0.0.1",
        })
      );

      const save = updateSurveyInternal({ ...updateSurveyInput, status: "draft" }, true);

      await expect(save).rejects.toThrow(OperationNotAllowedError);
      await expect(save).rejects.toThrow("Only draft surveys can be updated without validation");
    });

    // The predicate and the P2025 mapping are draft-path guards only: a validated save of a draft that
    // stays a draft writes on id and workspace (a publish lands on its read revision, tested below). An
    // unconditional predicate fails the first of these; dropping `skipValidation` from the catch fails
    // the second.
    test("leaves the validated save's predicate as id and workspace", async () => {
      prisma.survey.findUnique.mockResolvedValue({ ...mockSurveyOutput, status: "draft" });
      prisma.survey.update.mockResolvedValue(mockSurveyOutput);

      await updateSurvey({ ...updateSurveyInput, status: "draft" });

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: updateSurveyInput.id, workspaceId: mockSurveyOutput.workspaceId, purgingAt: null },
        })
      );
    });

    // ENG-7803: a survey being deleted keeps the upload elements its delete reads flat file keys by.
    test("answers a save that misses a survey being deleted as not found", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({ purgingAt: new Date() });
      prisma.survey.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record to update not found.", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "0.0.1",
        })
      );

      await expect(updateSurvey({ ...updateSurveyInput, status: "draft" })).rejects.toBeInstanceOf(
        ResourceNotFoundError
      );
      expect(prisma.survey.findUnique).toHaveBeenLastCalledWith({
        where: { id: updateSurveyInput.id, workspaceId: mockSurveyOutput.workspaceId },
        select: { purgingAt: true },
      });
    });

    test("keeps a P2025 on the validated path a database error", async () => {
      prisma.survey.findUnique.mockResolvedValue({ ...mockSurveyOutput, status: "draft" });
      prisma.survey.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record to update not found.", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "0.0.1",
        })
      );

      await expect(updateSurvey({ ...updateSurveyInput, status: "draft" })).rejects.toThrow(DatabaseError);
    });

    // ADR 0069: earlier texts are derived from the survey as read, so a published survey's write lands
    // only on that revision; a save that lost the race to another is refused, not merged.
    test("refuses a published survey's save when another save changed it after the read", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);
      prisma.survey.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record to update not found.", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "0.0.1",
        })
      );

      await expect(updateSurvey({ ...updateSurveyInput })).rejects.toThrow(SurveyChangedWhileSavingError);
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ updatedAt: mockSurveyOutput.updatedAt }) })
      );
    });

    // A publish computes earlier texts from the draft it read: a competing publish that landed first, and
    // may already hold answers, must refuse this one rather than lose its texts to it.
    test("refuses a draft's publish when another save changed it after the read", async () => {
      prisma.survey.findUnique.mockResolvedValue({ ...mockSurveyOutput, status: "draft" });
      prisma.survey.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record to update not found.", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "0.0.1",
        })
      );

      await expect(updateSurvey({ ...updateSurveyInput, status: "inProgress" })).rejects.toThrow(
        SurveyChangedWhileSavingError
      );
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ updatedAt: mockSurveyOutput.updatedAt }) })
      );
    });

    // The save's own segment write moves `updatedAt` too: a published app survey saved as a link survey
    // unlinks its segment in the same save, which must not read as another save having won.
    test("saves a published app survey as a link survey without refusing its own segment write", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValue({
        ...mockSurveyOutput,
        type: "app",
        segment: { ...OWN_PRIVATE_SEGMENT, surveys: OWN_PRIVATE_SEGMENT.surveys.map((id) => ({ id })) },
      });
      // The row as Postgres keeps it: every write to it moves `updatedAt`, and a write that names an
      // older `updatedAt` matches no row.
      let storedUpdatedAt = mockSurveyOutput.updatedAt;
      const touch = () => {
        storedUpdatedAt = new Date(storedUpdatedAt.getTime() + 1);
      };
      mockedPrisma(prisma).survey.updateMany.mockImplementation(() => {
        touch();
        return Promise.resolve({ count: 1 });
      });
      mockedPrisma(prisma).survey.update.mockImplementation(({ where }) => {
        if (where.updatedAt instanceof Date && where.updatedAt.getTime() !== storedUpdatedAt.getTime()) {
          return Promise.reject(
            new Prisma.PrismaClientKnownRequestError("Record to update not found.", {
              code: PrismaErrorType.RecordNotFound,
              clientVersion: "0.0.1",
            })
          );
        }
        touch();
        return Promise.resolve(mockSurveyOutput);
      });
      // No Pop-up shows it, so it may become a link survey.
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(updateSurvey({ ...updateSurveyInput, type: "link" })).resolves.toBeDefined();
      expect(prisma.survey.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { segmentId: null } })
      );
    });

    test("should allow draft with invalid images if gating is applied", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockDraftSurveyOutput);
      prisma.survey.update.mockResolvedValue(mockDraftSurveyOutput);

      const surveyWithInvalidImage = {
        ...updateSurveyInput,
        status: "draft",
        questions: [
          {
            id: "q1",
            type: TSurveyQuestionTypeEnum.OpenText,
            headline: { default: "Question" },
            imageUrl: "http://invalid-image-url.com/image.txt", // Invalid image extension
          },
        ],
      } as unknown as TSurvey;

      // Expect success (skipValidation = true)
      await updateSurveyInternal(surveyWithInvalidImage, true);
      expect(prisma.survey.update).toHaveBeenCalled();
    });
  });

  describe("Sad Path", () => {
    test(
      "should reject publishing survey with incomplete translations",
      async () => {
        // The stored survey exists, so the save reaches validation instead of failing on the lookup.
        prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);
        // Create a draft with missing translations
        const incompleteSurvey = {
          ...updateSurveyInput,
          blocks: [],
          questions: [
            {
              id: "q1",
              type: TSurveyQuestionTypeEnum.OpenText,
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
              // A translation but no default one: the only thing wrong with this question.
              headline: { de: "Frage" },
            },
          ],
        } as unknown as TSurvey;

        // Expect validation error (skipValidation = false)
        await expect(updateSurveyInternal(incompleteSurvey, false)).rejects.toThrow(
          "questions.0.headlineI18n string must have a 'default' key"
        );
      },
      SURVEY_SERVICE_TEST_TIMEOUT_MS
    );

    // ENG-1939: the lenient draft schema does not validate elements, so skipping validation on an
    // already-published survey would let structurally invalid blocks reach the DB and silently
    // revert the survey to draft. Gate on the PERSISTED status. The payload stays a draft here so
    // the case isolates the persisted-status half of the guard.
    test.each(["inProgress", "paused", "completed"] as const)(
      "rejects a skip-validation update when the stored survey is %s",
      async (status) => {
        prisma.survey.findUnique.mockResolvedValue({ ...mockSurveyOutput, status });

        await expect(
          // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
          updateSurveyInternal({ ...updateSurveyInput, status: "draft" } as TSurvey, true)
        ).rejects.toThrow(OperationNotAllowedError);
        expect(prisma.survey.update).not.toHaveBeenCalled();
      }
    );

    // ENG-2115: the mirror image of the case above. `status` flows straight through to the write, so
    // a persisted draft could otherwise be published (or paused/completed) through the skip-validation
    // path with blocks that never passed ZSurvey. Both sides of the transition must be a draft.
    test.each(["inProgress", "paused", "completed"] as const)(
      "rejects a skip-validation update that moves a stored draft to %s",
      async (status) => {
        prisma.survey.findUnique.mockResolvedValue(mockDraftSurveyOutput);

        // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
        await expect(updateSurveyInternal({ ...updateSurveyInput, status } as TSurvey, true)).rejects.toThrow(
          OperationNotAllowedError
        );
        expect(prisma.survey.update).not.toHaveBeenCalled();
      }
    );
  });
});

describe("app survey targeting on save only reads surveys the saver can see (ENG-6870)", () => {
  const restrictedId = "clrestricted00000000000001";
  const segmentId = "clownsegment000000000001";
  const interaction = (surveyIds: string[]) => [
    {
      id: "clf01234567890123456789012",
      connector: null,
      resource: {
        id: "clf11234567890123456789012",
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" } },
      },
    },
  ];
  const save = (
    filters: unknown,
    options: Parameters<typeof updateSurveyInternal>[2],
    surveys: string[] = []
  ) =>
    updateSurveyInternal(
      {
        ...updateSurveyInput,
        status: "draft",
        type: "app",
        segment: {
          id: segmentId,
          title: "seg",
          description: null,
          isPrivate: true,
          filters,
          workspaceId: updateSurveyInput.workspaceId,
          surveys,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      } as Parameters<typeof updateSurveyInternal>[0],
      true,
      options
    );
  /**
   * The survey, on its own private segment (`ownSegment`) or none, then the saved segment's row: its
   * workspace (tenancy guard), and, when it is another segment the save links to, its stored filters.
   */
  const storeSegment = (storedFilters: unknown, { ownSegment = true, connected = [] as string[] } = {}) => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
      ...mockSurveyOutput,
      status: "draft",
      segment: ownSegment
        ? {
            id: segmentId,
            title: "seg",
            description: null,
            isPrivate: true,
            filters: storedFilters,
            workspaceId: updateSurveyInput.workspaceId,
            surveys: connected.map((id) => ({ id })),
            createdAt: new Date(),
            updatedAt: new Date(),
          }
        : null,
    });
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({ directoryId: mockDirectoryId });
    if (!ownSegment) {
      mockedPrisma(prisma).segment.findFirst.mockResolvedValueOnce({
        isPrivate: false,
        filters: storedFilters,
      });
    }
    mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
    // ENG-7539: which stored filter surveys the saver sees, read to put back the ones they don't; none here.
    vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
  });

  test("refuses a member adding a restricted survey to the targeting", async () => {
    storeSegment([]);
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });

    await expect(
      save(interaction([restrictedId]), { targetingActor: MEMBER_TARGETING_ACTOR })
    ).rejects.toThrow(InvalidInputError);
    expect(prisma.survey.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: [restrictedId] } }) })
    );
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("keeps a restricted survey an administrator already targeted when a member saves", async () => {
    storeSegment(interaction([restrictedId]));

    await save(interaction([restrictedId]), { targetingActor: MEMBER_TARGETING_ACTOR });

    expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: segmentId }) })
    );
  });

  // Pointing the survey at another segment targets it with that segment's whole stored tree.
  test("checks the whole stored tree when the save points the survey at another segment", async () => {
    storeSegment(interaction([restrictedId]), { ownSegment: false });
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });

    // The filters sent are not what the survey would be targeted with, so they decide nothing.
    await expect(
      save([], { targetingActor: MEMBER_TARGETING_ACTOR }, [updateSurveyInput.id])
    ).rejects.toThrow(InvalidInputError);
    expect(prisma.survey.update).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  // ENG-6957: other surveys listed on the segment are not connected, so they add nothing to check.
  test("checks only what the filters add when the save lists other surveys on the segment", async () => {
    storeSegment(interaction([restrictedId]));

    await save(interaction([restrictedId]), { targetingActor: MEMBER_TARGETING_ACTOR }, [
      "clothersurvey000000000001",
    ]);

    expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: segmentId }),
        data: { filters: interaction([restrictedId]) },
      })
    );
  });

  // ENG-6955: a stored hidden id only rides along in a filter that keeps its operator, scope and window.
  test.each([
    ["operator", { qualifier: { operator: "haveNotCompleted" } }],
    ["within", { value: { surveyScope: "specific", within: { amount: 7, unit: "days" } } }],
  ])("refuses a member who changes the %s of a filter holding a restricted survey", async (_, change) => {
    storeSegment(interaction([restrictedId]));
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });
    const [base] = interaction([restrictedId]);
    const edited = [
      {
        ...base,
        resource: {
          ...base.resource,
          ...change,
          value: {
            ...base.resource.value,
            surveyIds: [restrictedId],
            ...(change as { value?: object }).value,
          },
        },
      },
    ];

    await expect(save(edited, { targetingActor: MEMBER_TARGETING_ACTOR })).rejects.toThrow(InvalidInputError);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("refuses a member who changes a filter while a sibling filter still reads the same restricted survey", async () => {
    const [base] = interaction([restrictedId]);
    const sibling = { ...base, id: "clf21234567890123456789012" };
    storeSegment([base, sibling]);
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });
    const edited = [
      { ...base, resource: { ...base.resource, qualifier: { operator: "haveNotCompleted" } } },
      sibling,
    ];

    await expect(save(edited, { targetingActor: MEMBER_TARGETING_ACTOR })).rejects.toThrow(InvalidInputError);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("refuses a member who drops the only other survey from a filter holding a restricted one", async () => {
    const visibleId = "clvisible000000000000000001";
    const stored = interaction([visibleId, restrictedId]);
    storeSegment(stored);
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: visibleId }]);
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });

    await expect(
      save(interaction([restrictedId]), { targetingActor: MEMBER_TARGETING_ACTOR })
    ).rejects.toThrow(InvalidInputError);
  });

  // ENG-7539: the editor only held the tree without the surveys the saver can't see.
  test("puts the hidden surveys back into a locked rule the member saved unchanged", async () => {
    storeSegment(interaction([restrictedId]));
    const [base] = interaction([]);
    const redacted = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];

    await save(redacted, { targetingActor: MEMBER_TARGETING_ACTOR });

    expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { filters: interaction([restrictedId]) } })
    );
  });

  // CodeRabbit 4928619069: a full save is held to `ZSurvey`, which a locked rule holding no visible survey
  // fails until its hidden surveys are back. Goes through the real validation, not a draft save.
  test.each([
    ["a legacy write", {}],
    ["a write with its Embedded Data", { embeddedFields: [] }],
  ])(
    "a full save (%s) takes back a locked rule holding no survey the member sees, then holds it to ZSurvey",
    async (_label, extra) => {
      storeSegment(interaction([restrictedId]));
      // The stored survey is live, like the save.
      prisma.survey.findUnique.mockReset();
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
        ...mockSurveyOutput,
        status: "inProgress",
        segment: {
          id: segmentId,
          title: "seg",
          description: null,
          isPrivate: true,
          filters: interaction([restrictedId]),
          workspaceId: updateSurveyInput.workspaceId,
          surveys: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const [base] = interaction([]);
      const redacted = [
        { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
      ];
      const fullSave = (filters: unknown) =>
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            ...extra,
            status: "inProgress",
            type: "app",
            segment: {
              id: segmentId,
              title: "seg",
              description: null,
              isPrivate: true,
              filters,
              workspaceId: updateSurveyInput.workspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as Parameters<typeof updateSurveyInternal>[0],
          false,
          { targetingActor: MEMBER_TARGETING_ACTOR }
        );

      await fullSave(redacted);

      expect(prisma.segment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { filters: interaction([restrictedId]) } })
      );
    }
  );

  // A shared segment is only linked by a survey save, never written from it, so its redacted locked rule
  // (no survey the member sees) must not fail the stored-form check.
  test("a full save keeps a shared segment whose locked rule holds no survey the member sees", async () => {
    storeSegment(interaction([restrictedId]));
    const [base] = interaction([]);
    const redacted = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];
    const sharedSegment = {
      id: segmentId,
      title: "Shared segment",
      description: null,
      isPrivate: false,
      workspaceId: updateSurveyInput.workspaceId,
      surveys: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    prisma.survey.findUnique.mockReset();
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
      ...mockSurveyOutput,
      status: "inProgress",
      segment: { ...sharedSegment, filters: interaction([restrictedId]) },
    });

    await expect(
      updateSurveyInternal(
        {
          ...updateSurveyInput,
          embeddedFields: [],
          status: "inProgress",
          type: "app",
          segment: { ...sharedSegment, filters: redacted },
        } as Parameters<typeof updateSurveyInternal>[0],
        false,
        { targetingActor: MEMBER_TARGETING_ACTOR }
      )
    ).resolves.toBeDefined();
    expect(prisma.segment.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ filters: expect.anything() }) })
    );
  });

  test("a full save refuses a rule that holds no survey and isn't a stored locked rule", async () => {
    storeSegment([]);
    const [base] = interaction([]);
    const forged = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];

    await expect(
      updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "inProgress",
          type: "app",
          segment: {
            id: segmentId,
            title: "seg",
            description: null,
            isPrivate: true,
            filters: forged,
            workspaceId: updateSurveyInput.workspaceId,
            surveys: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        } as Parameters<typeof updateSurveyInternal>[0],
        false,
        { targetingActor: MEMBER_TARGETING_ACTOR }
      )
    ).rejects.toThrow(ValidationError);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("restores a locked mixed rule saved unchanged, without counting its hidden survey as added", async () => {
    const visibleId = "clvisible000000000000000001";
    storeSegment(interaction([visibleId, restrictedId]));
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: visibleId }]);
    const [base] = interaction([visibleId]);
    const redacted = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];

    await save(redacted, { targetingActor: MEMBER_TARGETING_ACTOR });

    expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { filters: interaction([visibleId, restrictedId]) } })
    );
  });

  test("refuses a member who changes the visible surveys of a locked mixed rule", async () => {
    const visibleId = "clvisible000000000000000001";
    const otherVisibleId = "clvisible000000000000000002";
    storeSegment(interaction([visibleId, restrictedId]));
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: visibleId }, { id: otherVisibleId }]);
    const [base] = interaction([otherVisibleId]);
    const edited = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];

    await expect(save(edited, { targetingActor: MEMBER_TARGETING_ACTOR })).rejects.toThrow(
      `The rule ${base.id} uses surveys you can't see`
    );
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("refuses a member who changes the operator of a locked rule, naming the rule", async () => {
    storeSegment(interaction([restrictedId]));
    const [base] = interaction([]);
    const edited = [
      {
        ...base,
        resource: {
          ...base.resource,
          qualifier: { operator: "haveNotCompleted" },
          value: { ...base.resource.value, hiddenSurveyCount: 1 },
        },
      },
    ];

    await expect(save(edited, { targetingActor: MEMBER_TARGETING_ACTOR })).rejects.toThrow(
      `The rule ${base.id} uses surveys you can't see`
    );
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("lets a member remove a locked rule", async () => {
    storeSegment(interaction([restrictedId]));

    await save([], { targetingActor: MEMBER_TARGETING_ACTOR });

    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { filters: [] } })
    );
  });

  test("lets an organization owner change a filter holding a restricted survey", async () => {
    storeSegment(interaction([restrictedId]));
    const [base] = interaction([restrictedId]);
    const edited = [{ ...base, resource: { ...base.resource, qualifier: { operator: "haveNotCompleted" } } }];

    await save(edited, {
      targetingActor: { enforced: true, isOrganizationAdmin: true, kind: "user", userId: "u0" },
    });

    expect(prisma.segment.updateMany).toHaveBeenCalled();
  });

  test("fails closed when a save adds a survey with no actor to check it against", async () => {
    storeSegment([]);

    await expect(save(interaction([restrictedId]), {})).rejects.toThrow(/acting user or API key/);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("needs no actor when the save leaves the targeting's surveys alone", async () => {
    storeSegment(interaction([restrictedId]));

    await save(interaction([restrictedId]), {});

    expect(prisma.segment.updateMany).toHaveBeenCalled();
  });
});

// Decision 3: a new workspace has no contact directory until an owner or manager assigns one. Its app
// surveys still get a private segment, kept in the workspace, and it takes no filters.
describe("app survey targeting in a workspace with no contact directory", () => {
  const PLAN_FILTER = [
    {
      id: "clf01234567890123456789012",
      connector: null,
      resource: {
        id: "clf11234567890123456789012",
        root: { type: "attribute", contactAttributeKey: "plan" },
        qualifier: { operator: "equals" },
        value: "pro",
      },
    },
  ] as unknown as TBaseFilters;

  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null);
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  afterEach(() => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(mockDirectoryId);
  });

  const saveDraft = (filters: TBaseFilters) =>
    updateSurveyInternal(
      {
        ...updateSurveyInput,
        status: "draft",
        type: "app",
        segment: { ...OWN_PRIVATE_SEGMENT, filters },
      } as never,
      true
    );

  test("saves the survey's own private segment again", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: null,
      workspaceId: updateSurveyInput.workspaceId,
    });
    mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

    await saveDraft([]);

    expect(prisma.segment.updateMany).toHaveBeenCalledTimes(1);
  });

  test("refuses filters, which could match no contact", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: null,
      workspaceId: updateSurveyInput.workspaceId,
    });

    await expect(saveDraft(PLAN_FILTER)).rejects.toThrow(
      new InvalidInputError(CONTACT_DIRECTORY_MISSING_MESSAGE)
    );
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("still refuses another workspace's segment", async () => {
    // Stored with no segment, so the one sent is not the survey's own (that one is kept, see below).
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: null,
      workspaceId: "clotherworkspace1234567890",
    });

    await expect(saveDraft([])).rejects.toThrow(ResourceNotFoundError);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });
});

describe("an app survey stored on another contact directory's segment (decisions 1 and 4)", () => {
  const OLD_DIRECTORY_FILTER = [
    {
      id: "clf01234567890123456789012",
      connector: null,
      resource: {
        id: "clf11234567890123456789012",
        root: { type: "attribute", contactAttributeKey: "plan" },
        qualifier: { operator: "equals" },
        value: "pro",
      },
    },
  ] as unknown as TBaseFilters;

  /** The live survey as stored: on its own private segment, which sits in the directory it left. */
  const storedSurvey = () => ({
    ...mockSurveyOutput,
    status: "inProgress" as const,
    type: "app" as const,
    segment: {
      ...OWN_PRIVATE_SEGMENT,
      filters: OLD_DIRECTORY_FILTER,
      surveys: [{ id: updateSurveyInput.id }],
    },
  });

  const pause = (filters: TBaseFilters = OLD_DIRECTORY_FILTER, segmentId = OWN_PRIVATE_SEGMENT.id) =>
    updateSurvey({
      ...updateSurveyInput,
      name: "Renamed",
      status: "paused",
      type: "app",
      segment: { ...OWN_PRIVATE_SEGMENT, id: segmentId, filters },
    });

  const expectNoSegmentWrite = () => {
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    expect(prisma.segment.update).not.toHaveBeenCalled();
    expect(prisma.segment.deleteMany).not.toHaveBeenCalled();
    expect(prisma.survey.updateMany).not.toHaveBeenCalled();
    // The one survey write is the save itself, which carries no segment.
    expect(prisma.survey.update).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data).not.toHaveProperty("segment");
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  afterEach(() => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(mockDirectoryId);
  });

  test("saves a status change and an edit after the workspace joined another directory", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(storedSurvey());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: "cloldirectory00000000001",
      workspaceId: updateSurveyInput.workspaceId,
    });
    prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

    await pause();

    expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data).toMatchObject({
      name: "Renamed",
      status: "paused",
    });
    expectNoSegmentWrite();
  });

  test("saves when the workspace has no directory, filters and all", async () => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null);
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(storedSurvey());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: "cloldirectory00000000001",
      workspaceId: updateSurveyInput.workspaceId,
    });
    prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

    await pause();

    expectNoSegmentWrite();
  });

  test("writes no filter edit to that segment", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(storedSurvey());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: "cloldirectory00000000001",
      workspaceId: updateSurveyInput.workspaceId,
    });
    prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

    await pause([]);

    expectNoSegmentWrite();
  });

  test("still refuses another directory's segment the survey is not stored with", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(storedSurvey());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: "cloldirectory00000000001",
      workspaceId: updateSurveyInput.workspaceId,
    });

    await expect(pause(OLD_DIRECTORY_FILTER, "clforeignsegment00000001")).rejects.toThrow(
      ResourceNotFoundError
    );
    expect(prisma.survey.update).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });
});
