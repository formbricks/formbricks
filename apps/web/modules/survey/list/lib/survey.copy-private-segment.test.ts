import {
  mockExistingSurveyDetails,
  mockNewSurveyResult,
  mockSourceWorkspace,
  mockTargetWorkspace,
  resetMocks,
  sourceWorkspaceId,
  surveyId,
  targetWorkspaceId,
  targetingMocks,
  userId,
} from "./__mocks__/survey-setup";
import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError } from "@formbricks/types/errors";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SegmentRuleRefusedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getQuotas } from "@/modules/ee/quotas/lib/quotas";
import { doesWorkspaceExist, getWorkspaceWithLanguages } from "@/modules/survey/list/lib/workspace";
// Import the module to be tested
import { copySurveyToOtherWorkspace } from "./survey";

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

  // ENG-6870: a same-workspace copy keeps the targeting, so the copier must see what it reads.
  test("refuses a copy whose targeting reads a survey hidden from the copier where it lands", async () => {
    const memberActor = { enforced: true, isOrganizationAdmin: false, kind: "user", userId };
    const filters = [{ id: "f1", connector: null, resource: [] }];
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters },
    } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);
    targetingMocks.resolveSurveyActorContext.mockResolvedValue(memberActor);
    const refused = new Error("Segment filters reference a survey you don't have access to");
    targetingMocks.assertSegmentSurveyFiltersVisible.mockRejectedValueOnce(refused);

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId)
    ).rejects.toBe(refused);
    expect(targetingMocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      filters,
      sourceWorkspaceId,
      memberActor,
      "seg_public"
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();

    // Into another workspace the copied filters are checked there: an id foreign to the source can be a
    // hidden survey in the target.
    targetingMocks.assertSegmentSurveyFiltersVisible.mockClear();
    targetingMocks.assertSegmentSurveyFiltersVisible.mockRejectedValueOnce(refused);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toBe(refused);
    expect(targetingMocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      filters,
      targetWorkspaceId,
      memberActor,
      undefined
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("should handle private segment: create new private segment in target", async () => {
    const surveyWithPrivateSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_private", isPrivate: true, filters: [{ type: "user", value: "test" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValue(
      surveyWithPrivateSegment
    );

    const mockNewSurveyWithSegment = { ...mockNewSurveyResult, segment: { id: "new_seg_private" } };
    vi.mocked(prisma.survey.create, { partial: true }).mockResolvedValue(mockNewSurveyWithSegment);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: {
            create: {
              title: "new_cuid2_id",
              isPrivate: true,
              filters: surveyWithPrivateSegment.segment.filters,
              workspace: { connect: { id: targetWorkspaceId } },
              directory: { connect: { id: `dir_${targetWorkspaceId}` } },
            },
          },
        }),
      })
    );
  });

  test("refuses a copy whose private segment would nest another survey's private segment (ENG-7269)", async () => {
    const surveyWithPrivateSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_private", isPrivate: true, filters: [{ type: "user", value: "test" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValue(
      surveyWithPrivateSegment
    );
    targetingMocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(InvalidInputError);
    expect(targetingMocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      surveyWithPrivateSegment.segment.filters,
      [],
      targetWorkspaceId,
      `dir_${targetWorkspaceId}`
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("refuses a copy whose private segment names a Restricted survey, its source included (ENG-7539)", async () => {
    const surveyWithPrivateSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_private", isPrivate: true, filters: [{ type: "user", value: "test" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValue(
      surveyWithPrivateSegment
    );
    targetingMocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValueOnce(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    // Every reference of the copy is new: no survey is exempt.
    // Every id is looked up among the source's surveys (CodeRabbit 4928619113).
    expect(targetingMocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      surveyWithPrivateSegment.segment.filters,
      [],
      { workspaceIds: [sourceWorkspaceId], directoryId: null }
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("refuses a copy naming a Restricted survey of the target's scope, outside the source's (ENG-7539)", async () => {
    const surveyWithPrivateSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_private", isPrivate: true, filters: [{ type: "user", value: "test" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValue(
      surveyWithPrivateSegment
    );
    // The source's scope holds no Restricted survey; the target's does (CodeRabbit 4929380472).
    targetingMocks.assertNoAddedRestrictedSurveyReferences
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE));

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    expect(targetingMocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenLastCalledWith(
      surveyWithPrivateSegment.segment.filters,
      [],
      expect.objectContaining({ workspaceIds: [targetWorkspaceId] })
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("refuses a cross-workspace copy whose recreated shared segment names a Restricted survey (ENG-7539)", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [{ id: "f" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    targetingMocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValueOnce(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(SegmentRuleRefusedError);
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("refuses a cross-workspace copy whose shared segment nests a private segment there (ENG-7269)", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [{ id: "nests" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    targetingMocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(InvalidInputError);
    expect(targetingMocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      surveyWithPublicSegment.segment.filters,
      [],
      targetWorkspaceId,
      `dir_${targetWorkspaceId}`
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("should handle public segment: connect if same workspace, create new if different workspace (no existing in target)", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(getWorkspaceWithLanguages)
      .mockReset() // for same workspace part
      .mockResolvedValueOnce(mockSourceWorkspace);

    // Case 1: Same workspace
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId); // target is same
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: { connect: { id: "seg_public" } },
        }),
      })
    );

    // Reset for different env part
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(prisma.survey.create, { partial: true }).mockResolvedValue(mockNewSurveyResult);
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(null); // No existing public segment with same title in target
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);

    // Case 2: Different workspace, segment with same title does not exist in target
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    // ENG-7269: the copied tree is new in the target workspace, so its references are checked there.
    expect(targetingMocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      surveyWithPublicSegment.segment.filters,
      [],
      targetWorkspaceId,
      `dir_${targetWorkspaceId}`
    );
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: {
            create: {
              title: "Public Segment",
              isPrivate: false,
              filters: [],
              workspace: { connect: { id: targetWorkspaceId } },
              directory: { connect: { id: `dir_${targetWorkspaceId}` } },
            },
          },
        }),
      })
    );
  });
});
