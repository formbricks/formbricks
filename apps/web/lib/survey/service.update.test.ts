import {
  OWN_PRIVATE_SEGMENT,
  SURVEY_SERVICE_TEST_TIMEOUT_MS,
  draftSurveyWithOwnPrivateSegment,
  mockDirectoryId,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TActionClass } from "@formbricks/types/action-classes";
import {
  DatabaseError,
  InvalidInputError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { holdSegmentFilterAttributeKeys } from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyLanguages,
  mockSurveyOutput,
  mockTransformedSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { updateSurvey, updateSurveyInternal } from "./service";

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
  });
});
