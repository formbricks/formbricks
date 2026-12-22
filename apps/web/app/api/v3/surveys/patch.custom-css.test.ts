import { currentSurvey, resetPatchMocks, workspaceId } from "./__mocks__/patch-setup";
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
import { cache } from "@/lib/cache";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getCustomCssPlanAllowed } from "@/modules/custom-css/lib/access";
import { processCustomCss } from "@/modules/custom-css/processor";
import { patchV3Survey } from "./patch-entry";
import { V3SurveyReferenceValidationError } from "./reference-validation";

describe("patchV3Survey", () => {
  beforeEach(resetPatchMocks);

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
