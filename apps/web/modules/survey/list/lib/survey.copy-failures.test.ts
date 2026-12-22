import {
  UNENFORCED_CONTEXT,
  makePrismaKnownError,
  mockExistingSurveyDetails,
  mockNewSurveyResult,
  mockSourceWorkspace,
  mockTargetWorkspace,
  resetMocks,
  sourceWorkspaceId,
  surveyId,
  targetWorkspaceId,
  userId,
} from "./__mocks__/survey-setup";
import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { checkForInvalidMediaInBlocks } from "@/lib/survey/utils";
import { validateInputs } from "@/lib/utils/validate";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getQuotas } from "@/modules/ee/quotas/lib/quotas";
import { doesWorkspaceExist, getWorkspaceWithLanguages } from "@/modules/survey/list/lib/workspace";
// Import the module to be tested
import { copySurveyToOtherWorkspace, getWorkspaceSurveyCount } from "./survey";

describe("copySurveyToOtherWorkspace", () => {
  beforeEach(() => {
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(mockExistingSurveyDetails);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(prisma.survey.create, { partial: true }).mockResolvedValue(mockNewSurveyResult);
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(prisma.surveyQuota.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);
  });

  test("should handle public segment: create new with appended timestamp if different workspace and segment with same title exists in target", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [] },
    };
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(prisma.survey.create, { partial: true, deep: true }).mockResolvedValue(mockNewSurveyResult);
    vi.mocked(prisma.segment.findFirst, { partial: true, deep: true }).mockResolvedValue({
      id: "existing_target_seg",
    }); // Segment with same title EXISTS
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);
    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(1234567890);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    // Titles are unique per directory, so the clash is looked for in the target's directory.
    expect(prisma.segment.findFirst).toHaveBeenCalledWith({
      where: { title: "Public Segment", isPrivate: false, directoryId: `dir_${targetWorkspaceId}` },
    });
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: {
            create: {
              title: `Public Segment-1234567890`,
              isPrivate: false,
              filters: [],
              workspace: { connect: { id: targetWorkspaceId } },
              directory: { connect: { id: `dir_${targetWorkspaceId}` } },
            },
          },
        }),
      })
    );
    dateNowSpy.mockRestore();
  });

  test("renames a public segment whose title is the id of a survey of the target (ENG-7561)", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [] },
    };
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(prisma.survey.create, { partial: true, deep: true }).mockResolvedValue(mockNewSurveyResult);
    // No segment of that title in the target, but a survey of the target has the title as its id: its save
    // would take the copy for its own private segment.
    vi.mocked(prisma.segment.findFirst, { partial: true, deep: true }).mockResolvedValue(null);
    vi.mocked(prisma.survey.findFirst, { partial: true, deep: true }).mockResolvedValue({
      id: "Public Segment",
    });
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);
    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(1234567890);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    expect(prisma.survey.findFirst).toHaveBeenCalledWith({
      where: {
        id: "Public Segment",
        workspace: { organization: { contactDirectories: { some: { id: `dir_${targetWorkspaceId}` } } } },
      },
      select: { id: true },
    });
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: {
            create: {
              title: `Public Segment-1234567890`,
              isPrivate: false,
              filters: [],
              workspace: { connect: { id: targetWorkspaceId } },
              directory: { connect: { id: `dir_${targetWorkspaceId}` } },
            },
          },
        }),
      })
    );
    dateNowSpy.mockRestore();
  });

  // Decision 24: a workspace on the segment's directory shares it, so the copy uses the segment itself.
  test("should connect a public segment when the target workspace is on its directory", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: {
        id: "seg_public",
        title: "Public Segment",
        isPrivate: false,
        filters: [],
        directoryId: `dir_${targetWorkspaceId}`,
      },
    };
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(prisma.survey.create, { partial: true }).mockResolvedValue(mockNewSurveyResult);
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ segment: { connect: { id: "seg_public" } } }),
      })
    );
    expect(prisma.segment.findFirst).not.toHaveBeenCalled();
  });

  test("should throw ResourceNotFoundError if source workspace not found", async () => {
    vi.mocked(doesWorkspaceExist).mockResolvedValueOnce(null);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new ResourceNotFoundError("Workspace", sourceWorkspaceId));
  });

  test("should throw ResourceNotFoundError if source workspace with languages not found", async () => {
    vi.mocked(getWorkspaceWithLanguages).mockReset().mockResolvedValueOnce(null);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new ResourceNotFoundError("Workspace", sourceWorkspaceId));
  });

  test("should throw ResourceNotFoundError if existing survey not found", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue(null);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new ResourceNotFoundError("Survey", surveyId));
  });

  test("should throw ResourceNotFoundError if target workspace not found (different workspace copy)", async () => {
    vi.mocked(doesWorkspaceExist).mockResolvedValueOnce(sourceWorkspaceId).mockResolvedValueOnce(null);
    vi.mocked(getWorkspaceWithLanguages).mockReset();
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(null);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new ResourceNotFoundError("Workspace", targetWorkspaceId));
  });

  test("should throw DatabaseError on Prisma create error", async () => {
    const prismaError = makePrismaKnownError();
    vi.mocked(prisma.survey.create).mockRejectedValue(prismaError);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalledWith(prismaError, "Error copying survey to other workspace");
  });

  test("should rethrow unknown error during copy", async () => {
    const unknownError = new Error("Some unknown error during copy");
    vi.mocked(prisma.survey.create).mockRejectedValue(unknownError);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(unknownError);
  });

  test("should handle survey with no languages", async () => {
    const surveyWithoutLanguages = { ...mockExistingSurveyDetails, languages: [] };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithoutLanguages);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          languages: undefined,
        }),
      })
    );
  });

  test("should handle survey with no triggers", async () => {
    const surveyWithoutTriggers = { ...mockExistingSurveyDetails, triggers: [] };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithoutTriggers);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          triggers: { create: [] },
        }),
      })
    );
  });

  test("creates a copy without inline triggers with an explicit SQL NULL (Prisma.DbNull)", async () => {
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue({
      ...mockExistingSurveyDetails,
      inlineTriggers: null,
    });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    const data = vi.mocked(prisma.survey.create).mock.calls[0][0].data;
    expect(data.inlineTriggers).toBe(Prisma.DbNull);
  });

  test("refuses a copy whose blocks carry invalid media, before writing anything", async () => {
    vi.mocked(checkForInvalidMediaInBlocks).mockReturnValueOnce({
      ok: false,
      error: new InvalidInputError("Invalid image URL in block1"),
    });

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new InvalidInputError("Invalid image URL in block1"));
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("should copy recontact options (displayOption, recontactDays, displayLimit)", async () => {
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          displayOption: "respondMultiple",
          recontactDays: 7,
          displayLimit: 5,
        }),
      })
    );
  });

  test("should copy recontact options with null values", async () => {
    const surveyWithNullRecontact = {
      ...mockExistingSurveyDetails,
      displayOption: "displayOnce" as const,
      recontactDays: null,
      displayLimit: null,
    };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithNullRecontact);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          displayOption: "displayOnce",
          recontactDays: null,
          displayLimit: null,
        }),
      })
    );
  });
});

