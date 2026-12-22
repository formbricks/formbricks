import { vi } from "vitest";
import type { updateResponseWithQuotaEvaluation } from "../response";

const mocks = vi.hoisted(() => ({
  formatValidationErrorsForV1Api: vi.fn(<T>(errors: T) => errors),
  getResponse: vi.fn(),
  getSurvey: vi.fn(),
  getValidatedResponseUpdateInput: vi.fn(),
  resolveClientApiIds: vi.fn(),
  sendToPipeline: vi.fn(),
  updateResponseWithQuotaEvaluation: vi.mocked(vi.fn<typeof updateResponseWithQuotaEvaluation>(), {
    partial: true,
    deep: true,
  }),
  getStoredResponseNotShown: vi.fn(),
  validateClientFileUploads: vi.fn(),
  validateOtherOptionLengthForMultipleChoice: vi.fn(),
  validateResponseData: vi.fn(),
  verifyLinkSurveyPinToken: vi.fn(),
}));

// The distribution check reads the database; its behaviour is covered by the client write integration tests
// (`distribution.integration.test.ts`). Here every write goes through no distribution.
vi.mock("@/modules/distributions/lib/write-distribution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/distributions/lib/write-distribution")>()),
  checkWriteDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
  checkStoredResponseDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
}));

vi.mock("@/app/lib/pipelines", () => ({
  sendToPipeline: mocks.sendToPipeline,
}));

vi.mock("@/lib/response/service", () => ({
  getResponse: mocks.getResponse,
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: mocks.getSurvey,
}));

vi.mock("@/lib/utils/resolve-client-id", () => ({
  resolveClientApiIds: mocks.resolveClientApiIds,
}));

vi.mock("@/modules/api/lib/validation", () => ({
  formatValidationErrorsForV1Api: mocks.formatValidationErrorsForV1Api,
  validateResponseData: mocks.validateResponseData,
}));

vi.mock("@/modules/api/v2/lib/element", () => ({
  validateOtherOptionLengthForMultipleChoice: mocks.validateOtherOptionLengthForMultipleChoice,
}));

vi.mock("@/modules/storage/utils", () => ({
  validateClientFileUploads: mocks.validateClientFileUploads,
}));

vi.mock("../response", () => ({
  updateResponseWithQuotaEvaluation: mocks.updateResponseWithQuotaEvaluation,
  getStoredResponseNotShown: mocks.getStoredResponseNotShown,
}));

vi.mock("../validated-response-update-input", () => ({
  getValidatedResponseUpdateInput: mocks.getValidatedResponseUpdateInput,
}));

vi.mock("@/modules/survey/link/lib/pin-token", () => ({
  verifyLinkSurveyPinToken: mocks.verifyLinkSurveyPinToken,
}));

export const workspaceId = "workspace_a";
export const responseId = "response_123";
export const surveyId = "survey_123";

const createRequest = () =>
  new Request(`https://api.test/api/v1/client/${workspaceId}/responses/${responseId}`, {
    method: "PUT",
  });

export const createHandlerParams = (params?: Partial<{ workspaceId: string; responseId: string }>) =>
  ({
    req: createRequest(),
    props: {
      params: Promise.resolve({
        workspaceId,
        responseId,
        ...params,
      }),
    },
  }) as never;

export const getBaseResponseUpdateInput = () => ({
  data: {
    q1: "updated-answer",
  },
  language: "en",
});

export const getBaseExistingResponse = () =>
  ({
    id: responseId,
    surveyId,
    data: {
      q0: "existing-answer",
    },
    finished: false,
    language: "en",
  }) as const;

// `q0` and `q1` are real elements: the Embedded Data ingest contract runs unmocked on this handler,
// and it only lets a key through as a question answer if the survey actually declares that element.
export const getBaseSurvey = () =>
  ({
    id: surveyId,
    workspaceId,
    status: "inProgress",
    blocks: [{ id: "block_1", elements: [{ id: "q0" }, { id: "q1" }] }],
    questions: [],
  }) as const;

export const getBaseUpdatedResponse = () =>
  ({
    id: responseId,
    surveyId,
    data: {
      q0: "existing-answer",
      q1: "updated-answer",
    },
    finished: false,
    quotaFull: undefined,
  }) as const;

export const resetPutResponseHandlerMocks = () => {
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
};

export { mocks };
