import {
  getSurveyWithFields,
  mocks,
  postRawBody,
  responseId,
  surveyId,
  workspace,
  workspaceId,
} from "./__mocks__/route-setup";
import { assert, beforeEach, describe, expect, test, vi } from "vitest";

describe("POST /api/v1/client/[workspaceId]/responses — opened by creative (ENG-4001)", () => {
  const creativeId = "clh7m1qkx0000qwer1234abcd";

  const persistedMeta = () => mocks.createResponseWithQuotaEvaluation.mock.calls[0][0].meta;

  beforeEach(() => {
    vi.clearAllMocks();

    mocks.resolveClientWorkspace.mockResolvedValue(workspace);
    mocks.getSurvey.mockResolvedValue({ ...getSurveyWithFields([]), isAnonymizeResponsesEnabled: true });
    mocks.verifyLinkSurveyPinToken.mockReturnValue(true);
    mocks.enforceVerifiedEmailGate.mockReturnValue(null);
    mocks.verifyResponseRecaptcha.mockResolvedValue(null);
    mocks.validateSingleUseResponseInput.mockReturnValue(undefined);
    mocks.validateClientFileUploads.mockReturnValue(true);
    mocks.validateResponseData.mockReturnValue(null);
    mocks.createQuotaFullObject.mockReturnValue({});
    mocks.findRecentDuplicateResponse.mockResolvedValue(null);
    mocks.createResponseWithQuotaEvaluation.mockResolvedValue({
      id: responseId,
      surveyId,
      finished: false,
      quotaFull: undefined,
    });
  });

  test("stamps the creative's own name, whatever name the client sent, and keeps it when anonymized", async () => {
    mocks.getOpenedByCreativeMeta.mockResolvedValue({
      openedByCreativeId: creativeId,
      openedByCreativeName: "Feedback tab",
    });

    const result = await postRawBody(
      { q1: "answer" },
      { meta: { openedByCreativeId: creativeId, openedByCreativeName: "Forged name" } }
    );

    expect(result.response.status).toBe(200);
    expect(mocks.getOpenedByCreativeMeta).toHaveBeenCalledWith({ creativeId, workspaceId, surveyId });
    expect(persistedMeta()).toEqual(
      expect.objectContaining({ openedByCreativeId: creativeId, openedByCreativeName: "Feedback tab" })
    );
  });

  test("stores no creative when it does not check out, and still creates the response", async () => {
    mocks.getOpenedByCreativeMeta.mockResolvedValue({});

    const result = await postRawBody(
      { q1: "answer" },
      { meta: { openedByCreativeId: creativeId, openedByCreativeName: "Forged name" } }
    );

    expect(result.response.status).toBe(200);
    expect(persistedMeta()).not.toHaveProperty("openedByCreativeId");
    expect(persistedMeta()).not.toHaveProperty("openedByCreativeName");
  });

  test("never takes a name from a client that names no creative", async () => {
    await postRawBody({ q1: "answer" }, { meta: { openedByCreativeName: "Forged name" } });

    expect(mocks.getOpenedByCreativeMeta).not.toHaveBeenCalled();
    expect(persistedMeta()).not.toHaveProperty("openedByCreativeName");
  });
});

