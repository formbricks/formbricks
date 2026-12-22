import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  type TSurveyUpdateReturn,
  currentSurvey,
  readBackUpdatedSurvey,
} from "./__mocks__/patch-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import {
  isSurveySchedulingDue,
  normalizeSurveyScheduling,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import { patchV3Survey } from "./patch-entry";
import { areV3SurveyTargetingFiltersEqual, resolveV3ContactsEntitlement } from "./targeting";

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

  // ENG-6934: PATCH, the block routes and the MCP tools all end in patchV3Survey, so the matrix ids
  // written here are written for all of them.
  describe("matrix conditions by id (ENG-6934)", () => {
    const grid = (rows: string[], columns: string[]) => ({
      id: "grid",
      type: "matrix" as const,
      headline: { "en-US": "Rate each service" },
      required: false,
      shuffleOption: "none" as const,
      rows: rows.map((id) => ({ id, label: { "en-US": id } })),
      columns: columns.map((id) => ({ id, label: { "en-US": id } })),
    });
    const blocksWith = (
      matrix: ReturnType<typeof grid>,
      meta: Record<string, string>,
      rightOperand: Record<string, unknown>
    ) => [
      {
        id: "clbk1234567890123456789012",
        name: "Ratings",
        elements: [matrix],
        logic: [
          {
            id: "clrule34567890123456789012",
            conditions: {
              id: "clgrp234567890123456789012",
              connector: "and",
              conditions: [
                {
                  id: "clcond4567890123456789012",
                  leftOperand: { type: "element", value: "grid", meta },
                  operator: "equals",
                  rightOperand: { type: "static", ...rightOperand },
                },
              ],
            },
            actions: [{ id: "clact234567890123456789012", objective: "requireAnswer", target: "why" }],
          },
        ],
      },
      {
        id: "clbk2234567890123456789012",
        name: "Follow-up",
        elements: [{ id: "why", type: "openText", headline: { "en-US": "Why?" }, required: false }],
      },
    ];
    const writtenCondition = () => {
      const data = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data as {
        blocks: { logic?: { conditions: { conditions: unknown[] } }[] }[];
      };
      return data.blocks[0].logic?.[0].conditions.conditions[0];
    };

    test("writes the ids next to positions a caller sent alone", async () => {
      const blocks = blocksWith(grid(["netflix", "disney"], ["poor", "good"]), { row: "1" }, { value: "0" });

      await patchV3Survey(currentSurvey, { blocks }, { requestId: "req_matrix_1", organizationId: "org_1" });

      expect(writtenCondition()).toMatchObject({
        leftOperand: { meta: { row: "1", rowId: "disney" } },
        rightOperand: { value: "0", columnId: "poor" },
      });
    });

    test("accepts the id form and rewrites stale positions from the ids", async () => {
      const blocks = blocksWith(
        grid(["disney", "netflix"], ["good", "poor"]),
        { row: "0", rowId: "netflix" },
        { value: "1", columnId: "good" }
      );

      await patchV3Survey(currentSurvey, { blocks }, { requestId: "req_matrix_2", organizationId: "org_1" });

      expect(writtenCondition()).toMatchObject({
        leftOperand: { meta: { row: "1", rowId: "netflix" } },
        rightOperand: { value: "0", columnId: "good" },
      });
    });

    test("re-syncs the survey's quotas after a row reorder, in the same transaction", async () => {
      const quotaCondition = (row: string) => ({
        id: "qc1",
        leftOperand: { type: "element", value: "grid", meta: { row, rowId: "netflix" } },
        operator: "equals",
        rightOperand: { type: "static", value: "0", columnId: "good" },
      });
      vi.mocked(prisma.surveyQuota.findMany).mockResolvedValueOnce([
        { id: "quota_1", logic: { connector: "and", conditions: [quotaCondition("0")] } },
      ] as never);
      const blocks = blocksWith(
        grid(["disney", "netflix"], ["good", "poor"]),
        { row: "1", rowId: "netflix" },
        { value: "0", columnId: "good" }
      );

      await patchV3Survey(
        currentSurvey,
        { blocks },
        { requestId: "req_matrix_quota", organizationId: "org_1" }
      );

      expect(prisma.surveyQuota.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "quota_1" },
          data: { logic: { connector: "and", conditions: [quotaCondition("1")] } },
        })
      );
    });

    // Only the survey row's own miss says the survey moved on; a quota deleted under the re-sync does not.
    test("reports a quota the re-sync lost as a database error, not a stale survey", async () => {
      vi.mocked(prisma.surveyQuota.findMany).mockResolvedValueOnce([
        {
          id: "quota_1",
          logic: {
            connector: "and",
            conditions: [
              {
                id: "qc1",
                leftOperand: { type: "element", value: "grid", meta: { row: "0", rowId: "netflix" } },
                operator: "equals",
                rightOperand: { type: "static", value: "0", columnId: "good" },
              },
            ],
          },
        },
      ] as never);
      vi.mocked(prisma.surveyQuota.update).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
      const blocks = blocksWith(
        grid(["disney", "netflix"], ["good", "poor"]),
        { row: "1", rowId: "netflix" },
        { value: "0", columnId: "good" }
      );

      await expect(
        patchV3Survey(
          currentSurvey,
          { blocks },
          {
            requestId: "req_matrix_quota_gone",
            organizationId: "org_1",
            precondition: { expectedUpdatedAt: currentSurvey.updatedAt },
          }
        )
      ).rejects.toMatchObject({ name: "DatabaseError" });
      expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    });

    test("leaves the quotas alone where quotas are not licensed", async () => {
      vi.mocked(getIsQuotasEnabled).mockResolvedValue(false);
      const blocks = blocksWith(
        grid(["disney", "netflix"], ["good", "poor"]),
        { row: "1", rowId: "netflix" },
        { value: "0", columnId: "good" }
      );

      await patchV3Survey(
        currentSurvey,
        { blocks },
        { requestId: "req_matrix_unlicensed", organizationId: "org_1" }
      );

      expect(getIsQuotasEnabled).toHaveBeenCalledWith("org_1");
      expect(prisma.surveyQuota.findMany).not.toHaveBeenCalled();
      expect(prisma.surveyQuota.update).not.toHaveBeenCalled();
    });

    test("refuses a column id the matrix doesn't have, with its path, and does not write", async () => {
      const blocks = blocksWith(
        grid(["netflix", "disney"], ["poor", "good"]),
        { row: "0", rowId: "netflix" },
        { value: "1", columnId: "great" }
      );

      await expect(
        patchV3Survey(currentSurvey, { blocks }, { requestId: "req_matrix_3", organizationId: "org_1" })
      ).rejects.toMatchObject({
        invalidParams: [
          expect.objectContaining({
            name: "blocks.0.logic.0.conditions.conditions.0.rightOperand.columnId",
          }),
        ],
      });
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });
});
