import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import type { TWithV1ApiWrapperParams } from "@/app/lib/api/with-api-logging";
import { PUT as updateActionClass } from "./action-classes/[actionClassId]/route";
import { POST as createActionClass } from "./action-classes/route";
import { PUT as updateResponse } from "./responses/[responseId]/route";
import { POST as createResponse } from "./responses/route";
import { POST as uploadFile } from "./storage/route";
import { PUT as updateSurvey } from "./surveys/[surveyId]/route";
import { POST as createSurvey } from "./surveys/route";

vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper:
    ({ handler }: TWithV1ApiWrapperParams<{ response: Response }>) =>
    async (req: NextRequest, props: unknown) => {
      const { response } = await handler({
        req,
        props,
        authentication: {
          type: "apiKey",
          apiKeyId: "key-1",
          organizationId: "org-1",
          organizationAccess: { accessControl: { read: false, write: false } },
          workspacePermissions: [],
        },
      });
      return response;
    },
}));

// PUT checks access to the existing resource before it reads the request body.
vi.mock("@/lib/authorization", () => ({ can: () => Promise.resolve(true) }));
vi.mock("@/lib/actionClass/service", () => ({
  getActionClass: () => Promise.resolve({ workspaceId: "ws-1" }),
}));
vi.mock("@/lib/response/service", () => ({
  getResponse: () => Promise.resolve({ surveyId: "survey-1" }),
}));
vi.mock("@/lib/survey/service", () => ({
  getSurvey: () => Promise.resolve({ id: "survey-1", workspaceId: "ws-1" }),
}));
vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: () => Promise.resolve({ id: "org-1" }),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

test.each([
  ["POST", "action-classes", createActionClass, "Error parsing JSON input"],
  ["PUT", "action-classes/action-1", updateActionClass, "Error parsing JSON"],
  ["POST", "responses", createResponse, "Error parsing JSON input"],
  ["PUT", "responses/response-1", updateResponse, "Error parsing JSON"],
  ["POST", "storage", uploadFile, "Error parsing JSON input"],
  ["POST", "surveys", createSurvey, "Error parsing JSON"],
  ["PUT", "surveys/survey-1", updateSurvey, "Error parsing JSON input"],
] as const)(
  "%s %s rejects malformed JSON without logging the request body",
  async (method, path, route, message) => {
    // JSON.parse quotes this input in the SyntaxError message and stack header.
    const body = "private-answer";
    const req = new NextRequest(`https://app.test/api/v1/management/${path}`, { method, body });
    const response = await route(req, {
      params: Promise.resolve({ actionClassId: "action-1", responseId: "response-1", surveyId: "survey-1" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "bad_request",
      message: "Malformed JSON input, please check your request body",
    });
    expect(logger.error).toHaveBeenCalledWith(
      { error: { errName: "SyntaxError", errStack: expect.not.stringContaining(body) }, url: req.url },
      message
    );
  }
);
