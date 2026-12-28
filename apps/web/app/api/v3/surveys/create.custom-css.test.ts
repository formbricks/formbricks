import {
  type TLanguageUpsertArgs,
  WORKSPACE_FACTS,
  createBody,
  createdSurvey,
  rawCreateBody,
  workspaceId,
} from "./__mocks__/create-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TooManyRequestsError } from "@formbricks/types/errors";
import {
  type TV3SurveyWriteReport,
  V3CustomCssInvalidError,
  V3CustomCssPlanRequiredError,
} from "@/app/api/v3/lib/custom-css";
import { getActionClasses } from "@/lib/actionClass/service";
import { createSurvey } from "@/lib/survey/service";
import { resolveSurveyCreationFacts } from "@/lib/survey/visibility/creation";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getCustomCssPlanAllowed } from "@/modules/custom-css/lib/access";
import { processCustomCss } from "@/modules/custom-css/processor";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { createV3Survey } from "./create";
import { ZV3CreateSurveyBody } from "./schemas";

describe("createV3Survey custom CSS (ENG-3641)", () => {
  const warning = {
    code: "import_removed" as const,
    scope: "survey" as const,
    appearance: "light" as const,
    line: 1,
    column: 1,
    reason: "@import is not supported",
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.language.upsert).mockImplementation(((args: TLanguageUpsertArgs) =>
      Promise.resolve({
        id: `cllang${String(args.where.workspaceId_code?.code).toLowerCase().replaceAll("-", "")}`,
        code: args.where.workspaceId_code?.code,
        alias: null,
        workspaceId,
        createdAt: new Date("2026-04-21T10:00:00.000Z"),
        updatedAt: new Date("2026-04-21T10:00:00.000Z"),
      })) as unknown as typeof prisma.language.upsert);
    vi.mocked(createSurvey).mockResolvedValue(createdSurvey);
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
    vi.mocked(getActionClasses).mockResolvedValue([]);
    vi.mocked(resolveSurveyCreationFacts).mockResolvedValue(WORKSPACE_FACTS);
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(true);
    vi.mocked(processCustomCss).mockReturnValue({
      ok: true,
      compiled: { light: "@layer fb-survey{x}", dark: null },
      warnings: [warning],
      processorVersion: 3,
    });
  });

  test("processes the source, stores trusted output and reports the warnings", async () => {
    const report: TV3SurveyWriteReport = {};
    const body = ZV3CreateSurveyBody.parse({ ...rawCreateBody, customCss: { light: "a{}", dark: null } });

    await createV3Survey(body, null, "req_css", "org_1", { report });

    expect(getCustomCssPlanAllowed).toHaveBeenCalledWith("org_1");
    expect(processCustomCss).toHaveBeenCalledWith({ scope: "survey", input: { light: "a{}", dark: null } });
    expect(createSurvey).toHaveBeenCalledWith(
      workspaceId,
      expect.not.objectContaining({ customCss: expect.anything() }),
      {
        creationFacts: WORKSPACE_FACTS,
        privateSegmentFilters: [],
        targetingActor: expect.anything(),
        customCss: {
          light: { source: "a{}", compiled: "@layer fb-survey{x}" },
          dark: null,
          processorVersion: 3,
        },
      }
    );
    expect(report.customCssWarnings).toEqual([warning]);
  });

  test("an organization without the plan cannot create a survey with CSS, and nothing is written", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);
    const body = ZV3CreateSurveyBody.parse({ ...rawCreateBody, customCss: { light: "a{}", dark: null } });

    const creation = createV3Survey(body, null, "req_css", "org_1");
    await expect(creation).rejects.toBeInstanceOf(V3CustomCssPlanRequiredError);
    await expect(creation).rejects.toThrow("Adding or editing custom CSS requires Formbricks Pro.");
    expect(processCustomCss).not.toHaveBeenCalled();
    expect(createSurvey).not.toHaveBeenCalled();
    expect(prisma.language.upsert).not.toHaveBeenCalled();
  });

  test("CSS the processor rejects fails the create before any write", async () => {
    vi.mocked(processCustomCss).mockReturnValue({
      ok: false,
      errors: [{ ...warning, code: "syntax_error" as const, reason: "Unexpected token" }],
    });
    const body = ZV3CreateSurveyBody.parse({ ...rawCreateBody, customCss: { light: "a{", dark: null } });

    await expect(createV3Survey(body, null, "req_css", "org_1")).rejects.toBeInstanceOf(
      V3CustomCssInvalidError
    );
    expect(createSurvey).not.toHaveBeenCalled();
  });

  test("no CSS, or empty CSS, needs neither the plan nor the processor", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);
    const report: TV3SurveyWriteReport = {};

    await createV3Survey(createBody, null, "req_css", "org_1", { report });
    await createV3Survey(
      ZV3CreateSurveyBody.parse({ ...rawCreateBody, customCss: { light: "  ", dark: null } }),
      null,
      "req_css",
      "org_1"
    );

    expect(getCustomCssPlanAllowed).not.toHaveBeenCalled();
    expect(processCustomCss).not.toHaveBeenCalled();
    expect(vi.mocked(createSurvey).mock.calls[0][2]).toMatchObject({ customCss: null });
    expect(report.customCssWarnings).toBeUndefined();
  });

  test("charges processing to the caller's custom CSS budget; a spent budget refuses the create", async () => {
    const apiKey = { apiKeyId: "key_1", organizationId: "org_1", workspacePermissions: [] } as never;
    const session = { user: { id: "user_1" }, expires: "2099-01-01" } as never;
    const body = ZV3CreateSurveyBody.parse({ ...rawCreateBody, customCss: { light: "a{}", dark: null } });

    await createV3Survey(body, apiKey, "req_css", "org_1");
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "key_1");

    vi.mocked(createSurvey).mockClear();
    vi.mocked(processCustomCss).mockClear();
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));
    await expect(createV3Survey(body, session, "req_css", "org_1")).rejects.toBeInstanceOf(
      TooManyRequestsError
    );
    expect(applyRateLimit).toHaveBeenLastCalledWith(rateLimitConfigs.api.v3CustomCss, "user_1");
    expect(processCustomCss).not.toHaveBeenCalled();
    expect(createSurvey).not.toHaveBeenCalled();
  });

  test("a create without CSS spends nothing from the custom CSS budget", async () => {
    const session = { user: { id: "user_1" }, expires: "2099-01-01" } as never;

    await createV3Survey(createBody, session, "req_css", "org_1");

    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("the body schema rejects caller-supplied compiled output and processor versions", () => {
    for (const customCss of [
      { light: "a{}", dark: null, compiled: "x" },
      { light: "a{}", dark: null, processorVersion: 1 },
      { light: { source: "a{}", compiled: "x" }, dark: null },
      { light: "a{}" },
    ]) {
      expect(ZV3CreateSurveyBody.safeParse({ ...rawCreateBody, customCss }).success).toBe(false);
    }
  });
});
