import { currentSurvey, resetPatchMocks } from "./__mocks__/patch-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { patchV3Survey } from "./patch-entry";

describe("patchV3Survey", () => {
  beforeEach(resetPatchMocks);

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
