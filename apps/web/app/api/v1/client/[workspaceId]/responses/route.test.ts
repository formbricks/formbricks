import { assert, beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_INGESTED_VALUE_BYTES } from "@formbricks/types/embedded-data-ingest";
import { CONTACT_DIRECTORY_MISSING_MESSAGE } from "@/modules/ee/contacts/lib/contact-directory";
import type { createResponseWithQuotaEvaluation } from "./lib/response";
import { POST } from "./route";

/**
 * The v1 sibling of the v2 POST boundary test. Both versions are live and each has its own handler,
 * so a contract wired into one and not the other would leave a public endpoint through which a
 * crafted body still writes whatever it likes into `response.data`.
 *
 * `withV1ApiWrapper` is reduced to its handler: everything it adds — auth, rate limiting, audit
 * logging — is orthogonal to what is being proved here, and mocking it away is what keeps this test
 * about the contract.
 */
const mocks = vi.hoisted(() => ({
  applyIPRateLimit: vi.fn(),
  createQuotaFullObject: vi.fn(),
  createResponseWithQuotaEvaluation: vi.mocked(vi.fn<typeof createResponseWithQuotaEvaluation>(), {
    partial: true,
    deep: true,
  }),
  enforceVerifiedEmailGate: vi.fn(),
  findRecentDuplicateResponse: vi.fn(),
  getContactByUserId: vi.fn(),
  getWorkspaceContactDirectory: vi.fn(),
  getOpenedByCreativeMeta: vi.fn(),
  formatValidationErrorsForV1Api: vi.fn(<T>(errors: T) => errors),
  getClientIpFromHeaders: vi.fn(),
  getIsContactsEnabled: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getSurvey: vi.fn(),
  resolveClientApiIds: vi.fn(),
  sendToPipeline: vi.fn(),
  validateClientFileUploads: vi.fn(),
  validateResponseData: vi.fn(),
  validateSingleUseResponseInput: vi.fn(),
  verifyLinkSurveyPinToken: vi.fn(),
  verifyResponseRecaptcha: vi.fn(),
}));

// The distribution check reads the database; its behaviour is covered by the client write integration tests
// (`distribution.integration.test.ts`). Here every write goes through no distribution.
vi.mock("@/modules/distributions/lib/write-distribution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/distributions/lib/write-distribution")>()),
  checkWriteDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
  checkStoredResponseDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
}));

vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));

vi.mock("@/app/api/client/[workspaceId]/responses/lib/single-use", () => ({
  validateSingleUseResponseInput: mocks.validateSingleUseResponseInput,
}));

vi.mock("@/app/lib/pipelines", () => ({
  sendToPipeline: mocks.sendToPipeline,
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: mocks.getSurvey,
}));

vi.mock("@/lib/utils/client-ip", () => ({
  getClientIpFromHeaders: mocks.getClientIpFromHeaders,
}));

vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
}));

vi.mock("@/lib/utils/resolve-client-id", () => ({
  resolveClientApiIds: mocks.resolveClientApiIds,
}));

vi.mock("@/modules/api/lib/validation", () => ({
  formatValidationErrorsForV1Api: mocks.formatValidationErrorsForV1Api,
  validateResponseData: mocks.validateResponseData,
}));

vi.mock("@/modules/api/lib/verify-response-recaptcha", () => ({
  verifyResponseRecaptcha: mocks.verifyResponseRecaptcha,
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsContactsEnabled: mocks.getIsContactsEnabled,
}));

vi.mock("@/modules/ee/creatives/lib/attribution", () => ({
  getOpenedByCreativeMeta: mocks.getOpenedByCreativeMeta,
}));

vi.mock("@/modules/ee/quotas/lib/helpers", () => ({
  createQuotaFullObject: mocks.createQuotaFullObject,
}));

vi.mock("@/modules/storage/utils", () => ({
  validateClientFileUploads: mocks.validateClientFileUploads,
}));

vi.mock("@/modules/survey/link/lib/pin-token", () => ({
  verifyLinkSurveyPinToken: mocks.verifyLinkSurveyPinToken,
}));

vi.mock("@/modules/survey/link/lib/verify-email-gate", () => ({
  enforceVerifiedEmailGate: mocks.enforceVerifiedEmailGate,
  VERIFIED_EMAIL_RESPONSE_KEY: "verifiedEmail",
}));

vi.mock("@/app/api/client/[workspaceId]/responses/lib/duplicate-response", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findRecentDuplicateResponse: mocks.findRecentDuplicateResponse,
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  getWorkspaceContactDirectory: mocks.getWorkspaceContactDirectory,
}));

