import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TResponse, TResponseInput } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { updateResponse } from "@/lib/response/service";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
} from "@/modules/ee/quotas/lib/evaluation-service";
import { updateResponseWithQuotaEvaluation } from "./response";

vi.mock("@formbricks/database", () => ({ prisma: { $transaction: vi.fn() } }));
vi.mock("@/lib/response/service");
vi.mock("@/modules/ee/quotas/lib/evaluation-service");
vi.mock("@/modules/survey-invites/lib/link", () => ({ recordSurveyInviteCompletion: vi.fn() }));

const mockUpdateResponse = vi.mocked(updateResponse);
const mockEvaluateResponseQuotas = vi.mocked(evaluateResponseQuotas);
const mockLoadQuotaEvaluationContext = vi.mocked(loadQuotaEvaluationContext);
const mockQuotaContext = { quotas: [], survey: { id: "survey123" } } as unknown as Awaited<
  ReturnType<typeof loadQuotaEvaluationContext>
>;

type MockTx = {
  response: {
    update: ReturnType<typeof vi.fn>;
  };
};
let mockTx: MockTx;

describe("updateResponseWithQuotaEvaluation", () => {
  const mockResponseId = "response123";
  const mockResponseInput: Partial<TResponseInput> = {
    data: { question1: "answer1" },
    finished: true,
    language: "en",
  };

  const mockResponse: TResponse = {
    id: "response123",
    surveyId: "survey123",
    finished: true,
    data: { question1: "answer1" },
    meta: {},
    ttc: {},
    variables: { var1: "value1" },
    contactAttributes: {},
    singleUseId: null,
    language: "en",
    displayId: null,
    endingId: null,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
    contact: {
      id: "contact123",
      userId: "user123",
    },
    tags: [
      {
        id: "tag123",
        name: "important",
        createdAt: new Date("2024-01-01"),
        updatedAt: new Date("2024-01-01"),
        workspaceId: "workspace123",
      },
    ],
  };

  const mockRefreshedResponse = {
    id: "response123",
    surveyId: "survey123",
    finished: true,
    data: { question1: "updated_answer" },
    meta: {},
    ttc: {},
    variables: { var1: "updated_value" },
    contactAttributes: {},
    singleUseId: null,
    distributionId: null,
    continueKeyHash: null,
    lastAnsweredAt: null,
    language: "en",
    displayId: null,
    endingId: null,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-02"),
    contactId: "contact123",
    ingestFlags: null,
    calBookings: null,
    inviteId: null,
    notShown: null,
    outcome: null,
    contact: mockResponse.contact,
    tags: mockResponse.tags,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockTx = {
      response: {
        update: vi.fn(),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
      cb(mockTx)) as never);
    mockLoadQuotaEvaluationContext.mockResolvedValue(mockQuotaContext);
  });

  test("should return original response when quota doesn't end survey", async () => {
    mockUpdateResponse.mockResolvedValue(mockResponse);
    mockEvaluateResponseQuotas.mockResolvedValue({
      shouldEndSurvey: false,
    });

    const result = await updateResponseWithQuotaEvaluation(mockResponseId, "survey123", mockResponseInput);

    expect(mockUpdateResponse).toHaveBeenCalledWith(mockResponseId, mockResponseInput, mockTx);
    expect(mockEvaluateResponseQuotas).toHaveBeenCalledWith({
      surveyId: mockResponse.surveyId,
      responseId: mockResponse.id,
      data: mockResponse.data,
      variables: mockResponse.variables,
      language: mockResponse.language,
      responseFinished: mockResponse.finished,
      // The row just written, so `reserved` quota operands resolve (ENG-1840).
      response: expect.objectContaining({ id: expect.any(String) }),
      tx: mockTx,
      quotaContext: mockQuotaContext,
    });

    expect(result).toEqual(mockResponse);
  });

  test("should return refreshed response when quota ends survey and refreshedResponse exists", async () => {
    mockUpdateResponse.mockResolvedValue(mockResponse);
    mockEvaluateResponseQuotas.mockResolvedValue({
      shouldEndSurvey: true,
      refreshedResponse: mockRefreshedResponse,
    });

    const result = await updateResponseWithQuotaEvaluation(mockResponseId, "survey123", mockResponseInput);

    expect(mockUpdateResponse).toHaveBeenCalledWith(mockResponseId, mockResponseInput, mockTx);
    expect(mockEvaluateResponseQuotas).toHaveBeenCalledWith({
      surveyId: mockResponse.surveyId,
      responseId: mockResponse.id,
      data: mockResponse.data,
      variables: mockResponse.variables,
      language: mockResponse.language,
      responseFinished: mockResponse.finished,
      // The row just written, so `reserved` quota operands resolve (ENG-1840).
      response: expect.objectContaining({ id: expect.any(String) }),
      tx: mockTx,
      quotaContext: mockQuotaContext,
    });

    expect(result).toEqual({
      ...mockRefreshedResponse,
      tags: mockResponse.tags,
      contact: mockResponse.contact,
    });
  });

  test("should return original response when quota ends survey but no refreshedResponse", async () => {
    mockUpdateResponse.mockResolvedValue(mockResponse);
    mockEvaluateResponseQuotas.mockResolvedValue({
      shouldEndSurvey: true,
      refreshedResponse: null,
    });

    const result = await updateResponseWithQuotaEvaluation(mockResponseId, "survey123", mockResponseInput);

    expect(mockUpdateResponse).toHaveBeenCalledWith(mockResponseId, mockResponseInput, mockTx);
    expect(mockEvaluateResponseQuotas).toHaveBeenCalledWith({
      surveyId: mockResponse.surveyId,
      responseId: mockResponse.id,
      data: mockResponse.data,
      variables: mockResponse.variables,
      language: mockResponse.language,
      responseFinished: mockResponse.finished,
      // The row just written, so `reserved` quota operands resolve (ENG-1840).
      response: expect.objectContaining({ id: expect.any(String) }),
      tx: mockTx,
      quotaContext: mockQuotaContext,
    });

    expect(result).toEqual(mockResponse);
  });

  test("should return original response when quota ends survey but refreshedResponse is undefined", async () => {
    mockUpdateResponse.mockResolvedValue(mockResponse);
    mockEvaluateResponseQuotas.mockResolvedValue({
      shouldEndSurvey: true,
      refreshedResponse: undefined,
    });

    const result = await updateResponseWithQuotaEvaluation(mockResponseId, "survey123", mockResponseInput);

    expect(mockUpdateResponse).toHaveBeenCalledWith(mockResponseId, mockResponseInput, mockTx);
    expect(result).toEqual(mockResponse);
  });

  test("should use default language when response language is null", async () => {
    const responseWithNullLanguage = { ...mockResponse, language: null };
    mockUpdateResponse.mockResolvedValue(responseWithNullLanguage);
    mockEvaluateResponseQuotas.mockResolvedValue({
      shouldEndSurvey: false,
    });

    const result = await updateResponseWithQuotaEvaluation(mockResponseId, "survey123", mockResponseInput);

    expect(mockEvaluateResponseQuotas).toHaveBeenCalledWith({
      surveyId: responseWithNullLanguage.surveyId,
      responseId: responseWithNullLanguage.id,
      data: responseWithNullLanguage.data,
      variables: responseWithNullLanguage.variables,
      language: "default",
      responseFinished: responseWithNullLanguage.finished,
      // The row just written, so `reserved` quota operands resolve (ENG-1840).
      response: expect.objectContaining({ id: expect.any(String) }),
      tx: mockTx,
      quotaContext: mockQuotaContext,
    });

    expect(result).toEqual(responseWithNullLanguage);
  });

  test("reads the quota definitions before opening the transaction, not inside it (ENG-3285)", async () => {
    mockUpdateResponse.mockResolvedValue(mockResponse);
    mockEvaluateResponseQuotas.mockResolvedValue({ shouldEndSurvey: false });

    await updateResponseWithQuotaEvaluation(mockResponseId, "survey123", mockResponseInput);

    expect(mockLoadQuotaEvaluationContext).toHaveBeenCalledWith("survey123", undefined);
    expect(mockLoadQuotaEvaluationContext.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.$transaction).mock.invocationCallOrder[0]
    );
    expect(mockEvaluateResponseQuotas).toHaveBeenCalledWith(
      expect.objectContaining({ quotaContext: mockQuotaContext })
    );
  });

  test("hands the survey the route loaded to the quota load, so it isn't read again (ENG-7972)", async () => {
    const loadedSurvey = { id: "survey123" } as TSurvey;
    mockUpdateResponse.mockResolvedValue(mockResponse);
    mockEvaluateResponseQuotas.mockResolvedValue({ shouldEndSurvey: false });

    await updateResponseWithQuotaEvaluation(mockResponseId, "survey123", mockResponseInput, loadedSurvey);

    expect(mockLoadQuotaEvaluationContext).toHaveBeenCalledWith("survey123", loadedSurvey);
  });
});
