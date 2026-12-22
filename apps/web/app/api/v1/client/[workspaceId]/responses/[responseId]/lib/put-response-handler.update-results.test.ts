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
import { MAX_INGESTED_VALUE_BYTES } from "@formbricks/types/embedded-data-ingest";
import {
  DatabaseError,
  InvalidInputError,
  RESPONSE_ALREADY_FINISHED_ERROR_CODE,
  ResourceNotFoundError,
} from "@formbricks/types/errors";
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

  test("returns not found when the response disappears during update", async () => {
    mocks.updateResponseWithQuotaEvaluation.mockRejectedValue(
      new ResourceNotFoundError("Response", responseId)
    );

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

  test("returns a bad request response for invalid update input during persistence", async () => {
    mocks.updateResponseWithQuotaEvaluation.mockRejectedValue(
      new InvalidInputError("Response update payload is invalid")
    );

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Response update payload is invalid",
      details: {},
    });
  });

  test("returns an internal server error for database update failures without leaking the message", async () => {
    const error = new DatabaseError("Update failed");
    mocks.updateResponseWithQuotaEvaluation.mockRejectedValue(error);

    const result = await putResponseHandler(createHandlerParams());

    expect(result.error).toBe(error);
    expect(result.response.status).toBe(500);
    await expect(result.response.json()).resolves.toEqual({
      code: "internal_server_error",
      message: "Something went wrong. Please try again.",
      details: {},
    });
  });

  test("returns a generic internal server error for unexpected update failures", async () => {
    const error = new Error("Unexpected persistence failure");
    mocks.updateResponseWithQuotaEvaluation.mockRejectedValue(error);

    const result = await putResponseHandler(createHandlerParams());

    expect(result.error).toBe(error);
    expect(result.response.status).toBe(500);
    await expect(result.response.json()).resolves.toEqual({
      code: "internal_server_error",
      message: "Something went wrong. Please try again.",
      details: {},
    });
  });

  test("returns a success payload and emits a responseUpdated pipeline event", async () => {
    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(200);
    await expect(result.response.json()).resolves.toEqual({
      data: {
        id: responseId,
        quotaFull: false,
      },
    });
    expect(mocks.sendToPipeline).toHaveBeenCalledTimes(1);
    expect(mocks.sendToPipeline).toHaveBeenCalledWith({
      event: "responseUpdated",
      workspaceId,
      surveyId,
      response: {
        id: responseId,
        surveyId,
        data: {
          q0: "existing-answer",
          q1: "updated-answer",
        },
        finished: false,
      },
    });
  });

  test("emits both pipeline events and includes quota metadata when the response finishes", async () => {
    mocks.updateResponseWithQuotaEvaluation.mockResolvedValue({
      ...getBaseUpdatedResponse(),
      finished: true,
      quotaFull: {
        id: "quota_123",
        action: "endSurvey",
        endingCardId: "ending_card_123",
      },
    });

    const result = await putResponseHandler(createHandlerParams());

    expect(result.response.status).toBe(200);
    await expect(result.response.json()).resolves.toEqual({
      data: {
        id: responseId,
        quotaFull: true,
        quota: {
          id: "quota_123",
          action: "endSurvey",
          endingCardId: "ending_card_123",
        },
      },
    });
    expect(mocks.sendToPipeline).toHaveBeenCalledTimes(2);
    expect(mocks.sendToPipeline).toHaveBeenNthCalledWith(1, {
      event: "responseUpdated",
      workspaceId,
      surveyId,
      response: {
        id: responseId,
        surveyId,
        data: {
          q0: "existing-answer",
          q1: "updated-answer",
        },
        finished: true,
      },
    });
    expect(mocks.sendToPipeline).toHaveBeenNthCalledWith(2, {
      event: "responseFinished",
      workspaceId,
      surveyId,
      response: {
        id: responseId,
        surveyId,
        data: {
          q0: "existing-answer",
          q1: "updated-answer",
        },
        finished: true,
      },
    });
  });
  /**
   * The AC's "server-side re-validation covered by a test that bypasses the client filter", on the
   * boundary that is easiest to forget. `validateResponseData` only validates keys matching element
   * ids, so without the contract a crafted PUT writes anything it likes into `response.data` —
   * which exports, filters and the summary read directly.
   */
  describe("Embedded Data ingest contract", () => {
    const ingestedField = ({
      storageKey,
      dataType = "string",
      locked = false,
    }: {
      storageKey: string;
      dataType?: string;
      locked?: boolean;
    }) => ({
      field: { name: storageKey, source: "ingested", dataType, defaultValue: null, locked },
      link: { storageKey },
    });

    const putData = (data: Record<string, unknown>) => {
      mocks.getValidatedResponseUpdateInput.mockResolvedValue({
        responseUpdateInput: { ...getBaseResponseUpdateInput(), data },
      });
    };

    const surveyWithFields = (embeddedFields: unknown[], hiddenFields?: unknown) => ({
      ...getBaseSurvey(),
      embeddedFields,
      ...(hiddenFields === undefined ? {} : { hiddenFields }),
    });

    /** What the handler actually persisted, and the flags it computed for it. */
    const persisted = () => {
      const [{ responseInput, ingestFlags }] = mocks.updateResponseWithQuotaEvaluation.mock.calls[0];
      return { data: responseInput.data, ingestFlags };
    };

    test("drops a key no ingested field declares", async () => {
      mocks.getSurvey.mockResolvedValue(surveyWithFields([ingestedField({ storageKey: "plan" })]));
      putData({ q1: "answer", plan: "gold", rogue: "injected" });

      const result = await putResponseHandler(createHandlerParams());

      expect(result.response.status).toBe(200);
      expect(persisted().data).toEqual({ q1: "answer", plan: "gold" });
    });

    test("drops a locked field's key", async () => {
      mocks.getSurvey.mockResolvedValue(
        surveyWithFields([ingestedField({ storageKey: "plan", locked: true })])
      );
      putData({ plan: "gold" });

      const result = await putResponseHandler(createHandlerParams());

      expect(result.response.status).toBe(200);
      expect(persisted().data).toEqual({});
    });

    test("coerces a declared value to its dataType", async () => {
      mocks.getSurvey.mockResolvedValue(
        surveyWithFields([
          ingestedField({ storageKey: "seats", dataType: "number" }),
          ingestedField({ storageKey: "trial", dataType: "boolean" }),
        ])
      );
      putData({ seats: "12", trial: "yes" });

      await putResponseHandler(createHandlerParams());

      expect(persisted().data).toEqual({ seats: 12, trial: "true" });
      expect(persisted().ingestFlags).toEqual([]);
    });

    test("stores a wrong-typed value raw, flags it, and still saves the response", async () => {
      mocks.getSurvey.mockResolvedValue(
        surveyWithFields([ingestedField({ storageKey: "seats", dataType: "number" })])
      );
      putData({ seats: "many" });

      const result = await putResponseHandler(createHandlerParams());

      expect(result.response.status).toBe(200);
      expect(persisted().data).toEqual({ seats: "many" });
      expect(persisted().ingestFlags).toEqual([{ key: "seats", reason: "coercion_failed" }]);
    });

    test("truncates an oversize value and flags it", async () => {
      mocks.getSurvey.mockResolvedValue(surveyWithFields([ingestedField({ storageKey: "note" })]));
      putData({ note: "a".repeat(MAX_INGESTED_VALUE_BYTES + 500) });

      const result = await putResponseHandler(createHandlerParams());

      expect(result.response.status).toBe(200);
      expect(persisted().data?.note).toHaveLength(MAX_INGESTED_VALUE_BYTES);
      expect(persisted().ingestFlags).toEqual([{ key: "note", reason: "truncated" }]);
    });

    test("ingests nothing when the survey select carried no rows, so the allow-list fails closed", async () => {
      mocks.getSurvey.mockResolvedValue(getBaseSurvey());
      putData({ q1: "answer", plan: "gold" });

      await putResponseHandler(createHandlerParams());

      expect(persisted().data).toEqual({ q1: "answer" });
    });

    // Pins ENG-1845 decision 5: the rows are the allow-list and they carry no `enabled` concept, so
    // the legacy flag is not an ingest gate — `locked` is the per-field control for refusing writes.
    test("ingests into a survey whose legacy hiddenFields.enabled flag is false", async () => {
      mocks.getSurvey.mockResolvedValue(
        surveyWithFields([ingestedField({ storageKey: "plan" })], { enabled: false, fieldIds: ["plan"] })
      );
      putData({ plan: "gold" });

      await putResponseHandler(createHandlerParams());

      expect(persisted().data).toEqual({ plan: "gold" });
    });
  });

  /**
   * The booking details a Cal.com element reported arrive inside `data`; what is stored is the string
   * "booked" in `data` and the record in `calBookings`, so every reader of `data` sees what it always saw.
   */
  describe("Cal.com booking details", () => {
    const booking = { status: "booked", startTime: "2026-11-05T10:00:00.000Z", title: "Intro call" };

    const surveyWithCal = () => ({
      ...getBaseSurvey(),
      blocks: [{ id: "block_1", elements: [{ id: "cal1", type: "cal" }, { id: "q1" }] }],
    });

    const putData = (data: Record<string, unknown>) => {
      mocks.getValidatedResponseUpdateInput.mockResolvedValue({
        responseUpdateInput: { ...getBaseResponseUpdateInput(), data },
      });
    };

    const persistedInput = () => mocks.updateResponseWithQuotaEvaluation.mock.calls[0][0].responseInput;

    test("stores the string 'booked' in data and moves the record to calBookings", async () => {
      mocks.getSurvey.mockResolvedValue(surveyWithCal());
      putData({ cal1: booking, q1: "answer" });

      const result = await putResponseHandler(createHandlerParams());

      expect(result.response.status).toBe(200);
      expect(persistedInput().data).toEqual({ cal1: "booked", q1: "answer" });
      expect(persistedInput().calBookings).toEqual({ cal1: booking });
    });

    test("a closed survey still answers 403, and a finished response its own code, before the booking error", async () => {
      const bad = { cal1: { ...booking, title: "Intro\u0000call" } };

      mocks.getSurvey.mockResolvedValue({ ...surveyWithCal(), status: "completed" });
      putData(bad);
      expect((await putResponseHandler(createHandlerParams())).response.status).toBe(403);

      mocks.getSurvey.mockResolvedValue(surveyWithCal());
      mocks.getResponse.mockResolvedValue({ ...getBaseExistingResponse(), finished: true });
      putData(bad);
      const finished = await putResponseHandler(createHandlerParams());
      expect(finished.response.status).toBe(400);
      expect((await finished.response.json()).details).toEqual({
        code: RESPONSE_ALREADY_FINISHED_ERROR_CODE,
      });
    });

    test("answers 400 for a booking with a NUL byte once the response can be updated", async () => {
      mocks.getSurvey.mockResolvedValue(surveyWithCal());
      putData({ cal1: { ...booking, title: "Intro\u0000call" } });

      const result = await putResponseHandler(createHandlerParams());

      expect(result.response.status).toBe(400);
      expect(mocks.updateResponseWithQuotaEvaluation).not.toHaveBeenCalled();
    });

    test("a renderer that sends only the string leaves calBookings unset", async () => {
      mocks.getSurvey.mockResolvedValue(surveyWithCal());
      putData({ cal1: "booked" });

      await putResponseHandler(createHandlerParams());

      expect(persistedInput().data).toEqual({ cal1: "booked" });
      expect(persistedInput()).not.toHaveProperty("calBookings");
    });

    test("a booking-shaped record under a question that is not a Cal element stays in data", async () => {
      mocks.getSurvey.mockResolvedValue(surveyWithCal());
      putData({ q1: booking });

      await putResponseHandler(createHandlerParams());

      expect(persistedInput().data).toEqual({ q1: booking });
      expect(persistedInput()).not.toHaveProperty("calBookings");
    });
  });
});