vi.mock("./lib/contact", () => ({
  getContactByUserId: mocks.getContactByUserId,
}));

vi.mock("./lib/response", () => ({
  createResponseWithQuotaEvaluation: mocks.createResponseWithQuotaEvaluation,
}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

const workspaceId = "lygo31gfsexlr4lh6rq8dxyl";
const surveyId = "cgt5e6dw1vsf1bv2ki5gj845";
const responseId = "c9471238d6c542b4bd1300e4";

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

const getSurveyWithFields = (embeddedFields: unknown[]) => ({
  id: surveyId,
  workspaceId,
  status: "inProgress",
  blocks: [{ id: "block_1", elements: [{ id: "q1" }] }],
  questions: [],
  embeddedFields,
  isCaptureIpEnabled: false,
  isAnonymizeResponsesEnabled: false,
});

const postRawBody = async (data: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  const req = new Request(`https://api.test/api/v1/client/${workspaceId}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ surveyId, finished: false, data, ...extra }),
  });

  return (POST as unknown as (params: unknown) => Promise<{ response: Response }>)({
    req,
    props: { params: Promise.resolve({ workspaceId }) },
  });
};

const persisted = () => {
  const [responseInput, ingestFlags] = mocks.createResponseWithQuotaEvaluation.mock.calls[0];
  return { data: responseInput.data, ingestFlags };
};

describe("POST /api/v1/client/[workspaceId]/responses — Embedded Data ingest contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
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

  test("drops a key no ingested field declares", async () => {
    mocks.getSurvey.mockResolvedValue(getSurveyWithFields([ingestedField({ storageKey: "plan" })]));

    const result = await postRawBody({ q1: "answer", plan: "gold", rogue: "injected" });

    expect(result.response.status).toBe(200);
    expect(persisted().data).toEqual({ q1: "answer", plan: "gold" });
  });

  test("drops a locked field's key", async () => {
    mocks.getSurvey.mockResolvedValue(
      getSurveyWithFields([ingestedField({ storageKey: "plan", locked: true })])
    );

    const result = await postRawBody({ plan: "gold" });

    expect(result.response.status).toBe(200);
    expect(persisted().data).toEqual({});
  });

  test("truncates an oversize value and records the flag", async () => {
    mocks.getSurvey.mockResolvedValue(getSurveyWithFields([ingestedField({ storageKey: "note" })]));

    const result = await postRawBody({ note: "a".repeat(MAX_INGESTED_VALUE_BYTES + 500) });

    expect(result.response.status).toBe(200);
    expect(persisted().data.note as string).toHaveLength(MAX_INGESTED_VALUE_BYTES);
    expect(persisted().ingestFlags).toEqual([{ key: "note", reason: "truncated" }]);
  });

  /**
   * The ordering the route depends on: `verifiedEmail` is a forbidden field name, so no survey can
   * declare it and the contract would drop it. The gate therefore has to write it *after* the
   * contract has run — if the two are ever swapped, email verification silently stops recording an
   * address.
   */
  test("leaves the verified-email gate as the last writer of response data", async () => {
    mocks.getSurvey.mockResolvedValue(getSurveyWithFields([ingestedField({ storageKey: "plan" })]));
    mocks.enforceVerifiedEmailGate.mockImplementation(
      ({ responseData }: { responseData: Record<string, unknown> }) => {
        responseData.verifiedEmail = "someone@example.com";
        return null;
      }
    );

    await postRawBody({ plan: "gold" });

    expect(persisted().data).toEqual({ plan: "gold", verifiedEmail: "someone@example.com" });
  });

  test("hands the not-shown record to validation, so rules skip what show-if kept back (ENG-7332)", async () => {
    const notShown = { rows: { trip: ["visa"] } };

    await postRawBody({}, { notShown });

    expect(mocks.validateResponseData).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      notShown
    );
  });
});

describe("POST /api/v1/client/[workspaceId]/responses — duplicate submissions (ENG-1147)", () => {
  const contactId = "clh8ruz3w0000qa8h9x0bt9ry";
  const existingResponseId = "cm8f4x9mm0001gx9h5b7d7h3q";

  beforeEach(() => {
    vi.clearAllMocks();

    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue("org_1");
    mocks.getIsContactsEnabled.mockResolvedValue(true);
    mocks.getSurvey.mockResolvedValue({ ...getSurveyWithFields([]), type: "link" });
    mocks.verifyLinkSurveyPinToken.mockReturnValue(true);
    mocks.enforceVerifiedEmailGate.mockReturnValue(null);
    mocks.verifyResponseRecaptcha.mockResolvedValue(null);
    mocks.validateSingleUseResponseInput.mockReturnValue(undefined);
    mocks.validateClientFileUploads.mockReturnValue(true);
    mocks.validateResponseData.mockReturnValue(null);
    mocks.createQuotaFullObject.mockReturnValue({ quotaFull: false });
    mocks.getContactByUserId.mockResolvedValue({ id: contactId, attributes: { userId: "customer-1" } });
    mocks.getWorkspaceContactDirectory.mockResolvedValue({ id: "directory-1", matchingKey: "email" });
    mocks.createResponseWithQuotaEvaluation.mockResolvedValue({
      id: responseId,
      surveyId,
      finished: true,
      quotaFull: undefined,
    });
  });

  test("hands back the earlier response's id instead of creating a second one", async () => {
    mocks.findRecentDuplicateResponse.mockResolvedValue({ id: existingResponseId });

    const result = await postRawBody({ q1: 5 }, { userId: "customer-1", finished: true });

    expect(result.response.status).toBe(200);
    expect(await result.response.json()).toEqual({ data: { id: existingResponseId, quotaFull: false } });
    expect(mocks.findRecentDuplicateResponse).toHaveBeenCalledWith({
      surveyId,
      surveyType: "link",
      contactId,
      data: { q1: 5 },
      finished: true,
    });
    expect(mocks.createResponseWithQuotaEvaluation).not.toHaveBeenCalled();
    expect(mocks.sendToPipeline).not.toHaveBeenCalled();
  });

  test("hands the survey it loaded to the write, so quota evaluation doesn't read it again (ENG-7972)", async () => {
    const survey = getSurveyWithFields([]);
    mocks.getSurvey.mockResolvedValue(survey);

    await postRawBody({ q1: 5 });

    expect(mocks.createResponseWithQuotaEvaluation).toHaveBeenCalledTimes(1);
    expect(mocks.createResponseWithQuotaEvaluation.mock.calls[0][3]).toBe(survey);
  });

  test("skips the contact lookup for a submission that cannot fold", async () => {
    await postRawBody({ q1: 5 }, { userId: "customer-1", finished: false });

    expect(mocks.getContactByUserId).not.toHaveBeenCalled();
    expect(mocks.createResponseWithQuotaEvaluation).toHaveBeenCalledTimes(1);
  });

  // Decision 13: a userId names a contact, and a workspace with no contact directory has none.
  test("refuses a userId for a workspace with no contact directory before reading or writing", async () => {
    mocks.getWorkspaceContactDirectory.mockResolvedValue(null);

    const result = await postRawBody({ q1: 5 }, { userId: "customer-1", finished: true });

    expect(result.response.status).toBe(403);
    expect(await result.response.json()).toMatchObject({
      code: "forbidden",
      message: CONTACT_DIRECTORY_MISSING_MESSAGE,
    });
    expect(mocks.getWorkspaceContactDirectory).toHaveBeenCalledWith(workspaceId);
    expect(mocks.getContactByUserId).not.toHaveBeenCalled();
    expect(mocks.createResponseWithQuotaEvaluation).not.toHaveBeenCalled();
  });

  test("does not need a contact directory for a submission without a userId", async () => {
    mocks.getWorkspaceContactDirectory.mockResolvedValue(null);

    const result = await postRawBody({ q1: 5 }, { finished: true });

    expect(result.response.status).toBe(200);
    expect(mocks.getWorkspaceContactDirectory).not.toHaveBeenCalled();
    expect(mocks.createResponseWithQuotaEvaluation).toHaveBeenCalledTimes(1);
  });

  test("creates the response and runs the pipeline when nothing matches", async () => {
    const result = await postRawBody({ q1: 5 }, { userId: "customer-1", finished: true });

    expect(result.response.status).toBe(200);
    expect(mocks.createResponseWithQuotaEvaluation).toHaveBeenCalledTimes(1);
    expect(mocks.sendToPipeline).toHaveBeenCalledWith(expect.objectContaining({ event: "responseFinished" }));
  });
});

describe("POST /api/v1/client/[workspaceId]/responses — opened by creative (ENG-4001)", () => {
  const creativeId = "clh7m1qkx0000qwer1234abcd";

  const persistedMeta = () => mocks.createResponseWithQuotaEvaluation.mock.calls[0][0].meta;

  beforeEach(() => {
    vi.clearAllMocks();

    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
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

    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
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

    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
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
