import {
  getSurveyWithFields,
  mocks,
  postRawBody,
  responseId,
  surveyId,
  workspaceId,
} from "./__mocks__/route-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_INGESTED_VALUE_BYTES } from "@formbricks/types/embedded-data-ingest";
import { CONTACT_DIRECTORY_MISSING_MESSAGE } from "@/modules/ee/contacts/lib/contact-directory";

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
