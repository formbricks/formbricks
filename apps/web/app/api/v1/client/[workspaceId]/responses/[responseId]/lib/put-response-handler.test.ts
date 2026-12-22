import {
  createHandlerParams,
  getBaseExistingResponse,
  getBaseResponseUpdateInput,
  getBaseSurvey,
  getBaseUpdatedResponse,
  mocks,
  responseId,
  surveyId,
  workspaceId,
} from "./__mocks__/put-response-handler-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DatabaseError,
  InvalidInputError,
  RESPONSE_ALREADY_FINISHED_ERROR_CODE,
  ResourceNotFoundError,
  ResponseAlreadyFinishedError,
} from "@formbricks/types/errors";
import { responses } from "@/app/lib/api/response";
import { putResponseHandler } from "./put-response-handler";

describe("putResponseHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.getValidatedResponseUpdateInput.mockResolvedValue({
      responseUpdateInput: getBaseResponseUpdateInput(),
    });
    mocks.getResponse.mockResolvedValue(getBaseExistingResponse());
    mocks.getSurvey.mockResolvedValue(getBaseSurvey());
    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
    mocks.updateResponseWithQuotaEvaluation.mockResolvedValue(getBaseUpdatedResponse());
    mocks.validateClientFileUploads.mockReturnValue(true);
    mocks.validateOtherOptionLengthForMultipleChoice.mockReturnValue(null);
    mocks.validateResponseData.mockReturnValue(null);
    mocks.verifyLinkSurveyPinToken.mockReturnValue(true);
  });

  test("passes the stored response's survey for quota evaluation, never one from the request (ENG-3285)", async () => {
    mocks.getValidatedResponseUpdateInput.mockResolvedValue({
      responseUpdateInput: { ...getBaseResponseUpdateInput(), surveyId: "survey_of_another_tenant" },
    });

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(200);
    expect(mocks.getSurvey).toHaveBeenCalledWith(surveyId);
    expect(mocks.updateResponseWithQuotaEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({ responseId, workspaceId, surveyId })
    );
    // The survey it loaded goes along, so quota evaluation doesn't read it again (ENG-7972).
    const survey = await mocks.getSurvey.mock.results[0].value;
    expect(mocks.updateResponseWithQuotaEvaluation.mock.calls[0][0].loadedSurvey).toBe(survey);
  });

  test("returns a bad request response when the response id is missing", async () => {
    const result = await putResponseHandler(createHandlerParams({ responseId: "" }));

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Response ID is missing",
      details: {},
    });
    expect(mocks.getValidatedResponseUpdateInput).not.toHaveBeenCalled();
  });

  test("returns the validation response from the parsed request input", async () => {
    const validationResponse = responses.badRequestResponse(
      "Malformed JSON in request body",
      undefined,
      true
    );
    mocks.getValidatedResponseUpdateInput.mockResolvedValue({
      response: validationResponse,
    });

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response).toBe(validationResponse);
    expect(mocks.getResponse).not.toHaveBeenCalled();
  });

  test("returns not found when the response does not exist", async () => {
    mocks.getResponse.mockResolvedValue(null);

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(404);
    await expect(result.response.json()).resolves.toEqual({
      code: "not_found",
      message: "Response not found",
      details: {
        resource_id: responseId,
        resource_type: "Response",
      },
    });
  });

  test("maps resource lookup errors to a not found response", async () => {
    mocks.getResponse.mockRejectedValue(new ResourceNotFoundError("Response", responseId));

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(404);
    await expect(result.response.json()).resolves.toEqual({
      code: "not_found",
      message: "Response not found",
      details: {
        resource_id: responseId,
        resource_type: "Response",
      },
    });
  });

  test("maps invalid lookup input errors to a bad request response", async () => {
    mocks.getResponse.mockRejectedValue(new InvalidInputError("Invalid response id"));

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Invalid response id",
      details: {},
    });
  });

  test("maps database lookup errors to an internal server error without leaking the message", async () => {
    const error = new DatabaseError("Lookup failed");
    mocks.getResponse.mockRejectedValue(error);

    const result = await putResponseHandler(createHandlerParams());

    // The real error is threaded back so the wrapper logs/reports it; the client sees a generic message.
    expect(result.error).toBe(error);
    expect(result.response.status).toBe(500);
    await expect(result.response.json()).resolves.toEqual({
      code: "internal_server_error",
      message: "Something went wrong. Please try again.",
      details: {},
    });
  });

  test("maps unknown lookup failures to a generic internal server error", async () => {
    const error = new Error("boom");
    mocks.getResponse.mockRejectedValue(error);

    const result = await putResponseHandler(createHandlerParams());

    expect(result.error).toBe(error);
    expect(result.response.status).toBe(500);
    await expect(result.response.json()).resolves.toEqual({
      code: "internal_server_error",
      message: "Something went wrong. Please try again.",
      details: {},
    });
  });

  test("returns not found when the workspace id cannot be resolved", async () => {
    mocks.resolveClientApiIds.mockResolvedValue(null);

    const result = await putResponseHandler(createHandlerParams({ workspaceId: "unknown_workspace_or_env" }));

    expect(result.response.status).toBe(404);
    await expect(result.response.json()).resolves.toEqual({
      code: "not_found",
      message: "Workspace not found",
      details: {
        resource_id: "unknown_workspace_or_env",
        resource_type: "Workspace",
      },
    });
    expect(mocks.getResponse).not.toHaveBeenCalled();
    expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });

  test("accepts updates when the route param is a legacy environment id that resolves to the survey workspace", async () => {
    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });

    const result = await putResponseHandler(createHandlerParams({ workspaceId: "legacy_environment_id" }));

    expect(mocks.resolveClientApiIds).toHaveBeenCalledWith("legacy_environment_id");
    expect(result.response.status).toBe(200);
    expect(mocks.updateResponseWithQuotaEvaluation).toHaveBeenCalledTimes(1);
  });

  test("rejects updates when the response survey does not belong to the requested workspace", async () => {
    mocks.getSurvey.mockResolvedValue({
      ...getBaseSurvey(),
      workspaceId: "different_workspace",
    });

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(404);
    await expect(result.response.json()).resolves.toEqual({
      code: "not_found",
      message: "Response not found",
      details: {
        resource_id: responseId,
        resource_type: "Response",
      },
    });
    expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
    expect(mocks.sendToPipeline).not.toHaveBeenCalled();
  });

  test("rejects updates when the response is already finished", async () => {
    mocks.getResponse.mockResolvedValue({
      ...getBaseExistingResponse(),
      finished: true,
    });

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Response is already finished",
      // Stable, locale-independent marker the surveys client keys off (see isResponseAlreadyCompletedError)
      details: { code: RESPONSE_ALREADY_FINISHED_ERROR_CODE },
    });
    expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });

  test("answers a response finished after the pre-check like one finished before it (ENG-6869)", async () => {
    mocks.updateResponseWithQuotaEvaluation.mockRejectedValue(new ResponseAlreadyFinishedError(responseId));

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Response is already finished",
      details: { code: RESPONSE_ALREADY_FINISHED_ERROR_CODE },
    });
    expect(result.error).toBeUndefined();
    expect(mocks.sendToPipeline).not.toHaveBeenCalled();
  });

  test("rejects updates when the survey is closed (not accepting submissions)", async () => {
    mocks.getSurvey.mockResolvedValue({
      ...getBaseSurvey(),
      status: "completed",
    });

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(403);
    await expect(result.response.json()).resolves.toEqual({
      code: "forbidden",
      message: "Survey is not accepting submissions",
      details: { surveyId },
    });
    expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });

  test("rejects updates to a PIN-protected survey without a valid PIN token", async () => {
    mocks.getSurvey.mockResolvedValue({
      ...getBaseSurvey(),
      pin: "1234",
    });
    mocks.getValidatedResponseUpdateInput.mockResolvedValue({
      responseUpdateInput: { ...getBaseResponseUpdateInput(), pinAuthToken: "invalid" },
    });
    mocks.verifyLinkSurveyPinToken.mockReturnValue(false);

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(403);
    await expect(result.response.json()).resolves.toEqual({
      code: "forbidden",
      message: "Survey is protected by a PIN",
      details: { surveyId },
    });
    expect(mocks.verifyLinkSurveyPinToken).toHaveBeenCalledWith("invalid", surveyId);
    expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });

  test("allows updates to a PIN-protected survey with a valid PIN token", async () => {
    mocks.getSurvey.mockResolvedValue({
      ...getBaseSurvey(),
      pin: "1234",
    });
    mocks.getValidatedResponseUpdateInput.mockResolvedValue({
      responseUpdateInput: { ...getBaseResponseUpdateInput(), pinAuthToken: "valid-token" },
    });
    mocks.verifyLinkSurveyPinToken.mockReturnValue(true);

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(200);
    expect(mocks.verifyLinkSurveyPinToken).toHaveBeenCalledWith("valid-token", surveyId);
    expect(mocks.updateResponseWithQuotaEvaluation).toHaveBeenCalled();
  });

  test("does not require a PIN token when the survey has no PIN", async () => {
    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(200);
    expect(mocks.verifyLinkSurveyPinToken).not.toHaveBeenCalled();
    expect(mocks.updateResponseWithQuotaEvaluation).toHaveBeenCalled();
  });

  test("rejects invalid file upload updates", async () => {
    mocks.validateClientFileUploads.mockReturnValue(false);

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Invalid file upload response",
      details: {},
    });
    expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });

  test("rejects updates when an other-option response exceeds the character limit", async () => {
    mocks.validateOtherOptionLengthForMultipleChoice.mockReturnValue("question_123");

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Response exceeds character limit",
      details: {
        questionId: "question_123",
      },
    });
    expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });

  test("returns validation details when merged response data is invalid", async () => {
    mocks.validateResponseData.mockReturnValue([{ field: "q1", message: "Required" }]);
    mocks.formatValidationErrorsForV1Api.mockReturnValue({
      q1: "Required",
    });

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Validation failed",
      details: {
        q1: "Required",
      },
    });
    expect(mocks.formatValidationErrorsForV1Api).toHaveBeenCalledWith([{ field: "q1", message: "Required" }]);
  });

  test("validates the merged data with the not-shown record the update sends, even an empty one (ENG-7332)", async () => {
    for (const notShown of [{ rows: { trip: ["visa"] } }, {}]) {
      mocks.validateResponseData.mockClear();
      mocks.getValidatedResponseUpdateInput.mockResolvedValue({
        responseUpdateInput: { ...getBaseResponseUpdateInput(), notShown },
      });

      await putResponseHandler(createHandlerParams());

      expect(mocks.validateResponseData).toHaveBeenCalledWith(
        getBaseSurvey().blocks,
        expect.objectContaining({ q1: "updated-answer" }),
        "en",
        getBaseSurvey().questions,
        notShown
      );
    }
    expect(mocks.getStoredResponseNotShown).not.toHaveBeenCalled();
  });

  test("validates an update without a not-shown record against the stored one, which it keeps (ENG-7332)", async () => {
    const stored = { rows: { trip: ["visa"] } };
    mocks.getStoredResponseNotShown.mockResolvedValue(stored);
    mocks.getValidatedResponseUpdateInput.mockResolvedValue({
      responseUpdateInput: { finished: true },
    });

    await putResponseHandler(createHandlerParams());

    expect(mocks.getStoredResponseNotShown).toHaveBeenCalledWith(responseId);
    expect(mocks.validateResponseData).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      stored
    );
  });

  test("answers 500 and updates nothing when the stored not-shown record cannot be read", async () => {
    mocks.getStoredResponseNotShown.mockRejectedValue(new Error("connection lost"));
    mocks.getValidatedResponseUpdateInput.mockResolvedValue({ responseUpdateInput: { finished: true } });

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(500);
    expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });
});
