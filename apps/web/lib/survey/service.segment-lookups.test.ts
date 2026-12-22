import {
  OWNER_TARGETING_ACTOR,
  OWN_PRIVATE_SEGMENT,
  WORKSPACE_CREATION_FACTS,
  draftSurveyWithOwnPrivateSegment,
  mockActionClasses,
  mockCreateSurveyInput,
  mockDirectoryId,
  mockWorkspaceId,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma, Survey } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TActionClass } from "@formbricks/types/action-classes";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { SegmentSurveysChangedError } from "@/modules/ee/contacts/segments/lib/segment-errors";
import { lockSavedSegmentTarget } from "@/modules/ee/contacts/segments/lib/segment-target-lock";
import { testInputValidation } from "@/vitestSetup";
import { mockId, mockOrganizationOutput, mockSurveyOutput, updateSurveyInput } from "./__mock__/survey.mock";
import { createSurvey, getSurveysBySegmentId, loadNewSegmentInSurvey } from "./service";

describe("Tests for createSurvey", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValue(mockActionClasses as TActionClass[]);
    // `createSurvey` re-reads the survey after reconciling its Embedded Data rows (ENG-2412), so the
    // mock has to answer that read too. Echoing whatever the test made `survey.create` resolve to
    // keeps each test's own fixture the single source of truth for the created shape.
    prisma.survey.findUniqueOrThrow.mockImplementation((async () => {
      const created: unknown = prisma.survey.create.mock.results.at(-1)?.value;
      const value: unknown = created instanceof Promise ? await created : created;
      return value;
    }) as never);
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
      prisma.survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());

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
      prisma.survey.update.mockImplementationOnce((() => {
        order.push("update");
        return Promise.resolve({ ...mockSurveyOutput, segmentId: mockNewSegmentId });
      }) as never);

      // A client of its own, so the lock is seen to take the transaction's, not the global one.
      const tx = { survey: prisma.survey, segment: prisma.segment, $executeRaw: prisma.$executeRaw };
      vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback) => callback(tx as never));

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
