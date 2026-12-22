import {
  RESOURCE_VISIBILITY,
  authResult,
  authentication,
  createBody,
  instance,
  parsedCreateBody,
  requestId,
  survey,
  validSurveyId,
  workspaceId,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError } from "@formbricks/types/errors";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { getAuthorizedV3Survey } from "../authorization";
import { resolveV3EmbeddedFieldLibraryKeys } from "../embedded-fields-library";
import { prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "../prepare";
import { validateV3Survey, validateV3SurveyFromRawInput } from "./operations";

describe("validateV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(prepareV3SurveyCreateInput, { partial: true, deep: true }).mockReturnValue({
      ok: true,
      document: parsedCreateBody,
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
    });
    vi.mocked(prepareV3SurveyPatchInput, { partial: true, deep: true }).mockReturnValue({
      ok: false,
      validation: { invalidParams: [{ name: "name", reason: "Required" }] },
    });
  });

  test("reports an unknown library key as invalid, without preparing the payload (ENG-6930)", async () => {
    vi.mocked(resolveV3EmbeddedFieldLibraryKeys).mockResolvedValue({
      ok: false,
      invalidParams: [{ name: "embeddedFields.0.key", reason: "No such library field" }],
    });

    const patchResponse = await validateV3Survey({
      body: { operation: "patch", surveyId: validSurveyId, data: { embeddedFields: [{ key: "x" }] } },
      authentication,
      requestId,
      instance,
    });
    const createResponse = await validateV3Survey({
      body: { operation: "create", data: { ...createBody, embeddedFields: [{ key: "x" }] } },
      authentication,
      requestId,
      instance,
    });

    for (const response of [patchResponse, createResponse]) {
      expect(response.status).toBe(200);
      expect((await readJson(response)).data).toMatchObject({
        valid: false,
        invalid_params: [{ name: "embeddedFields.0.key", reason: "No such library field" }],
      });
    }
    // Scoped to the workspace the caller was authorized for, and to the survey's own links.
    expect(resolveV3EmbeddedFieldLibraryKeys).toHaveBeenCalledWith(
      survey.workspaceId,
      { embeddedFields: [{ key: "x" }] },
      undefined // the fixture links no fields
    );
    expect(resolveV3EmbeddedFieldLibraryKeys).toHaveBeenCalledWith(workspaceId, expect.anything());
    expect(prepareV3SurveyPatchInput).not.toHaveBeenCalled();
    expect(prepareV3SurveyCreateInput).not.toHaveBeenCalled();
  });

  test("validates create input and checks workspace access when workspaceId is present", async () => {
    const response = await validateV3Survey({
      body: { operation: "create", data: createBody },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    // "read", not "readWrite": validation writes nothing, and the MCP validate_survey tool is
    // registered surveys:read. Raising this back to readWrite re-breaks that tool (ENG-2179).
    expect(vi.mocked(requireV3WorkspaceAccess)).toHaveBeenCalledWith(
      authentication,
      workspaceId,
      "read",
      requestId,
      instance
    );
    expect(await readJson(response)).toEqual({
      data: {
        valid: true,
        operation: "create",
        invalid_params: [],
        languages: [{ code: "en-US", default: true, enabled: true, writeBehavior: "connect_or_create" }],
      },
    });
  });

  test("returns authorization responses while validating create input", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(problemForbidden(requestId, "nope", instance));

    const response = await validateV3Survey({
      body: { operation: "create", data: createBody },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(prepareV3SurveyCreateInput)).not.toHaveBeenCalled();
  });

  // ENG-7508: the dry run stopped at the v3 document checks while the create also runs the survey
  // service's write schema, so these documents came back valid here and then 422 from the create.
  test("fails a create document the create's write schema refuses, naming what create names", async () => {
    const actualPrepare = await vi.importActual<typeof import("../prepare")>("../prepare");
    vi.mocked(prepareV3SurveyCreateInput).mockImplementation(actualPrepare.prepareV3SurveyCreateInput);

    const response = await validateV3Survey({
      body: {
        operation: "create",
        data: {
          ...createBody,
          blocks: [
            {
              ...createBody.blocks[0],
              elements: [
                {
                  id: "duplicate_choices",
                  type: "multipleChoiceSingle",
                  headline: { "en-US": "Pick one" },
                  required: false,
                  choices: [
                    { id: "c1", label: { "en-US": "Same" } },
                    { id: "c2", label: { "en-US": "Same" } },
                  ],
                },
              ],
            },
          ],
        },
      },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toEqual({
      valid: false,
      operation: "create",
      // No `code`: the write schema reports it through the refinement, as create's 422 does.
      invalid_params: [
        {
          name: "blocks.0.elements.0.choices",
          reason: "Element 1 in block 1 has duplicate choice labels for the following languages:",
        },
      ],
    });
  });

  // ENG-2586: validate and create accept the same supported schemes and refuse the same malformed
  // CTA button URLs, with the document check naming the field the same way.
  test.each([
    "https://example.com",
    "http://example.com/docs",
    "mailto:support@example.com",
    "tel:+123456789",
  ])("reports a create document with the formatted CTA buttonUrl %s valid", async (buttonUrl) => {
    const actualPrepare = await vi.importActual<typeof import("../prepare")>("../prepare");
    vi.mocked(prepareV3SurveyCreateInput).mockImplementation(actualPrepare.prepareV3SurveyCreateInput);

    const response = await validateV3Survey({
      body: {
        operation: "create",
        data: {
          ...createBody,
          blocks: [
            {
              ...createBody.blocks[0],
              elements: [
                {
                  id: "cta",
                  type: "cta",
                  headline: { "en-US": "Continue" },
                  required: false,
                  buttonExternal: true,
                  buttonUrl,
                  ctaButtonLabel: { "en-US": "Open" },
                },
              ],
            },
          ],
        },
      },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({
      valid: true,
      operation: "create",
      invalid_params: [],
    });
  });

  test("reports a malformed CTA buttonUrl in create validation", async () => {
    const actualPrepare = await vi.importActual<typeof import("../prepare")>("../prepare");
    vi.mocked(prepareV3SurveyCreateInput).mockImplementation(actualPrepare.prepareV3SurveyCreateInput);

    const response = await validateV3Survey({
      body: {
        operation: "create",
        data: {
          ...createBody,
          blocks: [
            {
              ...createBody.blocks[0],
              elements: [
                {
                  id: "cta",
                  type: "cta",
                  headline: { "en-US": "Continue" },
                  required: false,
                  buttonExternal: true,
                  buttonUrl: "tel:call-us",
                  ctaButtonLabel: { "en-US": "Open" },
                },
              ],
            },
          ],
        },
      },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toEqual({
      valid: false,
      operation: "create",
      invalid_params: [
        {
          name: "blocks.0.elements.0.buttonUrl",
          reason: "tel: link must include a valid phone number",
        },
      ],
    });
  });

  test("still reports a create document the create accepts as valid", async () => {
    const actualPrepare = await vi.importActual<typeof import("../prepare")>("../prepare");
    vi.mocked(prepareV3SurveyCreateInput).mockImplementation(actualPrepare.prepareV3SurveyCreateInput);

    const response = await validateV3Survey({
      body: { operation: "create", data: createBody },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({
      valid: true,
      operation: "create",
      invalid_params: [],
    });
  });

  test("validates patch input against the authorized survey", async () => {
    const response = await validateV3Survey({
      body: { operation: "patch", surveyId: validSurveyId, data: { name: "" } },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    // See the create-branch note above: the patch dry run is gated at "read" too.
    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith({
      surveyId: validSurveyId,
      authentication,
      access: "read",
      requestId,
      instance,
    });
    expect(vi.mocked(prepareV3SurveyPatchInput)).toHaveBeenCalledWith(
      survey,
      { name: "" },
      {
        reportedVisibility: expect.objectContaining({ visibility: "workspace" }),
        // A body without blocks cannot change a date question's order, so responses are not read.
        hasResponses: false,
      }
    );
    expect(await readJson(response)).toEqual({
      data: {
        valid: false,
        operation: "patch",
        invalid_params: [{ name: "name", reason: "Required" }],
      },
    });
  });

  test("returns authorization responses while validating patch input", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await validateV3Survey({
      body: { operation: "patch", surveyId: validSurveyId, data: {} },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(prepareV3SurveyPatchInput)).not.toHaveBeenCalled();
  });

  test("returns bad requests for invalid validation input", async () => {
    const response = await validateV3SurveyFromRawInput({
      body: { operation: "patch", data: {} },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
    expect(vi.mocked(prepareV3SurveyPatchInput)).not.toHaveBeenCalled();
    expect(await readJson(response)).toMatchObject({
      invalid_params: [
        expect.objectContaining({
          name: "surveyId",
        }),
      ],
    });
  });

  test("maps database errors during validation", async () => {
    vi.mocked(getAuthorizedV3Survey).mockRejectedValue(new DatabaseError("db down"));

    const response = await validateV3Survey({
      body: { operation: "patch", surveyId: validSurveyId, data: {} },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(500);
  });
});
