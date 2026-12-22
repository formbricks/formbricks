import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  type TSurveyUpdateReturn,
  actionClass,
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
  detachV3SurveyToOwnSegment,
  lockV3SurveyOwnSegmentAttributeKeys,
  moveV3SurveyOwnSegment,
} from "./saved-segment-targeting";
import {
  V3SurveyTargetingChangedError,
  areV3SurveyTargetingFiltersEqual,
  resolveV3ContactsEntitlement,
  setV3SurveySegmentFilters,
} from "./targeting";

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
    const patchOnLeftDirectorySegment = async (segment: Record<string, unknown>) => {
      // The workspace left the segment's directory; the survey keeps that segment, so it reaches nobody.
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_old" } as never);
      vi.mocked(detachV3SurveyToOwnSegment).mockResolvedValue("clsgnewown000000000000001");
      const survey = {
        ...appCurrentSurvey,
        segment: { ...(appCurrentSurvey.segment ?? {}), ...segment },
      } as unknown as TSurvey;
      await patchV3Survey(
        survey,
        { targeting: { filters: attributeFilters } },
        { requestId: "req_app_foreign_segment", organizationId: "org_1" }
      );
      return survey;
    };

    test("writes distribution scalars and the trigger diff", async () => {
      vi.mocked(getActionClasses).mockResolvedValue([actionClass]);

      await patchV3Survey(
        appCurrentSurvey,
        {
          distribution: {
            displayOption: "displayMultiple",
            recontactDays: 14,
            keepEndingCardOpen: true,
            triggers: [{ actionClassId: actionClass.id }],
          },
        },
        { requestId: "req_app_patch_1", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            displayOption: "displayMultiple",
            recontactDays: 14,
            keepEndingCardOpen: true,
            triggers: { create: [{ actionClassId: actionClass.id }] },
          }),
        })
      );
    });

    test("preserves omitted app fields under replacement merge", async () => {
      await patchV3Survey(
        appCurrentSurvey,
        { name: "Renamed" },
        { requestId: "req_app_patch_2", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: "Renamed",
            recontactDays: 7,
            displayOption: "displayOnce",
          }),
        })
      );
    });

    describe("show conditions", () => {
      const finished = {
        id: "cnd1",
        leftOperand: { type: "visit", value: "timeOnSite" },
        operator: "isGreaterThanOrEqual",
        rightOperand: { type: "static", value: 30 },
      };
      const unfinished = {
        id: "cnd2",
        leftOperand: { type: "page", value: "currentUrl" },
        operator: "pathIsAnyOf",
      };
      const surveyWithDraftRow = {
        ...appCurrentSurvey,
        showConditions: { id: "grp1", connector: "and", conditions: [finished, unfinished] },
      } as unknown as TSurvey;

      test("a patch that leaves them alone keeps a draft's unfinished row", async () => {
        // The patch reads the survey without that row; writing its copy back would delete the row.
        await patchV3Survey(
          surveyWithDraftRow,
          { name: "Renamed" },
          { requestId: "req_app_patch_sc1", organizationId: "org_1" }
        );

        const { data } = vi.mocked(prisma.survey.update).mock.calls[0][0];
        expect(data.name).toBe("Renamed");
        expect(data).not.toHaveProperty("showConditions");
      });

      test("a patch that changes them writes them, and null clears them", async () => {
        vi.mocked(getActionClasses).mockResolvedValue([]);
        const onPricing = {
          id: "grp2",
          connector: "and",
          conditions: [
            {
              id: "cnd3",
              leftOperand: { type: "page", value: "currentUrl" },
              operator: "pathIsAnyOf",
              rightOperand: { type: "static", value: ["/pricing"] },
            },
          ],
        };

        await patchV3Survey(
          surveyWithDraftRow,
          { distribution: { triggers: [], showConditions: onPricing } },
          { requestId: "req_app_patch_sc2", organizationId: "org_1" }
        );
        await patchV3Survey(
          surveyWithDraftRow,
          { distribution: { triggers: [], showConditions: null } },
          { requestId: "req_app_patch_sc3", organizationId: "org_1" }
        );

        const writes = vi.mocked(prisma.survey.update).mock.calls;
        expect(writes).toHaveLength(2);
        expect(writes[0][0].data.showConditions).toEqual(onPricing);
        expect(writes[1][0].data.showConditions).toEqual(Prisma.DbNull);
      });

      test("an explicit null clears a draft that holds only an unfinished row", async () => {
        vi.mocked(getActionClasses).mockResolvedValue([]);
        const onlyUnfinished = {
          ...appCurrentSurvey,
          showConditions: { id: "grp1", connector: "and", conditions: [unfinished] },
        } as unknown as TSurvey;

        await patchV3Survey(
          onlyUnfinished,
          { distribution: { triggers: [], showConditions: null } },
          { requestId: "req_app_patch_sc4", organizationId: "org_1" }
        );

        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data.showConditions).toBe(Prisma.DbNull);
      });

      test("taking a draft live with an unfinished row is refused, not published wider", async () => {
        // Dropping the row would turn "AND[time ≥ 30, unfinished]" into just "time ≥ 30".
        vi.mocked(getActionClasses).mockResolvedValue([actionClass]);
        const draftWithTrigger = { ...surveyWithDraftRow, triggers: [{ actionClass }] } as unknown as TSurvey;

        const error = await patchV3Survey(
          draftWithTrigger,
          { status: "inProgress" },
          { requestId: "req_app_patch_sc5", organizationId: "org_1" }
        ).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(V3SurveyReferenceValidationError);
        expect((error as V3SurveyReferenceValidationError).invalidParams[0].name).toBe(
          "distribution.showConditions"
        );
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("taking a draft live with only finished rows writes them", async () => {
        vi.mocked(getActionClasses).mockResolvedValue([actionClass]);
        const finishedDraft = {
          ...appCurrentSurvey,
          triggers: [{ actionClass }],
          showConditions: { id: "grp1", connector: "and", conditions: [finished] },
        } as unknown as TSurvey;

        await patchV3Survey(
          finishedDraft,
          { status: "inProgress" },
          { requestId: "req_app_patch_sc6", organizationId: "org_1" }
        );

        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data.showConditions).toEqual({
          id: "grp1",
          connector: "and",
          conditions: [finished],
        });
      });

      test("sending distribution with the publish replaces the unfinished row instead", async () => {
        vi.mocked(getActionClasses).mockResolvedValue([actionClass]);
        const draftWithTrigger = { ...surveyWithDraftRow, triggers: [{ actionClass }] } as unknown as TSurvey;

        await patchV3Survey(
          draftWithTrigger,
          {
            status: "inProgress",
            distribution: { triggers: [{ actionClassId: actionClass.id }], showConditions: null },
          },
          { requestId: "req_app_patch_sc7", organizationId: "org_1" }
        );

        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data.showConditions).toBe(Prisma.DbNull);
      });
    });

    test("updates segment filters when targeting changes and contacts are enabled", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      // Run the interactive transaction with a DISTINCT tx client so the assertions prove both writes
      // go through it (not the global prisma) — i.e. that the update really is transactional.
      const tx = {
        survey: {
          update: vi.fn(vi.mocked(prisma.survey.update).getMockImplementation()),
          findUniqueOrThrow: vi.fn(vi.mocked(prisma.survey.findUniqueOrThrow).getMockImplementation()),
        },
        segment: { update: vi.fn(), findUnique: vi.fn().mockResolvedValue({ directoryId: "dir_1" }) },
        // ENG-1837: the EmbeddedData reconcile is part of the same transaction, so it has to be
        // reachable on the tx client — and the assertions below prove it used that client.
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
        { targeting: { filters: attributeFilters } },
        { requestId: "req_app_patch_3", organizationId: "org_1" }
      );

      expect(resolveV3ContactsEntitlement).toHaveBeenCalledWith(workspaceId, "org_1");
      // Segment-filter write and survey update must use the SAME tx client (true atomic behavior).
      expect(setV3SurveySegmentFilters).toHaveBeenCalledWith(
        {
          segmentId: "clsg1234567890123456789012",
          ownerSurveyId: appCurrentSurvey.id,
          workspaceId,
          filters: attributeFilters,
          storedFilters: appCurrentSurvey.segment?.filters ?? [],
        },
        tx
      );
      // ENG-7746: the keys the filters name are held in that transaction before the write, so a key delete
      // can't commit between the checks and the write.
      expect(lockV3SurveyOwnSegmentAttributeKeys).toHaveBeenCalledWith(tx, {
        workspaceId,
        directoryId: "dir_1",
        filters: attributeFilters,
        storedFilters: appCurrentSurvey.segment?.filters ?? [],
      });
      expect(vi.mocked(lockV3SurveyOwnSegmentAttributeKeys).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(setV3SurveySegmentFilters).mock.invocationCallOrder[0]
      );
      // ENG-7269: the survey must still be on the segment the targeting was written to.
      expect(tx.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ segmentId: "clsg1234567890123456789012" }),
        })
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
      // The Embedded Data reconcile rides the same transaction — never the global client.
      expect(tx.surveyEmbeddedData.findMany).toHaveBeenCalled();
      expect(prisma.surveyEmbeddedData.findMany).not.toHaveBeenCalled();
    });

    test("filters on its own private segment of the directory its workspace left move that segment into the workspace's directory", async () => {
      const survey = await patchOnLeftDirectorySegment({ isPrivate: true });

      // A second private segment keyed by the survey would collide with this one in the workspace.
      expect(moveV3SurveyOwnSegment).toHaveBeenCalledWith(prisma, {
        surveyId: survey.id,
        segmentId: "clsg1234567890123456789012",
        workspaceId,
        directoryId: "dir_1",
        filters: attributeFilters,
      });
      expect(detachV3SurveyToOwnSegment).not.toHaveBeenCalled();
      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(deletePrivateSegmentIfUnused).not.toHaveBeenCalled();
    });

    test("filters on a shared segment of the directory its workspace left detach it into the workspace's directory", async () => {
      const survey = await patchOnLeftDirectorySegment({ isPrivate: false, surveys: [] });

      // The other directory's segment is never written; the new one is the workspace's directory's.
      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(moveV3SurveyOwnSegment).not.toHaveBeenCalled();
      expect(detachV3SurveyToOwnSegment).toHaveBeenCalledWith(prisma, {
        surveyId: survey.id,
        workspaceId,
        directoryId: "dir_1",
        filters: attributeFilters,
      });
      expect(deletePrivateSegmentIfUnused).not.toHaveBeenCalled();
    });

    test("answers a survey moved to another segment after the targeting write with 409 (ENG-7269)", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      // The survey UPDATE misses its `segmentId` guard: another save moved the survey meanwhile.
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: appCurrentSurvey.updatedAt,
        archivedAt: null,
        segmentId: "clsgshared0000000000000001",
      } as never);

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_moved", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    });
  });
});
