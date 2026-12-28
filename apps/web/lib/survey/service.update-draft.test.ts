import { OWN_PRIVATE_SEGMENT, SURVEY_SERVICE_TEST_TIMEOUT_MS } from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TActionClass } from "@formbricks/types/action-classes";
import { DatabaseError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TSurvey, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { SurveyChangedWhileSavingError, updateSurvey, updateSurveyInternal } from "./service";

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