describe("POST /api/v1/client/[workspaceId]/responses — country and location", () => {
  const persistedMeta = () => mocks.createResponseWithQuotaEvaluation.mock.calls[0][0].meta;

  beforeEach(() => {
    vi.clearAllMocks();

    mocks.resolveClientWorkspace.mockResolvedValue(workspace);
    mocks.getSurvey.mockResolvedValue(getSurveyWithFields([]));
    mocks.verifyLinkSurveyPinToken.mockReturnValue(true);
    mocks.enforceVerifiedEmailGate.mockReturnValue(null);
    mocks.verifyResponseRecaptcha.mockResolvedValue(null);
    mocks.validateSingleUseResponseInput.mockReturnValue(undefined);
    mocks.validateClientFileUploads.mockReturnValue(true);
    mocks.validateResponseData.mockReturnValue(null);
    mocks.createQuotaFullObject.mockReturnValue({});
    mocks.findRecentDuplicateResponse.mockResolvedValue(null);
    mocks.createResponseWithQuotaEvaluation.mockResolvedValue({
      id: responseId,
      surveyId,
      finished: false,
      quotaFull: undefined,
    });
  });

  test("stores a country the client set, upper-cased, with no CDN header in front", async () => {
    const result = await postRawBody({ q1: "answer" }, { meta: { country: "de" } });

    expect(result.response.status).toBe(200);
    expect(persistedMeta()).toEqual(expect.objectContaining({ country: "DE" }));
  });

  test("drops a client country that is not a two-letter code", async () => {
    await postRawBody({ q1: "answer" }, { meta: { country: "Germany" } });

    const meta = persistedMeta();
    assert.isDefined(meta);
    expect(meta.country).toBeUndefined();
  });

  test("drops even an explicit country when the survey anonymizes responses", async () => {
    mocks.getSurvey.mockResolvedValue({ ...getSurveyWithFields([]), isAnonymizeResponsesEnabled: true });

    await postRawBody({ q1: "answer" }, { meta: { country: "DE" } });

    expect(persistedMeta()).not.toHaveProperty("country");
  });

  test("stores a latitude/longitude pair the client set, with no CDN header in front", async () => {
    const result = await postRawBody({ q1: "answer" }, { meta: { latitude: 38.9, longitude: -77.04 } });

    expect(result.response.status).toBe(200);
    expect(persistedMeta()).toEqual(expect.objectContaining({ latitude: 38.9, longitude: -77.04 }));
  });

  test("drops half a pair rather than storing a location from two sources", async () => {
    await postRawBody({ q1: "answer" }, { meta: { latitude: 38.9 } });

    expect(persistedMeta()).not.toHaveProperty("latitude");
    expect(persistedMeta()).not.toHaveProperty("longitude");
  });

  test("drops even an explicit location when the survey anonymizes responses", async () => {
    mocks.getSurvey.mockResolvedValue({ ...getSurveyWithFields([]), isAnonymizeResponsesEnabled: true });

    await postRawBody({ q1: "answer" }, { meta: { latitude: 38.9, longitude: -77.04 } });

    expect(persistedMeta()).not.toHaveProperty("latitude");
    expect(persistedMeta()).not.toHaveProperty("longitude");
  });
});

describe("POST /api/v1/client/[workspaceId]/responses — Cal booking details", () => {
  const calSurvey = () => ({
    ...getSurveyWithFields([]),
    blocks: [
      {
        id: "block_1",
        elements: [{ id: "q1" }, { id: "cal1", type: "cal" }],
      },
    ],
  });
  const booking = { status: "booked", uid: "abc", startTime: "2026-12-01T10:00:00Z" };

  beforeEach(() => {
    vi.clearAllMocks();

    mocks.resolveClientWorkspace.mockResolvedValue(workspace);
    mocks.getSurvey.mockResolvedValue(calSurvey());
    mocks.verifyLinkSurveyPinToken.mockReturnValue(true);
    mocks.enforceVerifiedEmailGate.mockReturnValue(null);
    mocks.verifyResponseRecaptcha.mockResolvedValue(null);
    mocks.validateSingleUseResponseInput.mockReturnValue(undefined);
    mocks.validateClientFileUploads.mockReturnValue(true);
    mocks.validateResponseData.mockReturnValue(null);
    mocks.createQuotaFullObject.mockReturnValue({});
    mocks.findRecentDuplicateResponse.mockResolvedValue(null);
    mocks.createResponseWithQuotaEvaluation.mockResolvedValue({
      id: responseId,
      surveyId,
      finished: false,
      quotaFull: undefined,
    });
  });

  const persistedInput = () => mocks.createResponseWithQuotaEvaluation.mock.calls[0][0];

  test('keeps the string "booked" in data and moves the details to calBookings', async () => {
    const result = await postRawBody({ q1: "answer", cal1: booking });

    expect(result.response.status).toBe(200);
    expect(persistedInput().data).toEqual({ q1: "answer", cal1: "booked" });
    expect(persistedInput().calBookings).toEqual({ cal1: booking });
  });

  test('leaves a legacy "booked" string alone and stores no details', async () => {
    await postRawBody({ cal1: "booked" });

    expect(persistedInput().data).toEqual({ cal1: "booked" });
    expect(persistedInput().calBookings).toBeUndefined();
  });

  test("answers 400 for a booking with a NUL byte, and stores nothing", async () => {
    const result = await postRawBody({ cal1: { ...booking, title: "Intro\u0000call" } });

    expect(result.response.status).toBe(400);
    expect(mocks.createResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });

  test("hands the booking to the duplicate lookup, which folds only a replay of the same one", async () => {
    await postRawBody({ cal1: booking }, { finished: true });

    expect(mocks.findRecentDuplicateResponse).toHaveBeenCalledWith(
      expect.objectContaining({ calBookings: { cal1: booking } })
    );
  });

  test("ignores a calBookings key the client sends itself", async () => {
    await postRawBody({ cal1: "booked" }, { calBookings: { cal1: booking } });

    expect(persistedInput().calBookings).toBeUndefined();
  });
});
