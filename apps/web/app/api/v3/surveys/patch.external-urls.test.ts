import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  type TSurveyUpdateReturn,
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
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import {
  isSurveySchedulingDue,
  normalizeSurveyScheduling,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import { executeV3SurveyPatch } from "./patch";
import { patchV3Survey } from "./patch-entry";
import { V3SurveyReferenceValidationError } from "./reference-validation";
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

  test("writes the rules before the first question, and none as a database null (ENG-6932)", async () => {
    const rule = {
      id: "clrule12345678901234567890",
      conditions: { id: "clgrp123456789012345678901", connector: "and" as const, conditions: [] },
      actions: [{ id: "clact123456789012345678901", objective: "jumpToBlock" as const, target: "block-1" }],
    };
    const documentWith = (startLogic: (typeof rule)[]) =>
      ({
        name: currentSurvey.name,
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        showLanguageSwitch: null,
        autoSelectLanguage: null,
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic,
      }) as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"];

    for (const startLogic of [[rule], []]) {
      await executeV3SurveyPatch({
        currentSurvey: currentSurvey,
        document: documentWith(startLogic),
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      });
    }

    const writes = vi.mocked(prisma.survey.update).mock.calls;
    expect(writes).toHaveLength(2);
    expect(writes[0][0].data.startLogic).toEqual([rule]);
    expect(writes[1][0].data.startLogic).toEqual(Prisma.DbNull);
  });

  test("rejects setting a non-draft status on an app survey with no triggers", async () => {
    await expect(
      executeV3SurveyPatch({
        currentSurvey: { ...currentSurvey, type: "app", triggers: [] },
        document: {
          name: currentSurvey.name,
          status: "inProgress",
          metadata: currentSurvey.metadata,
          defaultLanguage: "en-US",
          languages: [{ code: "en-US", enabled: true }],
          welcomeCard: currentSurvey.welcomeCard,
          blocks: currentSurvey.blocks,
          endings: currentSurvey.endings,
          hiddenFields: currentSurvey.hiddenFields,
          variables: currentSurvey.variables,
          startLogic: [],
        } as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"],
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      })
    ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("publishes an app survey with no triggers while a creative opens it (ENG-3994)", async () => {
    vi.mocked(prisma.creative.findFirst).mockResolvedValueOnce({ id: "creative-1" } as never);
    vi.mocked(prisma.survey.update).mockResolvedValue({
      ...currentSurvey,
      type: "app",
      triggers: [],
    } as never);

    await executeV3SurveyPatch({
      currentSurvey: { ...currentSurvey, type: "app", triggers: [] },
      document: {
        name: currentSurvey.name,
        status: "inProgress",
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic: [],
      } as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"],
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
      requestId: "req_1",
    });

    expect(prisma.creative.findFirst).toHaveBeenCalledWith({
      where: { surveyId: currentSurvey.id, workspaceId: currentSurvey.workspaceId, archivedAt: null },
      select: { id: true },
    });
    expect(prisma.survey.update).toHaveBeenCalled();
  });

  /**
   * ENG-1839. `PATCH /api/v3/surveys/*` and the MCP write path reach the survey through here, so the
   * guard has to sit at this boundary too — before the transaction, so a refusal is a validation
   * response rather than a rollback.
   */
  describe("reserved names for newly declared fields", () => {
    const documentFor = (overrides: Record<string, unknown>) =>
      ({
        name: currentSurvey.name,
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic: [],
        ...overrides,
      }) as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"];

    test("rejects a patch that ADDS a hidden field named after a reserved field, and does not write", async () => {
      await expect(
        executeV3SurveyPatch({
          currentSurvey: currentSurvey,
          document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["country"] } }),
          languageRequests: [{ code: "en-US", default: true, enabled: true }],
          requestId: "req_1",
        })
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
      // Runs before `ensureV3WorkspaceLanguages`: a rejected patch must not create a workspace language.
      expect(prisma.language.upsert).not.toHaveBeenCalled();
    });

    test("reports the refused name as a forbidden_identifier invalid param", async () => {
      const error = await executeV3SurveyPatch({
        currentSurvey: currentSurvey,
        document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["country"] } }),
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(V3SurveyReferenceValidationError);
      expect((error as V3SurveyReferenceValidationError).invalidParams).toEqual([
        expect.objectContaining({ name: "country", code: "forbidden_identifier", identifier: "country" }),
      ]);
    });

    test("rejects a variable named after a reserved field", async () => {
      await expect(
        executeV3SurveyPatch({
          currentSurvey: currentSurvey,
          document: documentFor({
            variables: [{ id: "clvar123456789012345678901", name: "browser", type: "text", value: "" }],
          }),
          languageRequests: [{ code: "en-US", default: true, enabled: true }],
          requestId: "req_1",
        })
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("GRANDFATHER: a patch on a survey that ALREADY declares `country` succeeds and keeps the field", async () => {
      const grandfathered = {
        ...currentSurvey,
        hiddenFields: { enabled: true, fieldIds: ["country"] },
      } as TSurvey;

      await executeV3SurveyPatch({
        currentSurvey: grandfathered,
        document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["country"] } }),
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      });

      // Nothing is renamed or dropped: the field is written back exactly as it was, as a row.
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ storageKey: "country" }) })
      );
    });

    test("GRANDFATHER: a grandfathered survey may still not ADD a second reserved name", async () => {
      await expect(
        executeV3SurveyPatch({
          currentSurvey: {
            ...currentSurvey,
            hiddenFields: { enabled: true, fieldIds: ["country"] },
          },
          document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["country", "url"] } }),
          languageRequests: [{ code: "en-US", default: true, enabled: true }],
          requestId: "req_1",
        })
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("accepts adding an ordinary new hidden field name", async () => {
      await executeV3SurveyPatch({
        currentSurvey: currentSurvey,
        document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["team_size"] } }),
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      });

      expect(prisma.survey.update).toHaveBeenCalled();
    });
  });

  test("reconciles due survey schedules without refetching when no schedule transition persisted", async () => {
    vi.mocked(isSurveySchedulingDue).mockReturnValue(true);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 0,
      publishedCount: 0,
      surveyUpdated: false,
    });

    const result = await patchV3Survey(
      currentSurvey,
      { name: "Updated Feedback" },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(reconcileDueSurveySchedules).toHaveBeenCalledWith({
      logContext: {
        source: "v3-survey-patch",
        surveyId: currentSurvey.id,
        workspaceId,
      },
      surveyId: currentSurvey.id,
    });
    expect(prisma.survey.findUnique).not.toHaveBeenCalled();
    expect(result.name).toBe("Updated Feedback");
  });

  test("returns the refetched survey when schedule reconciliation persists a transition", async () => {
    vi.mocked(isSurveySchedulingDue).mockReturnValue(true);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 0,
      publishedCount: 1,
      surveyUpdated: true,
    });
    vi.mocked(prisma.survey.findUnique).mockResolvedValueOnce({
      ...currentSurvey,
      name: "Published Feedback",
      status: "inProgress",
    } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);

    const result = await patchV3Survey(
      currentSurvey,
      { name: "Updated Feedback" },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(prisma.survey.findUnique).toHaveBeenCalledWith({
      where: { id: currentSurvey.id },
      select: { id: true, customCss: true },
    });
    expect(result.name).toBe("Published Feedback");
    expect(result.status).toBe("inProgress");
  });
});
