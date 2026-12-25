import {
  UNENFORCED_CONTEXT,
  makePrismaKnownError,
  mockExistingSurveyDetails,
  mockSourceSurvey,
  mockSourceWorkspace,
  resetMocks,
  resetSurveyMocks,
  sourceWorkspaceId,
  surveyId,
  targetWorkspaceId,
  userId,
  workspaceId,
} from "./__mocks__/survey-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { AuthorizationError, DatabaseError, OperationNotAllowedError } from "@formbricks/types/errors";
import { can } from "@/lib/authorization";
import { checkForInvalidMediaInBlocks } from "@/lib/survey/utils";
import { validateInputs } from "@/lib/utils/validate";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { lockBrandKitForUse } from "@/modules/brand-kits/lib/kit-use";
import { getWorkspaceWithLanguages } from "@/modules/survey/list/lib/workspace";
// Import the module to be tested
import { copySurveyToOtherWorkspace, getSurveyCount } from "./survey";

describe("getSurveyCount", () => {
  beforeEach(() => {
    resetMocks();
  });

  test("should return survey count successfully", async () => {
    vi.mocked(prisma.survey.count).mockResolvedValue(5);
    const count = await getSurveyCount(workspaceId, undefined, UNENFORCED_CONTEXT);
    expect(count).toBe(5);
    expect(prisma.survey.count).toHaveBeenCalledWith({
      where: { workspaceId, AND: [] },
    });
    expect(validateInputs).toHaveBeenCalledWith([workspaceId, expect.any(Object)]);
  });

  test("should throw DatabaseError on Prisma error", async () => {
    const prismaError = makePrismaKnownError();
    vi.mocked(prisma.survey.count).mockRejectedValue(prismaError);
    await expect(getSurveyCount(workspaceId, undefined, UNENFORCED_CONTEXT)).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalledWith(
      { err: { errName: prismaError.name, errStack: expect.any(String) } },
      "Error getting survey count"
    );
  });

  test("should rethrow unknown error", async () => {
    const unknownError = new Error("Unknown error");
    vi.mocked(prisma.survey.count).mockRejectedValue(unknownError);
    await expect(getSurveyCount(workspaceId, undefined, UNENFORCED_CONTEXT)).rejects.toThrow(unknownError);
  });
});

