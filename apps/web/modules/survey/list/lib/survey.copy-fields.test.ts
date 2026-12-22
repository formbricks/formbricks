import {
  mockExistingSurveyDetails,
  mockNewSurveyResult,
  mockSourceSurvey,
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
import { TooManyRequestsError } from "@formbricks/types/errors";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { resolveCopiedSurveyCustomCss } from "@/modules/custom-css/lib/service";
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

  describe("custom CSS (ENG-2949)", () => {
    const sourceCss = {
      light: { source: ".a{}", compiled: "@layer fb-survey{.a}" },
      dark: null,
      processorVersion: 1,
    };
    const processedCss = { ...sourceCss, light: { source: ".a{}", compiled: "NEW" }, processorVersion: 2 };

    test("carries the source's CSS as source, processed for the destination organization", async () => {
      mockSourceSurvey({ customCss: sourceCss });
      vi.mocked(resolveCopiedSurveyCustomCss).mockResolvedValueOnce({ customCss: processedCss });

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      // Charged to the user copying it, on the budget every other custom CSS write spends.
      expect(resolveCopiedSurveyCustomCss).toHaveBeenCalledWith({
        source: sourceCss,
        destinationOrganizationId: "org_123",
        principal: userId,
      });
      const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
      expect(data.customCss).toEqual(processedCss);
      expect(result).not.toHaveProperty("customCssNotice");
      // The source survey is only ever read: the client mock here has no survey write but `create`.
      expect(prisma.survey.create).toHaveBeenCalledTimes(1);
    });

    test("a destination without the plan still gets the copy — without the CSS, and with a notice", async () => {
      mockSourceSurvey({ customCss: sourceCss });
      vi.mocked(resolveCopiedSurveyCustomCss).mockResolvedValueOnce({
        customCss: null,
        notice: "plan_required",
      });

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      expect(prisma.survey.create).toHaveBeenCalled();
      expect(vi.mocked(prisma.survey.create).mock.calls[0][0].data).not.toHaveProperty("customCss");
      expect(result).toMatchObject({ id: "new_cuid2_id", customCssNotice: "plan_required" });
    });

    test("a spent custom CSS budget refuses the copy before anything is written", async () => {
      mockSourceSurvey({ customCss: sourceCss });
      vi.mocked(resolveCopiedSurveyCustomCss).mockRejectedValueOnce(new TooManyRequestsError("Slow down"));

      await expect(
        copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
      ).rejects.toBeInstanceOf(TooManyRequestsError);
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("a duplicate in the same workspace follows the same policy", async () => {
      vi.mocked(getWorkspaceWithLanguages).mockReset();
      vi.mocked(getWorkspaceWithLanguages).mockResolvedValue(mockSourceWorkspace);
      mockSourceSurvey({ customCss: sourceCss });
      vi.mocked(resolveCopiedSurveyCustomCss).mockResolvedValueOnce({
        customCss: null,
        notice: "plan_required",
      });

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

      expect(result).toMatchObject({ customCssNotice: "plan_required" });
    });
  });

  test("accounts for every Survey column, so a new one cannot be dropped silently", async () => {
    // The copy is built by spreading whatever `getExistingSurvey` selects, so a column that is
    // neither selected nor listed below is reset to its database default without anyone noticing.
    // That is the ENG-2144 bug, and #6802 before it. Adding a Survey column fails this test until
    // you decide which side it belongs on.
    const RESET_ON_COPY = new Set([
      "variables",
      "hiddenFields",
      "ownershipInitialized",
      // Identity and ownership: the copy is a new row in a workspace the caller chose.
      "id",
      "createdAt",
      "updatedAt",
      "workspaceId",
      "createdBy",
      // Not reset: the copy reconnects or recreates the segment through the `segment` relation.
      "segmentId",
      // Lifecycle: every copy starts as an unpublished, unarchived draft with its own link.
      "status",
      "archivedAt",
      "purgingAt",
      "slug",
      "publishOn",
      "closeOn",
      // Visibility (ENG-3282): the copy gets its own creation facts — owned by the actor, restricted or
      // workspace-visible by who made it — never the source survey's owner, state or history.
      "visibility",
      "ownerId",
      "visibilityVersion",
      "visibilityProjectedVersion",
      "visibilityPending",
      "visibilityChangedAt",
      "visibilityChangedById",
      // Not reset: the copy connects a kit it can use through the `brandKit` relation (ENG-7664).
      "brandKitId",
    ]);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    const { select } = vi.mocked(prisma.survey.findUnique).mock.calls[0][0];
    const unaccounted = Object.keys(Prisma.SurveyScalarFieldEnum).filter(
      (column) => !(column in (select ?? {})) && !RESET_ON_COPY.has(column)
    );

    expect(unaccounted).toEqual([]);
  });

  test("defines the copied survey's embedded data in the TARGET workspace, not the source", async () => {
    // The function's `workspaceId` argument is the source. Reading it instead of the created
    // survey's own workspace would define the fields in the wrong tenant — which the composite
    // foreign keys then reject, leaving the copy with no fields at all.
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    const workspaces = vi
      .mocked(prisma.embeddedData.create)
      .mock.calls.map(([args]) => (args as { data: { workspaceId: string } }).data.workspaceId);

    expect(workspaces).toHaveLength(2);
    expect(new Set(workspaces)).toEqual(new Set([targetWorkspaceId]));
  });

  test("re-creates the copied survey's variables and hidden fields under their original keys", async () => {
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    const links = vi
      .mocked(prisma.surveyEmbeddedData.create)
      .mock.calls.map(([args]) => (args as { data: { storageKey: string; order: number } }).data);

    // A variable keeps its cuid and a hidden field its name, so the copy's recall tokens — cloned
    // verbatim from the source — still resolve. The positions come across too, so the copy exports
    // its columns in the same order as the survey it was made from.
    expect(links.map(({ storageKey, order }) => [storageKey, order])).toEqual([
      ["var_cuid", 0],
      ["plan", 1],
    ]);
  });

  test("never writes the dropped legacy columns, and returns the legacy keys derived from the plan", async () => {
    // ENG-2404: `Survey` has no `variables` / `hiddenFields` column. The result still carries both
    // (it is the audit log's `newObject`), derived from the plan the rows were written from.
    const newSurvey = await copySurveyToOtherWorkspace(
      sourceWorkspaceId,
      surveyId,
      targetWorkspaceId,
      userId
    );

    const [[createArgs]] = vi.mocked(prisma.survey.create).mock.calls;
    expect(createArgs.data).not.toHaveProperty("variables");
    expect(createArgs.data).not.toHaveProperty("hiddenFields");
    expect(createArgs.select).not.toHaveProperty("variables");
    expect(newSurvey.variables).toEqual([{ id: "var_cuid", name: "score", type: "number", value: 0 }]);
    expect(newSurvey.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
  });

  test("a source with no rows copies no fields — zero rows is zero fields", async () => {
    // The zero-row fallback to the legacy columns went with the columns (ENG-2404): the migration
    // that dropped them gave every survey still without links its rows first.
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({
      ...mockExistingSurveyDetails,
      embeddedDataLinks: [],
    } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.surveyEmbeddedData.create).not.toHaveBeenCalled();
    expect(prisma.embeddedData.create).not.toHaveBeenCalled();
  });

  describe("a shared field, on copy (ENG-3228)", () => {
    // A shared field is a link to a workspace-owned definition, so what a copy does with it depends
    // on where the copy lands. Definitions never cross a workspace boundary.
    const sharedSourceRow = {
      id: "ed_shared_source",
      key: "plan_tier",
      name: "Plan tier",
      source: "ingested" as const,
      dataType: "string" as const,
      defaultValue: "free",
      locked: true,
    };

    const surveyWithSharedField = {
      ...mockExistingSurveyDetails,
      embeddedDataLinks: [{ storageKey: "plan_tier", embeddedData: sharedSourceRow }],
    };

    const createdLinks = () =>
      vi
        .mocked(prisma.surveyEmbeddedData.create)
        .mock.calls.map(([args]) => (args as { data: { embeddedDataId: string } }).data);

    beforeEach(() => {
      vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithSharedField);
    });

    test("re-links the same library row when the copy stays in the workspace", async () => {
      vi.mocked(getWorkspaceWithLanguages).mockReset();
      vi.mocked(getWorkspaceWithLanguages).mockResolvedValue(mockSourceWorkspace);
      // The reconcile re-reads every shared row it is asked to link before it writes anything, so
      // the row has to exist even on the path where the copy never looked a library up.
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([sharedSourceRow] as never);

      await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

      // The library row is right there, so the two surveys go on sharing one definition.
      expect(prisma.embeddedData.create).not.toHaveBeenCalled();
      expect(createdLinks()).toEqual([expect.objectContaining({ embeddedDataId: "ed_shared_source" })]);
    });

    test("links the target workspace's own row when its library has the same field", async () => {
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([
        { ...sharedSourceRow, id: "ed_shared_target" },
      ] as never);

      await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      expect(prisma.embeddedData.create).not.toHaveBeenCalled();
      expect(createdLinks()).toEqual([expect.objectContaining({ embeddedDataId: "ed_shared_target" })]);
    });

    test("localizes the field when the target's library answers the key with a different field", async () => {
      // Same key, different source: a `plan_tier` that is ingested text here and computed there is a
      // different field wearing the same name, so linking it would change what the copy resolves.
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([
        { ...sharedSourceRow, id: "ed_other", source: "computed" },
      ] as never);

      await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      // Localized rather than dropped, and named after the library KEY: a local field's name is the
      // legacy hidden field id the copy's columns carry, and `Plan tier` is not a legal one.
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            key: null,
            name: "plan_tier",
            source: "ingested",
            dataType: "string",
            defaultValue: "free",
            locked: true,
            workspaceId: targetWorkspaceId,
          }),
        })
      );
    });

    test("localizes the field when the target's library has nothing under the key", async () => {
      await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      expect(prisma.embeddedData.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { workspaceId: targetWorkspaceId, surveyId: null, key: { in: ["plan_tier"] } },
        })
      );
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ key: null, name: "plan_tier" }) })
      );
    });
  });

  test("should copy survey to the same workspace successfully", async () => {
    vi.mocked(getWorkspaceWithLanguages).mockReset();
    vi.mocked(getWorkspaceWithLanguages).mockResolvedValue(mockSourceWorkspace);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    expect(getWorkspaceWithLanguages).toHaveBeenCalledTimes(1);
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          workspace: { connect: { id: sourceWorkspaceId } },
          triggers: {
            create: [
              { actionClass: { connect: { id: "ac1" } } },
              { actionClass: { connect: { id: "ac2" } } },
            ],
          },
        }),
      })
    );
  });
});
