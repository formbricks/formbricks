import {
  type MockTx,
  asTx,
  mockEndingCardId,
  mockQuota,
  mockQuota2,
  mockQuotaId,
  mockResponseId,
  mockSurveyId,
} from "./__mocks__/utils-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { updateResponse } from "@/lib/response/service";
import { evaluateLogic } from "@/lib/surveyLogic/utils";
import { validateInputs } from "@/lib/utils/validate";
import { handleQuotas } from "./utils";

let mockTx: MockTx;

describe("Quota Utils", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTx = {
      responseQuotaLink: {
        deleteMany: vi.fn(),
        createMany: vi.fn(),
        updateMany: vi.fn(),
        count: vi.fn(),
        groupBy: vi.fn(),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
      cb(mockTx)) as never);

    vi.mocked(validateInputs).mockImplementation(() => {
      return [];
    });
    vi.mocked(evaluateLogic).mockReturnValue(true);

    vi.mocked(mockTx.responseQuotaLink.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(mockTx.responseQuotaLink.createMany).mockResolvedValue({ count: 0 });
    vi.mocked(mockTx.responseQuotaLink.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(mockTx.responseQuotaLink.count).mockResolvedValue(0);
    vi.mocked(mockTx.responseQuotaLink.groupBy).mockResolvedValue([]);
    vi.mocked(updateResponse, { partial: true }).mockResolvedValue({});
    vi.mocked(logger.error).mockImplementation(() => {});
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("handleQuotas", () => {
    const mockResult = {
      passedQuotas: [mockQuota, mockQuota2],
      failedQuotas: [],
    };

    test("should return null when no quotas are full", async () => {
      // Mock groupBy to return counts below the limits
      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: mockQuotaId, _count: { responseId: 10 } },
        { quotaId: "quota456", _count: { responseId: 25 } },
      ]);

      const result = await handleQuotas(mockSurveyId, mockResponseId, mockResult, true, asTx(mockTx));

      expect(result).toBeNull();
      expect(validateInputs).toHaveBeenCalledWith(
        [mockSurveyId, expect.any(Object)],
        [mockResponseId, expect.any(Object)]
      );
    });

    test("should return first screened out quota when quota is full", async () => {
      // Mock groupBy to return count at/above limit for first quota
      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: mockQuotaId, _count: { responseId: 50 } }, // mockQuota at limit
        { quotaId: "quota456", _count: { responseId: 25 } }, // mockQuota2 below limit
      ]);

      const result = await handleQuotas(mockSurveyId, mockResponseId, mockResult, true, asTx(mockTx));

      expect(result).toEqual(mockQuota);
      expect(mockTx.responseQuotaLink.groupBy).toHaveBeenCalledTimes(1);
    });

    test("should update response to finished when quota action is endSurvey", async () => {
      // Mock groupBy to return quota at limit
      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: mockQuotaId, _count: { responseId: 50 } }, // mockQuota at limit
        { quotaId: "quota456", _count: { responseId: 25 } }, // mockQuota2 below limit
      ]);

      const result = await handleQuotas(mockSurveyId, mockResponseId, mockResult, true, asTx(mockTx));

      expect(result).toEqual(mockQuota);
      expect(updateResponse).toHaveBeenCalledWith(
        mockResponseId,
        {
          finished: true,
          endingId: mockEndingCardId,
        },
        mockTx
      );
    });

    test("should not update response when quota action is continueSurvey", async () => {
      const resultWithContinueAction = {
        passedQuotas: [mockQuota2],
        failedQuotas: [],
      };
      // Mock groupBy to return quota at limit for mockQuota2 (which counts all)
      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: "quota456", _count: { responseId: 30 } }, // mockQuota2 at limit
      ]);

      const result = await handleQuotas(
        mockSurveyId,
        mockResponseId,
        resultWithContinueAction,
        true,
        asTx(mockTx)
      );

      expect(result).toEqual(mockQuota2);
      expect(updateResponse).not.toHaveBeenCalled();
    });

    test("should count all responses when countPartialSubmissions is true", async () => {
      const resultWithPartialCount = {
        passedQuotas: [mockQuota2],
        failedQuotas: [],
      };
      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: "quota456", _count: { responseId: 25 } }, // mockQuota2 below limit
      ]);

      await handleQuotas(mockSurveyId, mockResponseId, resultWithPartialCount, true, asTx(mockTx));

      expect(mockTx.responseQuotaLink.groupBy).toHaveBeenCalledWith({
        by: ["quotaId"],
        where: {
          quotaId: { in: ["quota456"] },
          status: "screenedIn",
          response: {
            id: {
              not: mockResponseId,
            },
          },
          OR: [{ quota: { countPartialSubmissions: true } }, { response: { finished: true } }],
        },
        _count: {
          responseId: true,
        },
      });
    });

    test("should count only finished responses when countPartialSubmissions is false", async () => {
      const resultWithFinishedOnly = {
        passedQuotas: [mockQuota],
        failedQuotas: [],
      };
      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: mockQuotaId, _count: { responseId: 45 } }, // mockQuota below limit
      ]);

      await handleQuotas(mockSurveyId, mockResponseId, resultWithFinishedOnly, true, asTx(mockTx));

      expect(mockTx.responseQuotaLink.groupBy).toHaveBeenCalledWith({
        by: ["quotaId"],
        where: {
          quotaId: { in: [mockQuotaId] },
          status: "screenedIn",
          response: {
            id: {
              not: mockResponseId,
            },
          },
          OR: [{ quota: { countPartialSubmissions: true } }, { response: { finished: true } }],
        },
        _count: {
          responseId: true,
        },
      });
    });

    test("should call upsertResponseQuotaLinks with correct parameters", async () => {
      const failedQuotas = [{ ...mockQuota, id: "failed123" }];

      const testResult = {
        passedQuotas: [mockQuota, mockQuota2],
        failedQuotas,
      };

      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: mockQuotaId, _count: { responseId: 50 } }, // mockQuota at limit
        { quotaId: "quota456", _count: { responseId: 25 } }, // mockQuota2 below limit
      ]);

      await handleQuotas(mockSurveyId, mockResponseId, testResult, true, asTx(mockTx));

      // Verify transaction was called (upsertResponseQuotaLinks uses transaction)
      expect(mockTx.responseQuotaLink.deleteMany).toHaveBeenCalledTimes(1);
      expect(mockTx.responseQuotaLink.createMany).toHaveBeenCalledTimes(2);
      expect(mockTx.responseQuotaLink.updateMany).toHaveBeenCalledTimes(1);
    });

    test("should return first screened out quota when multiple quotas are full", async () => {
      const bothQuotasFull = {
        passedQuotas: [mockQuota, mockQuota2],
        failedQuotas: [],
      };

      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: "quota456", _count: { responseId: 30 } }, // mockQuota2 at limit
        { quotaId: mockQuotaId, _count: { responseId: 50 } }, // mockQuota at limit
      ]);

      const result = await handleQuotas(mockSurveyId, mockResponseId, bothQuotasFull, true, asTx(mockTx));

      expect(result).toEqual(mockQuota);
    });

    test("should handle validation errors", async () => {
      vi.mocked(validateInputs).mockImplementation(() => {
        throw new Error("Validation failed");
      });

      const result = await handleQuotas(mockSurveyId, mockResponseId, mockResult, true, asTx(mockTx));

      expect(result).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(
        {
          error: expect.any(Error),
          responseId: mockResponseId,
          surveyId: mockSurveyId,
        },
        "Error checking quotas full"
      );
    });

    test("should handle Prisma errors gracefully", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "1.0.0",
      });
      vi.mocked(mockTx.responseQuotaLink.groupBy).mockRejectedValue(prismaError);

      const result = await handleQuotas(mockSurveyId, mockResponseId, mockResult, true, asTx(mockTx));

      expect(result).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(
        {
          error: prismaError,
          responseId: mockResponseId,
          surveyId: mockSurveyId,
        },
        "Error checking quotas full"
      );
    });

    test("should handle updateResponse errors gracefully", async () => {
      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: mockQuotaId, _count: { responseId: 50 } }, // mockQuota at limit
        { quotaId: "quota456", _count: { responseId: 25 } }, // mockQuota2 below limit
      ]);
      vi.mocked(updateResponse).mockRejectedValue(new Error("Update failed"));

      const result = await handleQuotas(mockSurveyId, mockResponseId, mockResult, true, asTx(mockTx));

      expect(result).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(
        {
          error: expect.any(Error),
          responseId: mockResponseId,
          surveyId: mockSurveyId,
        },
        "Error checking quotas full"
      );
    });

    test("should handle empty passed quotas", async () => {
      const emptyResult = {
        passedQuotas: [],
        failedQuotas: [mockQuota],
      };

      const result = await handleQuotas(mockSurveyId, mockResponseId, emptyResult, true, asTx(mockTx));

      expect(result).toBeNull();
      expect(mockTx.responseQuotaLink.groupBy).not.toHaveBeenCalled();
    });

    test("should handle quota limit exactly equal to screened in count", async () => {
      vi.mocked(mockTx.responseQuotaLink.groupBy, { partial: true }).mockResolvedValueOnce([
        { quotaId: mockQuotaId, _count: { responseId: 50 } }, // mockQuota exactly at limit
        { quotaId: "quota456", _count: { responseId: 25 } }, // mockQuota2 below limit
      ]);

      const result = await handleQuotas(mockSurveyId, mockResponseId, mockResult, true, asTx(mockTx));

      expect(result).toEqual(mockQuota);
    });
  });
});