describe("copySurveyToOtherWorkspace", () => {
  beforeEach(resetSurveyMocks);

  test("should copy survey to a different workspace successfully", async () => {
    const newSurvey = await copySurveyToOtherWorkspace(
      sourceWorkspaceId,
      surveyId,
      targetWorkspaceId,
      userId
    );

    expect(newSurvey).toBeDefined();
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          id: "new_cuid2_id",
          name: `${mockExistingSurveyDetails.name} (copy)`,
          workspace: { connect: { id: targetWorkspaceId } },
          creator: { connect: { id: userId } },
          status: "draft",
          triggers: {
            create: [
              expect.objectContaining({
                actionClass: {
                  connectOrCreate: {
                    where: {
                      key_workspaceId: { key: "code_action_key", workspaceId: targetWorkspaceId },
                    },
                    create: expect.objectContaining({ name: "Code Action", key: "code_action_key" }),
                  },
                },
              }),
              expect.objectContaining({
                actionClass: {
                  connectOrCreate: {
                    where: {
                      name_workspaceId: { name: "No-Code Action", workspaceId: targetWorkspaceId },
                    },
                    create: expect.objectContaining({
                      name: "No-Code Action",
                      noCodeConfig: { type: "url" },
                    }),
                  },
                },
              }),
            ],
          },
        }),
      })
    );
    expect(checkForInvalidMediaInBlocks).toHaveBeenCalledWith([
      expect.objectContaining({ id: "block1", name: "Block 1" }),
    ]);
  });

  test("keeps every code of the source and codes what an older survey never had (ENG-6782)", async () => {
    mockSourceSurvey({
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "a",
              type: "multipleChoiceSingle",
              code: "age",
              headline: { default: "Age?" },
              choices: [
                { id: "c1", code: "7", label: { default: "Young" } },
                { id: "c2", label: { default: "Old" } },
              ],
            },
            { id: "b", type: "openText", headline: { default: "Why?" } },
          ],
        },
      ],
    });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0] as unknown as {
      data: { blocks: { elements: { code: string; choices?: { code: string }[] }[] }[] };
    };
    const [first, second] = data.blocks[0].elements;
    expect(first.code).toBe("age");
    expect(first.choices?.map((choice) => choice.code)).toEqual(["7", "8"]);
    expect(second.code).toBe("q1");
  });

  test("leaves the source's earlier texts behind, as the copy has no answers yet (ADR 0069)", async () => {
    mockSourceSurvey({
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "a",
              type: "multipleChoiceSingle",
              code: "fruit",
              headline: { default: "Fruit?" },
              choices: [
                { id: "c1", code: "1", label: { default: "Apple" }, earlierLabels: { default: ["Pear"] } },
              ],
            },
          ],
        },
      ],
    });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0] as unknown as {
      data: { blocks: { elements: { choices: Record<string, unknown>[] }[] }[] };
    };
    expect(data.blocks[0].elements[0].choices[0]).toEqual({
      id: "c1",
      code: "1",
      label: { default: "Apple" },
    });
  });

  test("carries the source survey's behaviour and security settings onto the copy", async () => {
    const configuredSettings = {
      pin: "1234",
      autoComplete: 50,
      autoClose: 30,
      keepEndingCardOpen: true,
      delay: 5,
      redirectUrl: "https://example.com/thanks",
      displayPercentage: 25,
      showLanguageSwitch: true,
      autoSelectLanguage: true,
      recaptcha: { enabled: true, threshold: 0.5 },
      isVerifyEmailEnabled: true,
      isAnonymizeResponsesEnabled: true,
      isCaptureIpEnabled: true,
      isBackButtonHidden: true,
      isAutoProgressingEnabled: true,
      metadata: { title: { default: "Shared title" } },
      customHeadScripts: "<script>analytics()</script>",
      customHeadScriptsMode: "replace",
      inlineTriggers: { codeConfig: { identifier: "inline" } },
    };
    mockSourceSurvey(configuredSettings);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining(configuredSettings) })
    );
  });

  test("carries the show conditions onto the copy, as their own object", async () => {
    const showConditions = {
      id: "grp1",
      connector: "and",
      conditions: [
        {
          id: "cnd1",
          leftOperand: { type: "page", value: "currentUrl" },
          operator: "pathIsAnyOf",
          rightOperand: { type: "static", value: ["/pricing"] },
        },
      ],
    };
    mockSourceSurvey({ showConditions });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
    expect(data.showConditions).toEqual(showConditions);
    expect(data.showConditions).not.toBe(showConditions);
  });

  test.each([
    ["on", { enabled: true, duration: "24h" }, { enabled: true, duration: "24h" }],
    ["empty, which means off", null, Prisma.DbNull],
  ])("a copied app survey keeps Finish later: %s (ENG-8573)", async (_case, finishLater, copied) => {
    mockSourceSurvey({ type: "app", finishLater });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(vi.mocked(prisma.survey.create).mock.calls[0][0].data.finishLater).toEqual(copied);
  });

  test("does not carry the scheduling dates onto the copy", async () => {
    // The scheduler closes an `inProgress` survey whose `closeOn` has passed, so a copy that
    // inherited a past date would complete itself on the first tick after the user publishes it.
    mockSourceSurvey({ publishOn: new Date("2020-01-01"), closeOn: new Date("2020-02-01") });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
    expect(data).not.toHaveProperty("publishOn");
    expect(data).not.toHaveProperty("closeOn");
  });

  test("keeps head scripts on a copy to another workspace, but adds them to the target's own", async () => {
    // "replace" would switch off the target workspace's head scripts on the copy. A same-workspace
    // duplicate keeps "replace"; the settings test above covers that.
    mockSourceSurvey({ customHeadScripts: "<script>analytics()</script>", customHeadScriptsMode: "replace" });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          customHeadScripts: "<script>analytics()</script>",
          customHeadScriptsMode: "add",
        }),
      })
    );
  });

  test("refuses to carry head scripts into a workspace the user cannot manage", async () => {
    mockSourceSurvey({ customHeadScripts: "<script>analytics()</script>", customHeadScriptsMode: "add" });
    vi.mocked(can).mockResolvedValue(false);

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(OperationNotAllowedError);

    expect(can).toHaveBeenCalledWith({ type: "user", id: userId }, "workspace.manage", {
      type: "workspace",
      id: targetWorkspaceId,
    });
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("duplicates a survey with head scripts in its own workspace without Manage access", async () => {
    // The scripts were already approved for this workspace, so a Read & write member can duplicate.
    vi.mocked(getWorkspaceWithLanguages).mockReset();
    vi.mocked(getWorkspaceWithLanguages).mockResolvedValue(mockSourceWorkspace);
    mockSourceSurvey({ customHeadScripts: "<script>analytics()</script>", customHeadScriptsMode: "add" });
    vi.mocked(can).mockResolvedValue(false);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    expect(can).not.toHaveBeenCalled();
    expect(prisma.survey.create).toHaveBeenCalled();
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
      // The trigger starts a new history from the copied questions alone.
      "highestQuestionNumber",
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

  describe("brand kit (ENG-7664)", () => {
    test("keeps the source's kit when it is available in the target workspace", async () => {
      mockSourceSurvey({ brandKit: { id: "kit_aeg", name: "AEG" } });

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      expect(assertCanUseBrandKit).toHaveBeenCalledWith({
        actor: { type: "user", id: userId },
        brandKitId: "kit_aeg",
        workspaceId: targetWorkspaceId,
      });
      const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
      expect(data.brandKit).toEqual({ connect: { id: "kit_aeg" } });
      expect(result).not.toHaveProperty("brandKitNotice");
    });

    test("gives the copy the target's Workspace default kit, and says so, when the kit is not available there", async () => {
      mockSourceSurvey({
        brandKit: { id: "kit_aeg", name: "AEG" },
        styling: { brandColor: { light: "#f00" } },
      });
      vi.mocked(assertCanUseBrandKit).mockRejectedValueOnce(
        new AuthorizationError("Brand kit is not available in this workspace")
      );

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
      expect(data.brandKit).toEqual({ connect: { id: "kit_electrolux" } });
      // Survey-level styling is copied as-is, whichever kit the copy gets.
      expect(data.styling).toEqual({ brandColor: { light: "#f00" } });
      expect(result).toMatchObject({
        brandKitNotice: { kitName: "AEG", workspaceName: "Sweden", fallbackKitName: "Electrolux" },
      });
    });

    test("re-checks the kit it connects inside the copy's transaction, and a refusal there fails the copy", async () => {
      mockSourceSurvey({ brandKit: { id: "kit_aeg", name: "AEG" } });
      vi.mocked(lockBrandKitForUse).mockRejectedValueOnce(
        new BrandKitNotUsableError("not_available", "kit_aeg")
      );

      await expect(
        copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
      ).rejects.toBeInstanceOf(BrandKitNotUsableError);
      expect(lockBrandKitForUse).toHaveBeenCalledWith(expect.anything(), {
        brandKitId: "kit_aeg",
        workspaceId: targetWorkspaceId,
      });
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("a failed availability check other than a refusal fails the copy", async () => {
      mockSourceSurvey({ brandKit: { id: "kit_aeg", name: "AEG" } });
      vi.mocked(assertCanUseBrandKit).mockRejectedValueOnce(new Error("SpiceDB unreachable"));

      await expect(
        copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
      ).rejects.toThrow("SpiceDB unreachable");
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });
  });
});
