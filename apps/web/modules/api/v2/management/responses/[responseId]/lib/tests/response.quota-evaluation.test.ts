import { anchor, existingResponseRow, validDisplay } from "./__mocks__/response-setup";
import { response, responseId, responseInput } from "./__mocks__/response.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TSurveyQuota } from "@formbricks/types/quota";
import { getDisplayForResponseValidation } from "@/lib/display/service";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
} from "@/modules/ee/license-check/lib/quotas-api";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { updateResponseWithQuotaEvaluation } from "../response";

// Mock quota object for testing
const mockQuota: TSurveyQuota = {
  id: "quota-id",
  createdAt: new Date(),
  updatedAt: new Date(),
  surveyId: "kbr8tnr2q2vgztyrfnqlgfjt",
  name: "Test Quota",
  limit: 100,
  logic: {
    connector: "and",
    conditions: [],
  },
  action: "endSurvey",
  endingCardId: "ending-card-id",
  countPartialSubmissions: false,
};

describe("Response Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
    vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
  });

  describe("updateResponseWithQuotaEvaluation", () => {
    type MockTx = {
      response: {
        findUnique: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
      };
      contact: {
        findUnique: ReturnType<typeof vi.fn>;
      };
    };
    let mockTx: MockTx;
    const quotaContext = { quotas: [], survey: { id: "survey-id" } } as unknown as Awaited<
      ReturnType<typeof loadQuotaEvaluationContext>
    >;

    beforeEach(() => {
      vi.clearAllMocks();

      mockTx = {
        response: {
          // The stored data read for the replaced-signature cleanup (the tenant anchor comes from the caller).
          findUnique: vi.fn().mockResolvedValue(existingResponseRow),
          update: vi.fn(),
        },
        contact: {
          findUnique: vi.fn().mockResolvedValue({ id: responseInput.contactId }),
        },
      };
      vi.mocked(getDisplayForResponseValidation).mockResolvedValue(validDisplay);
      vi.mocked(loadQuotaEvaluationContext).mockResolvedValue(quotaContext);

      vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
        cb(mockTx)) as never);
    });

    test("reads the quota definitions before opening the transaction, not inside it (ENG-3285)", async () => {
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({ shouldEndSurvey: false });

      await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(loadQuotaEvaluationContext).toHaveBeenCalledWith(response.surveyId);
      expect(vi.mocked(loadQuotaEvaluationContext).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prisma.$transaction).mock.invocationCallOrder[0]
      );
    });

    test("update response and continue when quota evaluation says not to end survey", async () => {
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: false,
        quotaFull: null,
        refreshedResponse: null,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(mockTx.response.update).toHaveBeenCalledWith({
        where: { id: responseId },
        data: { ...responseInput, language: "en-US" }, // language canonicalized on write
      });
      expect(evaluateResponseQuotas).toHaveBeenCalledWith({
        surveyId: response.surveyId,
        responseId: response.id,
        data: response.data,
        variables: response.variables,
        language: response.language,
        responseFinished: response.finished,
        // The row just written, so `reserved` quota operands resolve (ENG-1840).
        response,
        tx: mockTx,
        quotaContext,
      });
      expect(result).toEqual({ ok: true, data: response });
    });

    test("handle quota evaluation with default language when response.language is null", async () => {
      const responseWithoutLanguage = { ...response, language: null };
      vi.mocked(mockTx.response.update).mockResolvedValue(responseWithoutLanguage);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: false,
        quotaFull: null,
        refreshedResponse: null,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(evaluateResponseQuotas).toHaveBeenCalledWith({
        surveyId: responseWithoutLanguage.surveyId,
        responseId: responseWithoutLanguage.id,
        data: responseWithoutLanguage.data,
        variables: responseWithoutLanguage.variables,
        language: "default",
        responseFinished: responseWithoutLanguage.finished,
        // The row just written, so `reserved` quota operands resolve (ENG-1840).
        response: responseWithoutLanguage,
        tx: mockTx,
        quotaContext,
      });
      expect(result.ok).toBe(true);
    });

    test("end survey and return refreshed response when quota is full and refreshedResponse exists", async () => {
      const refreshedResponse = { ...response, finished: true, endingId: "new-ending-id" };
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: true,
        quotaFull: mockQuota,
        refreshedResponse: refreshedResponse,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(result).toEqual({ ok: true, data: refreshedResponse });
    });

    test("end survey and set finished=true with endingCardId when quota is full but no refreshedResponse", async () => {
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: true,
        quotaFull: mockQuota,
        refreshedResponse: null,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(result).toEqual({
        ok: true,
        data: {
          ...response,
          finished: true,
          endingId: "ending-card-id",
        },
      });
    });

    test("end survey and set finished=true when quota is full with no quotaFull object", async () => {
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: true,
        quotaFull: null,
        refreshedResponse: null,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(result).toEqual({
        ok: true,
        data: {
          ...response,
          finished: true,
        },
      });
    });

    test("propagate error when updateResponse fails", async () => {
      vi.mocked(mockTx.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Response not found", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "1.0.0",
          meta: {
            cause: "Response not found",
          },
        })
      );

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        },
      });
      expect(evaluateResponseQuotas).not.toHaveBeenCalled();
    });
  });
});
