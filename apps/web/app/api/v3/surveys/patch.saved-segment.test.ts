import {
  SHARED_SEGMENT_ID,
  actionClass,
  actor,
  appCurrentSurvey,
  attributeFilters,
  resetPatchMocks,
  workspaceId,
} from "./__mocks__/patch-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TooManyRequestsError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { deletePrivateSegmentIfUnused } from "@/modules/ee/contacts/segments/lib/segments";
import { patchV3Survey } from "./patch-entry";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import { assertV3SurveySegmentTarget, detachV3SurveyToOwnSegment } from "./saved-segment-targeting";
import {
  V3SurveyTargetingChangedError,
  V3SurveyTargetingRateLimitedError,
  areV3SurveyTargetingFiltersEqual,
  assertV3SurveyTargetingFilterReferences,
  chargeV3SurveySegmentWrite,
  setV3SurveySegmentFilters,
} from "./targeting";
import { V3SurveyWritePermissionError } from "./write-permissions";

describe("patchV3Survey", () => {
  beforeEach(resetPatchMocks);

  describe("app surveys", () => {
    describe("targeting a saved segment (ENG-7746)", () => {
      beforeEach(() => {
        vi.mocked(assertV3SurveySegmentTarget).mockResolvedValue({ directoryId: "dir_1" });
      });

      test("is refused in a workspace with no contact directory, with the no-directory message", async () => {
        vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_no_directory", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toThrow(new V3SurveyWritePermissionError(CONTACT_DIRECTORY_MISSING_MESSAGE));

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("relays the segment check's refusal and writes nothing", async () => {
        vi.mocked(assertV3SurveySegmentTarget).mockRejectedValue(
          new V3SurveyReferenceValidationError([
            { name: "targeting.segmentId", reason: "not found", code: "invalid_reference" },
          ])
        );

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_refused", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toMatchObject({ invalidParams: [{ name: "targeting.segmentId" }] });

        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      test("checks the segment against an API key's view when no caller is given (fails closed)", async () => {
        await patchV3Survey(
          appCurrentSurvey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach_no_actor", organizationId: "org_1" }
        );

        expect(assertV3SurveySegmentTarget).toHaveBeenCalledWith(
          expect.objectContaining({ actor: { enforced: true, kind: "apiKey" } })
        );
      });

      test("answers 409 when the survey moved to another segment before the connect landed", async () => {
        vi.mocked(prisma.survey.update).mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
        );
        vi.mocked(prisma.survey.findFirst).mockResolvedValue({
          updatedAt: appCurrentSurvey.updatedAt,
          archivedAt: null,
          segmentId: "clsgother00000000000000001",
        } as never);

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_moved", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
      });

      test("filters on a survey on a saved segment detach it, in one transaction, charged and checked (ENG-7746)", async () => {
        vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(true);
        vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
        vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
        vi.mocked(detachV3SurveyToOwnSegment).mockResolvedValue("clsgnewown000000000000001");
        const survey = {
          ...appCurrentSurvey,
          segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: attributeFilters },
        } as unknown as TSurvey;

        // The saved segment's own filters still detach: `{ filters }` is only sent to leave it.
        await patchV3Survey(
          survey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_filters_on_shared", organizationId: "org_1", targetingActor: actor }
        );

        expect(chargeV3SurveySegmentWrite).toHaveBeenCalledWith(workspaceId);
        // Checked as new filters: none of the saved segment's references is taken as already there.
        expect(assertV3SurveyTargetingFilterReferences).toHaveBeenCalledWith(
          workspaceId,
          attributeFilters,
          expect.anything(),
          undefined,
          []
        );
        expect(detachV3SurveyToOwnSegment).toHaveBeenCalledWith(prisma, {
          surveyId: survey.id,
          workspaceId,
          directoryId: "dir_1",
          filters: attributeFilters,
        });
        expect(prisma.survey.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ segmentId: SHARED_SEGMENT_ID }),
            data: expect.objectContaining({ segment: { connect: { id: "clsgnewown000000000000001" } } }),
          })
        );
        expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
        expect(deletePrivateSegmentIfUnused).not.toHaveBeenCalled();
      });

      test("charges the workspace's state-mutation budget for an attach, before the segment checks", async () => {
        await patchV3Survey(
          appCurrentSurvey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach_charged", organizationId: "org_1", targetingActor: actor }
        );

        expect(chargeV3SurveySegmentWrite).toHaveBeenCalledWith(workspaceId);
        expect(vi.mocked(chargeV3SurveySegmentWrite).mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(assertV3SurveySegmentTarget).mock.invocationCallOrder[0]
        );
      });

      test("a spent budget refuses the attach before any check or write", async () => {
        vi.mocked(chargeV3SurveySegmentWrite).mockRejectedValue(
          new V3SurveyTargetingRateLimitedError(new TooManyRequestsError("Try again in 30s", 30))
        );

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_limited", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toBeInstanceOf(V3SurveyTargetingRateLimitedError);

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      test("a spent budget refuses a detach before any write", async () => {
        vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
        vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
        vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
        vi.mocked(chargeV3SurveySegmentWrite).mockRejectedValue(
          new V3SurveyTargetingRateLimitedError(new TooManyRequestsError("Try again in 30s", 30))
        );
        const survey = {
          ...appCurrentSurvey,
          segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: [] },
        } as unknown as TSurvey;

        await expect(
          patchV3Survey(
            survey,
            { targeting: { filters: attributeFilters } },
            { requestId: "req_detach_limited", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toBeInstanceOf(V3SurveyTargetingRateLimitedError);

        expect(detachV3SurveyToOwnSegment).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      test("changing the survey's own filters, or targeting nothing new, spends no segment budget", async () => {
        vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
        await patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_own_filters", organizationId: "org_1", targetingActor: actor }
        );
        await patchV3Survey(
          {
            ...appCurrentSurvey,
            segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: [] },
          } as unknown as TSurvey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_same_segment", organizationId: "org_1", targetingActor: actor }
        );

        expect(setV3SurveySegmentFilters).toHaveBeenCalled();
        expect(chargeV3SurveySegmentWrite).not.toHaveBeenCalled();
      });
    });

    test("rejects unknown trigger action class ids before writing", async () => {
      vi.mocked(getActionClasses).mockResolvedValue([]);

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { distribution: { triggers: [{ actionClassId: actionClass.id }] } },
          { requestId: "req_app_patch_5", organizationId: "org_1" }
        )
      ).rejects.toThrow(V3SurveyReferenceValidationError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });
});
