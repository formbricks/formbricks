import {
  type MockTx,
  mockQuota,
  mockResponseData,
  mockSurvey,
  mockSurveyId,
} from "./__mocks__/evaluation-service-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getSurvey } from "@/lib/survey/service";
import { loadQuotaEvaluationContext, screenResponseQuotas } from "./evaluation-service";
import { getQuotas } from "./quotas";
import { evaluateQuotas } from "./utils";

let mockTx: MockTx;

describe("Quota Evaluation Service", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockTx = {
      $transaction: vi.fn(),
      response: {
        findUnique: vi.fn(),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
      cb(mockTx)) as never);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("loadQuotaEvaluationContext", () => {
    test("returns null without reading the survey when it has no quotas", async () => {
      vi.mocked(getQuotas).mockResolvedValue([]);

      await expect(loadQuotaEvaluationContext(mockSurveyId)).resolves.toBeNull();

      expect(getQuotas).toHaveBeenCalledWith(mockSurveyId);
      expect(getSurvey).not.toHaveBeenCalled();
    });

    test("returns null when the survey does not exist", async () => {
      vi.mocked(getQuotas).mockResolvedValue([mockQuota]);
      vi.mocked(getSurvey).mockResolvedValue(null);

      await expect(loadQuotaEvaluationContext(mockSurveyId)).resolves.toBeNull();
      expect(getSurvey).toHaveBeenCalledWith(mockSurveyId);
    });

    test("returns the quotas and the survey", async () => {
      vi.mocked(getQuotas).mockResolvedValue([mockQuota]);
      vi.mocked(getSurvey).mockResolvedValue(mockSurvey);

      await expect(loadQuotaEvaluationContext(mockSurveyId)).resolves.toEqual({
        quotas: [mockQuota],
        survey: mockSurvey,
      });
    });

    test("logs and returns null on a failed read, so quotas can never fail an ingest", async () => {
      vi.mocked(getQuotas).mockResolvedValue([mockQuota]);
      vi.mocked(getSurvey).mockRejectedValue(new Error("Survey service error"));

      await expect(loadQuotaEvaluationContext(mockSurveyId)).resolves.toBeNull();
      expect(logger.error).toHaveBeenCalledWith(
        { error: expect.any(Error), surveyId: mockSurveyId },
        "Error loading quota evaluation context"
      );
    });

    test("reuses a survey the caller already loaded instead of reading it again", async () => {
      vi.mocked(getQuotas).mockResolvedValue([mockQuota]);

      await expect(loadQuotaEvaluationContext(mockSurveyId, mockSurvey)).resolves.toEqual({
        quotas: [mockQuota],
        survey: mockSurvey,
      });
      expect(getSurvey).not.toHaveBeenCalled();
    });

    test("reads the survey when the one passed in belongs to another survey", async () => {
      const otherSurvey: TSurvey = { ...mockSurvey, id: "otherSurvey" };
      vi.mocked(getQuotas).mockResolvedValue([mockQuota]);
      vi.mocked(getSurvey).mockResolvedValue(mockSurvey);

      await expect(loadQuotaEvaluationContext(mockSurveyId, otherSurvey)).resolves.toEqual({
        quotas: [mockQuota],
        survey: mockSurvey,
      });
      expect(getSurvey).toHaveBeenCalledWith(mockSurveyId);
    });
  });

  describe("screenResponseQuotas (dry run)", () => {
    test("surfaces a failed read instead of reporting no quotas", async () => {
      vi.mocked(getQuotas).mockRejectedValue(new Error("db down"));

      await expect(screenResponseQuotas({ surveyId: mockSurveyId, data: mockResponseData })).rejects.toThrow(
        "db down"
      );
    });

    test("returns null when there is nothing to screen against", async () => {
      vi.mocked(getQuotas).mockResolvedValue([]);

      await expect(
        screenResponseQuotas({ surveyId: mockSurveyId, data: mockResponseData })
      ).resolves.toBeNull();
    });

    test("screens the payload against the survey's quotas", async () => {
      vi.mocked(getQuotas).mockResolvedValue([mockQuota]);
      vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
      vi.mocked(evaluateQuotas).mockReturnValue({ passedQuotas: [mockQuota], failedQuotas: [] });

      await expect(screenResponseQuotas({ surveyId: mockSurveyId, data: mockResponseData })).resolves.toEqual(
        {
          quotas: [mockQuota],
          passedQuotas: [mockQuota],
          failedQuotas: [],
        }
      );
    });
  });
});
