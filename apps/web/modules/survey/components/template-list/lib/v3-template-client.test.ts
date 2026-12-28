import { afterEach, describe, expect, test, vi } from "vitest";
import { isPageHeld } from "@/lib/page-navigation";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { createSurveyFromTemplate } from "./v3-template-client";

const workspaceId = "clxx1234567890123456789012";

function getJsonBody(init: unknown): unknown {
  return JSON.parse((init as RequestInit).body as string);
}

describe("createSurveyFromTemplate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("posts a trusted template create request", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ data: { id: "survey_1" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createSurveyFromTemplate({
      workspaceId,
      templateId: "product-market-fit-superhuman",
      source: "catalog",
      surveyType: "app",
      defaultLanguage: "en-US",
    });

    expect(result).toEqual({ id: "survey_1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v3/surveys/templates");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
    });
    expect(getJsonBody(fetchMock.mock.calls[0][1])).toEqual({
      workspaceId,
      templateId: "product-market-fit-superhuman",
      source: "catalog",
      surveyType: "app",
      defaultLanguage: "en-US",
    });
  });

  test("holds the page until the server answers, and lets go before the editor opens", async () => {
    const answer = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(answer.promise));

    const create = createSurveyFromTemplate({
      workspaceId,
      templateId: "product-market-fit-superhuman",
      source: "catalog",
      surveyType: "app",
      defaultLanguage: "en-US",
    });
    expect(isPageHeld()).toBe(true);

    answer.resolve(Response.json({ data: { id: "survey_1" } }));
    await create;
    expect(isPageHeld()).toBe(false);
  });

  test("returns useful messages for trusted template problem responses", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      Response.json(
        {
          status: 400,
          detail: "Template not found",
          code: "bad_request",
          requestId: "req_123",
          invalid_params: [{ name: "templateId", reason: "Unknown template for the requested source" }],
        },
        { status: 400 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const request = createSurveyFromTemplate({
      workspaceId,
      templateId: "missing",
      source: "catalog",
      surveyType: "app",
      defaultLanguage: "en-US",
    });
    await expect(request).rejects.toBeInstanceOf(V3ApiError);
    const error = await request.catch((cause: unknown) => cause);
    expect(getV3ApiErrorMessage(error, "fallback")).toBe("Template not found");
    expect(error).toMatchObject({
      status: 400,
      code: "bad_request",
      requestId: "req_123",
      invalid_params: [{ name: "templateId", reason: "Unknown template for the requested source" }],
    });
  });
});