describe("getWorkspaceSurveyCount", () => {
  const workspaceId = "clq5n7p1q0000m7z0h5p6g3r3";

  beforeEach(() => {
    resetMocks();
    vi.mocked(validateInputs).mockReturnValue([] as never);
  });

  test("counts archived surveys too, so an all-archived workspace is not empty", async () => {
    vi.mocked(prisma.survey.count).mockResolvedValue(3);

    await expect(getWorkspaceSurveyCount(workspaceId, UNENFORCED_CONTEXT)).resolves.toBe(3);
    // No archivedAt narrowing: an archived survey still makes the workspace non-empty.
    expect(prisma.survey.count).toHaveBeenCalledWith({ where: { workspaceId, AND: [] } });
  });

  test("returns 0 when the workspace has no surveys at all", async () => {
    vi.mocked(prisma.survey.count).mockResolvedValue(0);

    await expect(getWorkspaceSurveyCount(workspaceId, UNENFORCED_CONTEXT)).resolves.toBe(0);
  });

  test("throws DatabaseError on a Prisma known request error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("db down", {
      code: "P2010",
      clientVersion: "4.0.0",
    });
    vi.mocked(prisma.survey.count).mockRejectedValue(prismaError);

    await expect(getWorkspaceSurveyCount(workspaceId, UNENFORCED_CONTEXT)).rejects.toThrow(DatabaseError);
  });
});
