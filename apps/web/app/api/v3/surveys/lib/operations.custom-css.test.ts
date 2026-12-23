import {
  RESOURCE_VISIBILITY,
  authResult,
  authentication,
  createBody,
  instance,
  parsedCreateBody,
  requestId,
  serializedSurvey,
  survey,
  updatedSurvey,
  validSurveyId,
  workspaceId,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { V3CustomCssInvalidError, V3CustomCssPlanRequiredError } from "@/app/api/v3/lib/custom-css";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { previewCustomCss } from "@/modules/custom-css/lib/service";
import { getAuthorizedV3Survey } from "../authorization";
import { createV3Survey } from "../create";
import { patchV3Survey } from "../patch-entry";
import { prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "../prepare";
import { serializeV3SurveyResource } from "../serializers";
import {
  createV3SurveyResponse,
  mapV3SurveyCreateError,
  mapV3SurveyPatchError,
  patchV3SurveyResponse,
  validateV3Survey,
  validateV3SurveyFromRawInput,
} from "./operations";

describe("custom CSS (ENG-3641)", () => {
  const otherWorkspaceSurvey = { ...survey, id: "survey_2", workspaceId: "tz4a98xxat96iws9zmbrgjzz" };
  const cssWarning = {
    code: "import_removed",
    scope: "survey",
    appearance: "light",
    line: 1,
    column: 1,
    reason: "@import is not supported",
  } as const;
  const cssError = {
    code: "syntax_error",
    scope: "survey",
    appearance: "light",
    line: 2,
    column: 5,
    reason: "Unexpected token",
  } as const;
  const customCssBody = (overrides: Record<string, unknown> = {}) => ({
    operation: "customCss" as const,
    workspaceId,
    scope: "survey" as const,
    data: { customCss: { light: "a{}", dark: null } },
    ...overrides,
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getAuthorizedV3Survey).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    } as never);
    vi.mocked(previewCustomCss).mockReturnValue({
      ok: true,
      compiled: { light: "@layer fb-survey{a}", dark: null },
      warnings: [cssWarning],
    });
    vi.mocked(prepareV3SurveyCreateInput).mockReturnValue({
      ok: true,
      document: parsedCreateBody,
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
    } as never);
    vi.mocked(prepareV3SurveyPatchInput).mockReturnValue({ ok: true, languageRequests: [] } as never);
  });

  describe("validate operation customCss", () => {
    test("needs workspace read only, returns compiled CSS and warnings, and writes nothing", async () => {
      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody(),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(200);
      expect(vi.mocked(requireV3WorkspaceAccess)).toHaveBeenCalledWith(
        authentication,
        workspaceId,
        "read",
        requestId,
        instance
      );
      // No creative type: the survey root, `#fbjs`.
      expect(previewCustomCss).toHaveBeenCalledWith("survey", { light: "a{}", dark: null }, undefined);
      expect(await readJson(response)).toEqual({
        data: {
          valid: true,
          operation: "customCss",
          invalid_params: [],
          customCss: { light: "@layer fb-survey{a}", dark: null },
          warnings: [cssWarning],
        },
      });
      expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
      expect(vi.mocked(createV3Survey)).not.toHaveBeenCalled();
    });

    test("a rejected CSS returns errors and invalid_params and no compiled output", async () => {
      vi.mocked(previewCustomCss).mockReturnValue({ ok: false, errors: [cssError] });

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody({ scope: "workspace" }),
        authentication,
        requestId,
        instance,
      } as never);

      const body = await readJson(response);
      expect(body.data).toEqual({
        valid: false,
        operation: "customCss",
        invalid_params: [{ name: "customCss.light", reason: "Unexpected token (line 2, column 5)" }],
        errors: [cssError],
      });
      expect(body.data).not.toHaveProperty("customCss");
    });

    test("without workspace read access nothing is processed", async () => {
      vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(problemForbidden(requestId, "nope", instance));

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody(),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(403);
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("a named survey needs read access to it, including a private survey", async () => {
      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      vi.mocked(getAuthorizedV3Survey).mockResolvedValue({
        survey: null,
        authResult: null,
        response: problemForbidden(requestId, "You are not authorized to access this resource", instance),
      } as never);

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody({ surveyId: validSurveyId }),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(403);
      expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith(
        expect.objectContaining({ surveyId: validSurveyId, access: "read" })
      );
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("a survey from another workspace is refused like an unknown one", async () => {
      vi.mocked(getAuthorizedV3Survey).mockResolvedValue({
        survey: otherWorkspaceSurvey,
        authResult,
        response: null,
        visibility: RESOURCE_VISIBILITY,
      } as never);

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody({ surveyId: validSurveyId }),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(403);
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("spends the principal's custom CSS budget first; a spent budget is a 429 and nothing runs", async () => {
      const cssKey = { apiKeyId: "key_css", organizationId: "org_1", workspacePermissions: [] } as never;
      vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody(),
        authentication: cssKey,
        requestId,
        instance,
      } as never);

      expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "key_css");
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("30");
      expect(requireV3WorkspaceAccess).not.toHaveBeenCalled();
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("a creative type compiles the CSS for that creative's root element, as it is delivered", async () => {
      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody({ creativeType: "banner" }),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(200);
      expect(previewCustomCss).toHaveBeenCalledWith(
        "survey",
        { light: "a{}", dark: null },
        { type: "class", name: "fb-creative-banner" }
      );
      expect((await readJson(response)).data).toMatchObject({
        valid: true,
        customCss: { light: "@layer fb-survey{a}", dark: null },
      });
    });

    test("a Pop-up's CSS is accepted and compiled for the Pop-up's root element", async () => {
      const response = await validateV3SurveyFromRawInput({
        body: customCssBody({ creativeType: "popup" }),
        authentication,
        requestId,
        instance,
      });

      expect(response.status).toBe(200);
      expect(previewCustomCss).toHaveBeenCalledWith(
        "survey",
        { light: "a{}", dark: null },
        { type: "class", name: "fb-creative-popup" }
      );
    });

    test("the raw entry point rejects compiled output and a surveyId on workspace scope", async () => {
      for (const body of [
        customCssBody({ data: { customCss: { light: "a{}", dark: null, compiled: "x" } } }),
        customCssBody({ scope: "workspace", surveyId: validSurveyId }),
        customCssBody({ data: { customCss: { light: "a{}" } } }),
        customCssBody({ scope: "workspace", creativeType: "feedbackButton" }),
        customCssBody({ surveyId: validSurveyId, creativeType: "feedbackButton" }),
        customCssBody({ creativeType: "drawer" }),
      ]) {
        const response = await validateV3SurveyFromRawInput({ body, authentication, requestId, instance });
        expect(response.status).toBe(400);
      }
      expect(previewCustomCss).not.toHaveBeenCalled();
    });
  });

  describe("create and patch validation", () => {
    test("process customCss additively when the payload carries it", async () => {
      const response = await validateV3Survey({
        body: { operation: "create", data: { ...createBody, customCss: { light: "a{}", dark: null } } },
        authentication,
        requestId,
        instance,
      } as never);

      expect((await readJson(response)).data).toMatchObject({
        valid: true,
        operation: "create",
        customCss: { light: "@layer fb-survey{a}", dark: null },
        warnings: [cssWarning],
      });
    });

    test("spend the custom CSS budget only when the payload carries customCss", async () => {
      const session = { user: { id: "user_css" }, expires: "2099-01-01" } as never;
      await validateV3Survey({
        body: { operation: "patch", surveyId: validSurveyId, data: { name: "x" } },
        authentication: session,
        requestId,
        instance,
      } as never);
      expect(applyRateLimit).not.toHaveBeenCalled();

      vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down"));
      const response = await validateV3Survey({
        body: { operation: "create", data: { ...createBody, customCss: { light: "a{}", dark: null } } },
        authentication: session,
        requestId,
        instance,
      } as never);

      expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_css");
      expect(response.status).toBe(429);
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("leave a payload without customCss exactly as before", async () => {
      const response = await validateV3Survey({
        body: { operation: "patch", surveyId: validSurveyId, data: { name: "x" } },
        authentication,
        requestId,
        instance,
      } as never);

      expect(previewCustomCss).not.toHaveBeenCalled();
      expect((await readJson(response)).data).toEqual({
        valid: true,
        operation: "patch",
        invalid_params: [],
        languages: [],
      });
    });

    test("report a CSS failure as invalid, with no compiled output", async () => {
      vi.mocked(previewCustomCss).mockReturnValue({ ok: false, errors: [cssError] });

      const response = await validateV3Survey({
        body: {
          operation: "patch",
          surveyId: validSurveyId,
          data: { customCss: { light: "a{", dark: null } },
        },
        authentication,
        requestId,
        instance,
      } as never);

      const { data } = await readJson(response);
      expect(data).toMatchObject({ valid: false, operation: "patch", errors: [cssError] });
      expect(data).toHaveProperty("invalid_params", [
        { name: "customCss.light", reason: "Unexpected token (line 2, column 5)" },
      ]);
      expect(data).not.toHaveProperty("customCss");
    });
  });

  describe("writes", () => {
    test("create maps a plan refusal to 403 custom_css_plan_required", async () => {
      vi.mocked(createV3Survey).mockRejectedValue(new V3CustomCssPlanRequiredError());

      const response = await createV3SurveyResponse({
        body: parsedCreateBody,
        authentication,
        requestId,
        instance,
      });

      expect(response.status).toBe(403);
      expect(await readJson(response)).toMatchObject({ code: "custom_css_plan_required" });
    });

    test("create maps rejected CSS to 422 with the processor's errors in details", async () => {
      vi.mocked(createV3Survey).mockRejectedValue(new V3CustomCssInvalidError([cssError]));

      const response = await createV3SurveyResponse({
        body: parsedCreateBody,
        authentication,
        requestId,
        instance,
      });

      expect(response.status).toBe(422);
      expect(await readJson(response)).toMatchObject({
        code: "unprocessable_content",
        invalid_params: [{ name: "customCss.light" }],
        details: { errors: [cssError] },
      });
    });

    test("create returns the warnings beside data when CSS was processed", async () => {
      vi.mocked(createV3Survey).mockImplementation((_body, _auth, _req, _org, options) => {
        options!.report!.customCssWarnings = [cssWarning];
        return Promise.resolve(survey as never);
      });
      vi.mocked(serializeV3SurveyResource).mockReturnValue(serializedSurvey as never);

      const response = await createV3SurveyResponse({
        body: parsedCreateBody,
        authentication,
        requestId,
        instance,
      });

      expect(response.status).toBe(201);
      expect(await readJson(response)).toEqual({ data: serializedSurvey, warnings: [cssWarning] });
    });

    test("patch returns the warnings beside data, and maps a plan refusal to 403", async () => {
      vi.mocked(serializeV3SurveyResource).mockReturnValue(serializedSurvey as never);
      vi.mocked(patchV3Survey).mockImplementation((...args: unknown[]) => {
        (args[2] as { report: { customCssWarnings?: unknown[] } }).report.customCssWarnings = [cssWarning];
        return Promise.resolve(updatedSurvey as never);
      });

      const ok = await patchV3SurveyResponse({
        surveyId: "survey_1",
        body: { customCss: { light: "a{}", dark: null } },
        authentication,
        requestId,
        instance,
      });
      expect(await readJson(ok)).toEqual({ data: serializedSurvey, warnings: [cssWarning] });

      vi.mocked(patchV3Survey).mockRejectedValue(new V3CustomCssPlanRequiredError());
      const refused = await patchV3SurveyResponse({
        surveyId: "survey_1",
        body: { customCss: { light: "b{}", dark: null } },
        authentication,
        requestId,
        instance,
      });
      expect(refused.status).toBe(403);
      expect(await readJson(refused)).toMatchObject({ code: "custom_css_plan_required" });
    });
  });
});

// ENG-7661: a survey's kit answers 403/404 as the kit itself does, not 422.
describe("a survey's brand kit the caller can't use", () => {
  const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  const kitId = "clkit00000000000000000002";

  test.each([
    ["not_found", 404],
    ["not_available", 403],
  ] as const)("%s answers %i on create and patch", (reason, status) => {
    const error = new BrandKitNotUsableError(reason, kitId);
    const created = mapV3SurveyCreateError(error, { log, requestId: "req_1", instance: "/api/v3/surveys" });
    const patched = mapV3SurveyPatchError(error, {
      log,
      requestId: "req_1",
      instance: "/api/v3/surveys/s1",
      workspaceId: "ws_1",
    });

    expect(created.status).toBe(status);
    expect(patched.status).toBe(status);
  });
});
