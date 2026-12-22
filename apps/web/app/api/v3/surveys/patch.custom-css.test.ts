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
import type { TCustomCssInput } from "@formbricks/types/custom-css";
import { TooManyRequestsError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  type TV3SurveyWriteReport,
  V3CustomCssInvalidError,
  V3CustomCssPlanRequiredError,
} from "@/app/api/v3/lib/custom-css";
import { getActionClasses } from "@/lib/actionClass/service";
import { cache } from "@/lib/cache";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getCustomCssPlanAllowed } from "@/modules/custom-css/lib/access";
import { processCustomCss } from "@/modules/custom-css/processor";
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

  describe("custom CSS (ENG-3641)", () => {
    const storedCss = {
      light: { source: "a{}", compiled: "@layer fb-survey{a}" },
      dark: { source: "b{}", compiled: "@layer fb-survey-dark{b}" },
      processorVersion: 3,
    };
    const surveyWithCss = { ...currentSurvey, customCss: storedCss } as unknown as TSurvey;
    const lastUpdateData = () => vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data ?? {};

    beforeEach(() => {
      vi.mocked(cache.del).mockResolvedValue({ ok: true, data: undefined });
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(true);
      vi.mocked(processCustomCss).mockImplementation((({ input }: { input: TCustomCssInput }) => ({
        ok: true,
        compiled: {
          light: input.light ? `C(${input.light})` : null,
          dark: input.dark ? `CD(${input.dark})` : null,
        },
        warnings: [],
        processorVersion: 3,
      })) as never);
    });

    test("an unrelated patch on a downgraded organization keeps the CSS without a plan check or a write", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);
      const report: TV3SurveyWriteReport = {};

      await patchV3Survey(
        surveyWithCss,
        { name: "Renamed" },
        { requestId: "req", organizationId: "org_1", report }
      );

      expect(getCustomCssPlanAllowed).not.toHaveBeenCalled();
      expect(processCustomCss).not.toHaveBeenCalled();
      expect(lastUpdateData()).not.toHaveProperty("customCss");
      expect(cache.del).not.toHaveBeenCalled();
      expect(report.customCssWarnings).toBeUndefined();
    });

    test("echoing the GET source back is unchanged, whitespace-only fields included", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

      await patchV3Survey(
        surveyWithCss,
        { name: "Renamed", customCss: { light: "a{}", dark: "b{}" } },
        { requestId: "req", organizationId: "org_1" }
      );

      expect(getCustomCssPlanAllowed).not.toHaveBeenCalled();
      expect(lastUpdateData()).not.toHaveProperty("customCss");
    });

    test("an addition without the plan is refused and nothing is written", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

      const update = patchV3Survey(
        currentSurvey,
        { customCss: { light: "a{}", dark: null } },
        { requestId: "req", organizationId: "org_1" }
      );
      await expect(update).rejects.toBeInstanceOf(V3CustomCssPlanRequiredError);
      await expect(update).rejects.toThrow("Adding or editing custom CSS requires Formbricks Pro.");
      expect(processCustomCss).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("an edit is processed, stored with its trusted output, reported and invalidates the workspace state", async () => {
      const report: TV3SurveyWriteReport = {};

      await patchV3Survey(
        surveyWithCss,
        { customCss: { light: "a{color:red}", dark: "b{}" } },
        { requestId: "req", organizationId: "org_1", report }
      );

      expect(processCustomCss).toHaveBeenCalledWith({
        scope: "survey",
        input: { light: "a{color:red}", dark: "b{}" },
      });
      expect(lastUpdateData()).toMatchObject({
        customCss: {
          light: { source: "a{color:red}", compiled: "C(a{color:red})" },
          dark: { source: "b{}", compiled: "CD(b{})" },
          processorVersion: 3,
        },
      });
      expect(report.customCssWarnings).toEqual([]);
      expect(cache.del).toHaveBeenCalledWith([
        `fb:env:${workspaceId}:state`,
        `fb:env:${workspaceId}:targeting`,
      ]);
    });

    test("clearing is allowed without the plan", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

      await patchV3Survey(surveyWithCss, { customCss: null }, { requestId: "req", organizationId: "org_1" });

      expect(lastUpdateData().customCss).toBe(Prisma.DbNull);
      expect(processCustomCss).not.toHaveBeenCalled();
    });

    test("removing one field is a removal too, keeping the other's output", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

      await patchV3Survey(
        surveyWithCss,
        { customCss: { light: null, dark: "b{}" } },
        { requestId: "req", organizationId: "org_1" }
      );

      expect(lastUpdateData().customCss).toEqual({ light: null, dark: storedCss.dark, processorVersion: 3 });
    });

    test("malformed CSS is rejected and the stored CSS is untouched", async () => {
      vi.mocked(processCustomCss).mockReturnValue({
        ok: false,
        errors: [
          {
            code: "syntax_error",
            scope: "survey",
            appearance: "light",
            line: 1,
            column: 3,
            reason: "Unexpected",
          },
        ],
      });

      await expect(
        patchV3Survey(
          surveyWithCss,
          { customCss: { light: "a{", dark: null } },
          { requestId: "req", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3CustomCssInvalidError);
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("an edit spends one unit of the caller's custom CSS budget; a spent budget writes nothing", async () => {
      const edit = { customCss: { light: "a{color:red}", dark: "b{}" } };
      const patch = () =>
        patchV3Survey(surveyWithCss, edit, {
          requestId: "req",
          organizationId: "org_1",
          report: {},
          customCssPrincipal: "user_1",
        });

      await patch();
      expect(applyRateLimit).toHaveBeenCalledTimes(1);
      expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_1");

      vi.mocked(prisma.survey.update).mockClear();
      vi.mocked(processCustomCss).mockClear();
      vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));
      await expect(patch()).rejects.toBeInstanceOf(TooManyRequestsError);
      expect(processCustomCss).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("unchanged CSS and removals spend nothing from the custom CSS budget", async () => {
      const patch = (input: unknown) =>
        patchV3Survey(surveyWithCss, input, {
          requestId: "req",
          organizationId: "org_1",
          report: {},
          customCssPrincipal: "user_1",
        });

      await patch({ name: "Renamed" });
      await patch({ customCss: { light: "a{}", dark: "b{}" } });
      await patch({ customCss: { light: null, dark: "b{}" } });
      await patch({ customCss: null });

      expect(applyRateLimit).not.toHaveBeenCalled();
    });

    test("caller-supplied compiled output is rejected by the strict patch schema", async () => {
      await expect(
        patchV3Survey(
          surveyWithCss,
          { customCss: { light: "a{}", dark: null, compiled: "#fbjs{position:fixed}" } },
          { requestId: "req", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });
});
