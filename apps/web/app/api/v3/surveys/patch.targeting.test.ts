import {
  SHARED_SEGMENT_ID,
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  type TSurveyUpdateReturn,
  actor,
  appCurrentSurvey,
  attributeFilters,
  currentSurvey,
  readBackUpdatedSurvey,
  workspaceId,
} from "./__mocks__/patch-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { deletePrivateSegmentIfUnused } from "@/modules/ee/contacts/segments/lib/segments";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import {
  isSurveySchedulingDue,
  normalizeSurveyScheduling,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import { patchV3Survey } from "./patch-entry";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import {
  assertV3SurveySegmentTarget,
  detachV3SurveyToOwnSegment,
  lockV3SurveySegmentTarget,
} from "./saved-segment-targeting";
import {
  V3SurveyTargetingChangedError,
  areV3SurveyTargetingFiltersEqual,
  assertV3OwnSegmentNotNestedElsewhere,
  resolveV3ContactsEntitlement,
  setV3SurveySegmentFilters,
} from "./targeting";
import { V3SurveyWritePermissionError } from "./write-permissions";

describe("patchV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // The survey's segment sits in the workspace's own directory unless a test says otherwise.
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
    vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
    vi.mocked(prisma.language.upsert).mockImplementation(
      (args: TLanguageUpsertArgs): TLanguageUpsertReturn => {
        const workspaceIdCode = args.where.workspaceId_code;
        if (!workspaceIdCode) {
          throw new Error("Expected workspaceId_code upsert selector");
        }

        return Promise.resolve({
          id:
            workspaceIdCode.code === "en-US"
              ? "cllangenus000000000000000"
              : `cllang${workspaceIdCode.code.toLowerCase().replaceAll("-", "")}`,
          code: workspaceIdCode.code,
          alias: null,
          workspaceId: workspaceIdCode.workspaceId,
          createdAt: new Date("2026-04-21T10:00:00.000Z"),
          updatedAt: new Date("2026-04-21T10:00:00.000Z"),
        }) as TLanguageUpsertReturn;
      }
    );
    vi.mocked(prisma.survey.update).mockImplementation(
      (): TSurveyUpdateReturn => Promise.resolve({ id: currentSurvey.id }) as unknown as TSurveyUpdateReturn
    );
    vi.mocked(prisma.survey.findUniqueOrThrow).mockImplementation((() =>
      Promise.resolve(
        readBackUpdatedSurvey(vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data)
      )) as unknown as typeof prisma.survey.findUniqueOrThrow);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
    // ENG-1837: the patch reconciles the EmbeddedData rows in the same transaction as the survey
    // write, so the models that reconcile touches have to answer. Left as the real reconcile rather
    // than a module mock, so these tests keep proving it runs through the transaction's client.
    vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
    vi.mocked(prisma.surveyEmbeddedData.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.surveyEmbeddedData.create).mockResolvedValue({} as never);
    vi.mocked(prisma.embeddedData.create).mockResolvedValue({ id: "ed_1" } as never);
    vi.mocked(prisma.embeddedData.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.embeddedData.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(normalizeSurveyScheduling).mockImplementation(({ closeOn, publishOn }) => ({
      closeOn,
      publishOn,
    }));
    vi.mocked(isSurveySchedulingDue).mockReturnValue(false);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 0,
      publishedCount: 0,
      surveyUpdated: false,
    });
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      id: "org_1",
      name: "Organization",
      createdAt: new Date(),
      updatedAt: new Date(),
      billing: {
        limits: { monthly: { responses: 1000 }, workspaces: 1 },
        stripeCustomerId: null,
        usageCycleAnchor: null,
      },
      isAISmartToolsEnabled: false,
      whitelabel: undefined,
    });
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getActionClasses).mockResolvedValue([]);
    vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
      resolvedOrganizationId: "org_1",
      isContactsEnabled: true,
    });
    vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(true);
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
  });

  describe("app surveys", () => {
    test("guards a targeting write without a precondition by the updatedAt it read", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);

      await patchV3Survey(
        appCurrentSurvey,
        { targeting: { filters: attributeFilters } },
        { requestId: "req_app_guard", organizationId: "org_1" }
      );

      // The merged document is written from an unlocked read: a rename that landed since must not be
      // reverted by it.
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            segmentId: "clsg1234567890123456789012",
            updatedAt: appCurrentSurvey.updatedAt,
          }),
        })
      );
    });

    test("answers a targeting write that missed on updatedAt (a concurrent rename) with 409", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
      // Still on the same segment, so only `updatedAt` moved: a rename, or a move away and back (ABA).
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: new Date("2026-04-21T11:30:00.000Z"),
        archivedAt: null,
      } as never);

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_renamed", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    });

    test("refuses a targeting change while another segment nests the survey's own segment (ENG-7269)", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(assertV3OwnSegmentNotNestedElsewhere).mockRejectedValueOnce(
        new V3SurveyReferenceValidationError([{ name: "targeting.filters", reason: "nested elsewhere" }])
      );

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_nested", organizationId: "org_1" }
        )
      ).rejects.toThrow(V3SurveyReferenceValidationError);

      expect(assertV3OwnSegmentNotNestedElsewhere).toHaveBeenCalledWith(
        "clsg1234567890123456789012",
        undefined
      );
      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("rejects a targeting change when the app survey has no segment", async () => {
      // App surveys always get an auto-created segment; if one is missing, a targeting change must
      // fail loudly rather than return 200 while silently dropping the filters.
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      const segmentlessSurvey = { ...appCurrentSurvey, segment: null } as unknown as TSurvey;

      await expect(
        patchV3Survey(
          segmentlessSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_no_segment", organizationId: "org_1" }
        )
      ).rejects.toThrow(V3SurveyReferenceValidationError);

      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test.each([
      ["shared", { isPrivate: false, surveys: ["clsv1234567890123456789012"] }],
      [
        "used by another survey",
        { isPrivate: true, surveys: ["clsv1234567890123456789012", "clsvother000000000000000"] },
      ],
    ])(
      "detaches the survey onto its own segment instead of writing one that is %s (ENG-7269, ENG-7746)",
      async (_label, segment) => {
        vi.mocked(detachV3SurveyToOwnSegment).mockResolvedValue("clsgnewown000000000000001");
        const survey = {
          ...appCurrentSurvey,
          segment: { ...(appCurrentSurvey.segment ?? {}), ...segment },
        } as unknown as TSurvey;

        await patchV3Survey(
          survey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_patch_shared", organizationId: "org_1" }
        );

        // The segment it leaves is never written.
        expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
        expect(detachV3SurveyToOwnSegment).toHaveBeenCalledWith(prisma, {
          surveyId: survey.id,
          workspaceId,
          directoryId: "dir_1",
          filters: attributeFilters,
        });
        expect(prisma.survey.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ segmentId: "clsg1234567890123456789012" }),
            data: expect.objectContaining({ segment: { connect: { id: "clsgnewown000000000000001" } } }),
          })
        );
      }
    );

    test("rejects targeting changes when contacts are not enabled", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
        resolvedOrganizationId: "org_1",
        isContactsEnabled: false,
      });

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_patch_4", organizationId: "org_1" }
        )
      ).rejects.toThrow(V3SurveyWritePermissionError);

      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("rejects new targeting filters in a workspace with no contact directory, with the no-directory message", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_no_directory", organizationId: "org_1" }
        )
      ).rejects.toThrow(new V3SurveyWritePermissionError(CONTACT_DIRECTORY_MISSING_MESSAGE));

      expect(getWorkspaceContactDirectory).toHaveBeenCalledWith(workspaceId);
      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    describe("targeting a saved segment (ENG-7746)", () => {
      beforeEach(() => {
        vi.mocked(assertV3SurveySegmentTarget).mockResolvedValue({ directoryId: "dir_1" });
      });

      test("connects the survey in one transaction, guarded, and deletes the private segment it leaves", async () => {
        const tx = {
          survey: {
            update: vi.fn(vi.mocked(prisma.survey.update).getMockImplementation()),
            findUniqueOrThrow: vi.fn(vi.mocked(prisma.survey.findUniqueOrThrow).getMockImplementation()),
          },
          surveyEmbeddedData: {
            findMany: vi.fn().mockResolvedValue([]),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            create: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
          embeddedData: {
            create: vi.fn().mockResolvedValue({ id: "ed_1" }),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
        };
        vi.mocked(prisma.$transaction).mockImplementationOnce(((
          callback: (client: typeof tx) => Promise<unknown>
        ) => callback(tx)) as unknown as typeof prisma.$transaction);

        await patchV3Survey(
          appCurrentSurvey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach", organizationId: "org_1", targetingActor: actor }
        );

        expect(resolveV3ContactsEntitlement).toHaveBeenCalledWith(workspaceId, "org_1");
        expect(assertV3SurveySegmentTarget).toHaveBeenCalledWith({
          workspaceId,
          segmentId: SHARED_SEGMENT_ID,
          actor,
        });
        expect(lockV3SurveySegmentTarget).toHaveBeenCalledWith(tx, {
          workspaceId,
          segmentId: SHARED_SEGMENT_ID,
          directoryId: "dir_1",
          actor,
        });
        // Connected while the survey is still on the segment it was read with, and unchanged since the
        // read: without a precondition, the read's `updatedAt` guards the merged document it writes.
        expect(tx.survey.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              segmentId: "clsg1234567890123456789012",
              updatedAt: appCurrentSurvey.updatedAt,
            }),
            data: expect.objectContaining({ segment: { connect: { id: SHARED_SEGMENT_ID } } }),
          })
        );
        expect(deletePrivateSegmentIfUnused).toHaveBeenCalledWith(
          "clsg1234567890123456789012",
          workspaceId,
          tx
        );
        // The survey's own filters are not written.
        expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("leaves a shared segment it moves off in place", async () => {
        const survey = {
          ...appCurrentSurvey,
          segment: { id: "clsgother00000000000000001", isPrivate: false, surveys: [], filters: [] },
        } as unknown as TSurvey;

        await patchV3Survey(
          survey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach_from_shared", organizationId: "org_1", targetingActor: actor }
        );

        expect(prisma.survey.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ segmentId: "clsgother00000000000000001" }),
          })
        );
        expect(deletePrivateSegmentIfUnused).not.toHaveBeenCalled();
      });

      test("sending the segment the survey already has writes no targeting and needs no entitlement", async () => {
        vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
          resolvedOrganizationId: "org_1",
          isContactsEnabled: false,
        });
        const survey = {
          ...appCurrentSurvey,
          segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: [] },
        } as unknown as TSurvey;

        await patchV3Survey(
          survey,
          { name: "Renamed", targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach_same", organizationId: "org_1", targetingActor: actor }
        );

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(lockV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data).not.toHaveProperty("segment");
        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].where).not.toHaveProperty("segmentId");
      });

      test("a survey on a saved segment keeps it when the patch leaves targeting out", async () => {
        const survey = {
          ...appCurrentSurvey,
          segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: [{ id: "f" }] },
        } as unknown as TSurvey;

        await patchV3Survey(survey, { name: "Renamed" }, { requestId: "req_keep", organizationId: "org_1" });

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data).not.toHaveProperty("segment");
      });

      test("is refused without the Contacts entitlement, before any check or write", async () => {
        vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
          resolvedOrganizationId: "org_1",
          isContactsEnabled: false,
        });

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_unlicensed", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toThrow(V3SurveyWritePermissionError);

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });
    });
  });
});
